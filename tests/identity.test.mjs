import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, renameSync, readFileSync, writeFileSync, chmodSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {URI} from 'otpauth';
import {Accounts, sessionLifetime} from '../identity.mjs';

function fixture(t) {
  let time = Date.UTC(2026,0,1);
  const now = () => time;
  const root = mkdtempSync(join(tmpdir(), 'paw-identity-'));
  const accounts = new Accounts(root, {now});
  const password = randomBytes(20).toString('hex');
  t.after(() => {
    if (accounts.db.isOpen) accounts.close();
    rmSync(root, {recursive:true, force:true});
  });
  const begin = (invite, username = 'owner') => accounts.enroll({username, password, invite});
  const next = (ms = 30000) => { time += ms; };
  const otp = enrollment => URI.parse(enrollment.uri).generate({timestamp:time});
  const complete = enrollment => accounts.confirm({ticket:enrollment.ticket, code:otp(enrollment)}, 'Windows');
  return {accounts, begin, complete, next, otp, password, now, root};
}

test('只有终端签发的一次性初始化码能创建管理员，密码和动态密钥不以明文入库', async t => {
  const {accounts:a, begin, complete, next, root, password} = fixture(t);
  assert.throws(() => a.invite());
  const stale = a.setup();
  const owner = a.setup();
  await assert.rejects(begin(stale.code), /邀请码/);
  await assert.rejects(a.enroll({invite:owner.code, username:'owner', password:'short'}), /密码/);
  const first = await begin(owner.code);
  const concurrent = await begin(owner.code, 'extra');
  assert.throws(() => a.confirm({ticket:first.ticket, code:'wrong'}), /动态码/);
  const session = complete(first);
  assert.equal(a.session(session.secret).role, 'owner');
  assert.throws(() => complete(concurrent), /邀请码/);
  assert.throws(() => complete(first), /过期/);
  assert.throws(() => a.setup(), /管理员/);
  const expired = await begin(a.invite().code, 'member');
  next(600001);
  assert.throws(() => complete(expired), /过期/);
  a.close();
  const raw = readFileSync(join(root,'accounts.sqlite'));
  for (const value of [first.secret, owner.code, password, session.secret, ...session.recoveryCodes.map(x => x.replaceAll('-',''))]) {
    assert.equal(raw.includes(value), false);
  }
  renameSync(join(root, 'totp.key'), join(root,'backup.key'));
  assert.throws(() => new Accounts(root), /备份/);
});

test('旧账号升级默认断网，每人单独保存，重启保留，停用后清除授权', async t => {
  const {accounts:a,begin,complete,root,now} = fixture(t);
  const owner = complete(await begin(a.setup().code));
  const member = complete(await begin(a.invite().code,'alice'));
  a.db.exec('ALTER TABLE users DROP COLUMN network_access');
  a.close();
  const b = new Accounts(root,{now});
  const id = b.session(member.secret).id;
  assert.ok(b.users().every(u => u.networkAccess === false));
  b.setNetwork(id,true);
  b.close();
  const c = new Accounts(root,{now});
  assert.equal(c.session(member.secret).networkAccess,true);
  assert.equal(c.session(owner.secret).networkAccess,false);
  c.disable(id,true);
  assert.throws(() => c.setNetwork(id,true),/停用/);
  c.disable(id,false);
  assert.equal(c.users().find(u => u.id === id).networkAccess,false);
  c.close();
});

test('验证器动态码只能使用一次，包括同时登录和数据库重启后的情况', async t => {
  const {accounts:a, begin, complete, otp, next, password, root, now} = fixture(t);
  const enrollment = await begin(a.setup().code);
  const session = complete(enrollment);
  const login = () => ({username:'OWNER', password, code:otp(enrollment)});
  await assert.rejects(a.login(login()), /验证码/);
  next();
  const results = await Promise.allSettled([a.login(login()), a.login(login())]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const user = a.session(session.secret);
  assert.equal(a.sessions(user.id).length, 2);
  a.revoke(user.id, user.sessionId);
  assert.equal(a.session(session.secret), null);
  a.close();
  const again = new Accounts(root, {now});
  try {
    await assert.rejects(again.login(login()), /验证码/);
    next();
    const nextSession = await again.login(login());
    assert.equal(again.session(nextSession.secret).id, user.id);
    next(sessionLifetime);
    assert.equal(again.session(nextSession.secret), null);
  } finally { again.close(); }
});

test('成员邀请可以撤销，停用即撤销会话，成员不得占用另一个会话的编号', async t => {
  const {accounts:a, begin, complete, otp, next, password} = fixture(t);
  const owner = a.session(complete(await begin(a.setup().code)).secret);
  const cancelled = a.invite();
  const pending = await begin(cancelled.code, 'cancelled');
  a.revokeInvite(cancelled.id);
  assert.throws(() => complete(pending), /邀请码/);
  const invite = a.invite();
  assert.equal(a.invitations()[0].code, undefined);
  const enrollment = await begin(invite.code, 'guest');
  const {secret} = complete(enrollment);
  const member = a.session(secret);
  assert.equal(member.role, 'member');
  assert.notEqual(member.csrf, owner.csrf);
  assert.throws(() => a.revoke(member.id, owner.sessionId), /不存在/);
  assert.throws(() => a.limits(member.id, -1, 4));
  assert.throws(() => a.disable(owner.id, true));
  a.disable(member.id, true);
  next();
  const login = {username:'guest', password, code:otp(enrollment)};
  await assert.rejects(a.login(login), /验证码/);
  a.disable(member.id, false);
  assert.equal(a.session(secret), null);
  assert.equal(a.session((await a.login(login)).secret).role, 'member');
  assert.equal(a.users().length, 2);
});

test('用密码及恢复码重新绑定，旧会话和整批旧恢复码失效', async t => {
  const {accounts:a, begin, complete, otp, next, password} = fixture(t);
  const session = complete(await begin(a.setup().code));
  const body = {username:'owner', password, code:session.recoveryCodes[0]};
  await assert.rejects(a.recover({...body, password:'wrong'}));
  const recovery = await a.recover(body);
  const other = await a.recover(body);
  const rotated = complete(recovery);
  assert.throws(() => complete(other), /恢复码/);
  assert.equal(a.session(session.secret), null);
  assert.equal(a.session(rotated.secret).role, 'owner');
  await assert.rejects(a.recover({...body, code:session.recoveryCodes[1]}));
  next();
  assert.ok((await a.login({...body, code:otp(recovery)})).secret);
});

test('密码变更需要有效登录与新的动态码，并撤销原有登录', async t => {
  const {accounts:a, begin, complete, next, password, otp} = fixture(t);
  const enrollment = await begin(a.setup().code);
  const first = complete(enrollment);
  const session = a.session(first.secret);
  const replacement = randomBytes(16).toString('hex');
  await assert.rejects(a.changePassword(session, {password,replacement,code:otp(enrollment)}));
  next();
  await a.changePassword(session, {password,replacement,code:otp(enrollment)});
  assert.equal(a.session(first.secret), null);
  next();
  await assert.rejects(a.login({username:'owner',password,code:otp(enrollment)}));
  assert.ok((await a.login({username:'owner',password:replacement,code:otp(enrollment)})).secret);
});

test('失败次数限制跨服务重启生效，窗口到期后可再试', async t => {
  const {accounts:a, next, now, root} = fixture(t);
  for (let i = 0; i < 6; i++) await assert.rejects(a.login({username:'absent'}), {status:401});
  a.close();
  const again = new Accounts(root, {now});
  try {
    await assert.rejects(again.login({username:'absent'}), {status:429});
    next(300001);
    await assert.rejects(again.login({username:'absent'}), {status:401});
  } finally { again.close(); }
});

test('发现错误的账号密钥时停止启动，旧版数据库仅在解密验证后记录密钥标记', async t => {
  const {accounts:a, begin, complete, root, now} = fixture(t);
  const login = complete(await begin(a.setup().code));
  const file = join(root,'totp.key');
  const key = readFileSync(file);
  a.close();
  writeFileSync(file,randomBytes(32));
  assert.throws(() => new Accounts(root,{now}), /不匹配/);
  writeFileSync(file,key);
  const legacy = new Accounts(root,{now});
  legacy.db.exec('DROP TABLE key_verification');
  legacy.close();
  writeFileSync(file,randomBytes(32));
  assert.throws(() => new Accounts(root,{now}), /不匹配/);
  writeFileSync(file,key);
  const restored = new Accounts(root,{now});
  try {
    assert.equal(restored.session(login.secret).role,'owner');
    assert.equal(restored.db.prepare('SELECT count(*) AS n FROM key_verification').get().n,1);
  } finally { restored.close(); }
  if (process.getuid) {
    chmodSync(root,0o755);
    assert.throws(() => new Accounts(root), /700/);
    chmodSync(root,0o700);
    chmodSync(file,0o644);
    assert.throws(() => new Accounts(root), /权限/);
  }
});

test('补发恢复码要求有效会话、密码和新动态码，撤销其他设备及待完成的旧恢复申请', async t => {
  const {accounts:a, begin, complete, next, password, otp} = fixture(t);
  const enrollment = await begin(a.setup().code);
  const login = complete(enrollment);
  const session = a.session(login.secret);
  next();
  const other = await a.login({username:'owner',password,code:otp(enrollment)});
  const stale = await a.recover({username:'owner',password,code:login.recoveryCodes[0]});
  await assert.rejects(a.replaceCodes(session,{password,code:otp(enrollment)}));
  next();
  const form = {password,code:otp(enrollment)};
  await assert.rejects(a.replaceCodes(session,{...form,password:'wrong'}),{status:400});
  const results = await Promise.allSettled([a.replaceCodes(session,form),a.replaceCodes(session,form)]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length,1);
  const {recoveryCodes} = results.find(item => item.status === 'fulfilled').value;
  assert.equal(new Set(recoveryCodes).size,8);
  assert.ok(a.session(login.secret));
  assert.equal(a.session(other.secret),null);
  assert.throws(() => complete(stale), /已失效/);
  await assert.rejects(a.recover({username:'owner',password,code:login.recoveryCodes[1]}));
  next();
  a.revokeAll(session.id);
  await assert.rejects(a.replaceCodes(session,{password,code:otp(enrollment)}));
  const fresh = await a.recover({username:'owner',password,code:recoveryCodes[0]});
  assert.ok(complete(fresh).secret);
});
