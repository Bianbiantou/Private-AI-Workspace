import {argon2, createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {promisify} from 'node:util';
import {Secret, TOTP} from 'otpauth';

const kdf = promisify(argon2);
const minute = 60000, hour = 60 * minute;
export const sessionLifetime = 12 * hour;
const token = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const namePattern = /^[a-z0-9][a-z0-9_.-]{2,31}$/;
const normalize = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const credential = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(value) ? value : '';
const badLogin = '账号、密码或验证码无效。已用过的动态码需要等待下一次刷新。';
const badInvite = '邀请码无效、已使用或已过期。';

export class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function check(condition, message, status = 400) {
  if (!condition) throw new RequestError(status, message);
}
export function same(a, b) {
  return typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b)
    && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

async function derive(password, salt) {
  const hash = await kdf('argon2id', {
    message:Buffer.from(password.normalize('NFC')), nonce:Buffer.from(salt,'hex'),
    parallelism:1, memory:32768, passes:3, tagLength:32
  });
  return hash.toString('hex');
}
function checkPassword(value) {
  check(typeof value === 'string' && [...value.normalize('NFC')].length >= 12 && [...value].length <= 128 &&
    !!value.trim(), '密码需要 12 至 128 个字符。');
}

function readKey(root, database) {
  const file = join(root, 'totp.key');
  if (!existsSync(file)) {
    if (existsSync(database)) throw new Error('缺少账号密钥，请从备份恢复。');
    writeFileSync(file, randomBytes(32), {flag:'wx', mode:0o600});
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size !== 32 ||
      (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) {
    throw new Error('账号密钥或其权限异常。');
  }
  return readFileSync(file);
}

function totp(name, secret) {
  return new TOTP({issuer:'Private AI Workspace', label:name, algorithm:'SHA1', digits:6, period:30, secret});
}
function verifyCode(generator, code, now) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return -1;
  const delta = generator.validate({token:code, timestamp:now, window:1});
  return delta === null ? -1 : Math.floor(now / 30000) + delta;
}

export class Accounts {
  #key;
  #enrollments = new Map();
  #hashing = 0;
  #dummySalt = randomBytes(16).toString('hex');

  constructor(root, {now = Date.now} = {}) {
    this.now = now;
    mkdirSync(root, {mode:0o700, recursive:true});
    const directory = lstatSync(root);
    if (!directory.isDirectory() || (process.getuid && (directory.uid !== process.getuid() || directory.mode & 0o077))) {
      throw new Error('账号目录应归当前用户所有，权限应为 700。');
    }
    const database = join(root, 'accounts.sqlite');
    if (existsSync(database) && !lstatSync(database).isFile()) throw new Error('账号数据库路径无效。');
    this.#key = readKey(root, database);
    const db = this.db = new DatabaseSync(database);
    try {
      this.#initialize();
      this.cleanup();
    } catch (error) {
      db.close();
      throw error;
    }
  }
  #initialize() {
    const db = this.db;
    db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS users(
        id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','member')),
        salt TEXT NOT NULL, password TEXT NOT NULL, totp TEXT NOT NULL, last_step INTEGER NOT NULL,
        created INTEGER NOT NULL, disabled INTEGER NOT NULL DEFAULT 0,
        daily_limit INTEGER NOT NULL DEFAULT 20, queue_limit INTEGER NOT NULL DEFAULT 2
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_owner ON users(role) WHERE role='owner';
      CREATE TABLE IF NOT EXISTS invitations(
        id TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('owner','member')),
        hash TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions(
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users, hash TEXT UNIQUE NOT NULL,
        created INTEGER NOT NULL, expires INTEGER NOT NULL, client TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS recovery(user_id TEXT NOT NULL REFERENCES users, hash TEXT NOT NULL,
        PRIMARY KEY(user_id,hash));
      CREATE TABLE IF NOT EXISTS attempts(bucket TEXT PRIMARY KEY, hits INTEGER NOT NULL, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS key_verification(id INTEGER PRIMARY KEY CHECK(id=1), tag TEXT NOT NULL);
    `);
    this.#transaction(() => {
      if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name='network_access'").get()) {
        db.exec('ALTER TABLE users ADD COLUMN network_access INTEGER NOT NULL DEFAULT 0 CHECK(network_access IN (0,1))');
      }
      const tag = createHmac('sha256',this.#key).update('paw:accounts:totp-key:v1').digest('hex');
      const record = db.prepare('SELECT tag FROM key_verification WHERE id=1').get();
      const mismatch = '账号密钥与数据库不匹配，请从同一份备份恢复。';
      if (record) {
        if (!same(tag,record.tag)) throw new Error(mismatch);
        return;
      }
      // Before recording a key for an older database, authenticate its existing secrets.
      for (const user of db.prepare('SELECT id,totp FROM users').iterate()) {
        try { this.#decrypt(user); }
        catch { throw new Error(mismatch); }
      }
      db.prepare('INSERT INTO key_verification VALUES(1,?)').run(tag);
    });
  }
  close() { this.#enrollments.clear(); this.db.close(); }
  cleanup() {
    const now = this.now();
    this.db.prepare('DELETE FROM sessions WHERE expires<=?').run(now);
    this.db.prepare('DELETE FROM invitations WHERE expires<=?').run(now);
    this.db.prepare('DELETE FROM attempts WHERE until<=?').run(now);
    for (const [id, pending] of this.#enrollments) {
      if (pending.expires <= now) this.#enrollments.delete(id);
    }
  }
  #transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  #encrypt(userId, secret) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    cipher.setAAD(Buffer.from(userId));
    const data = Buffer.concat([cipher.update(secret), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  }
  #decrypt(user) {
    const data = Buffer.from(user.totp, 'base64');
    const cipher = createDecipheriv('aes-256-gcm', this.#key, data.subarray(0,12));
    cipher.setAAD(Buffer.from(user.id));
    cipher.setAuthTag(data.subarray(12,28));
    return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString();
  }
  // Bound expensive concurrent derivations independently of HTTP request limits.
  async #derive(value, salt) {
    check(this.#hashing < 3, '暂时繁忙，请稍后重试。', 429);
    this.#hashing++;
    try { return await derive(value, salt); }
    finally { this.#hashing--; }
  }
  #limit(key, limit, window) {
    const now = this.now();
    const result = this.db.prepare(`INSERT INTO attempts VALUES(?,1,?)
      ON CONFLICT(bucket) DO UPDATE SET hits=CASE WHEN until<=? THEN 1 ELSE hits+1 END,
        until=CASE WHEN until<=? THEN excluded.until ELSE until END RETURNING hits`)
      .get(key, now + window, now, now);
    check(result.hits <= limit, '短时间内尝试过多，请稍后再试。', 429);
  }
  #throttle(key) {
    this.cleanup();
    this.#limit('total', 40, minute);
    this.#limit(key, 6, 5 * minute);
  }
  hasOwner() { return !!this.db.prepare("SELECT 1 FROM users WHERE role='owner'").get(); }
  #invite(role, lifetime) {
    const code = token(), id = randomUUID(), now = this.now();
    this.db.prepare('INSERT INTO invitations VALUES(?,?,?,?,?)').run(id, role, digest(code), now, now + lifetime);
    return {id, code, expires:now + lifetime};
  }
  // Only the operator's CLI may issue this ticket. Never offer a first-visitor bootstrap.
  setup() {
    return this.#transaction(() => {
      check(!this.hasOwner(), '管理员已创建，不能再初始化。');
      this.db.exec("DELETE FROM invitations WHERE role='owner'");
      return this.#invite('owner', 15 * minute);
    });
  }
  invite() {
    check(this.hasOwner(), '请先初始化管理员。');
    check(this.invitations().length < 8, '已有 8 个未使用的邀请码，请先撤销旧邀请。');
    return this.#invite('member', 24 * hour);
  }
  invitations() {
    return this.db.prepare("SELECT id,created,expires FROM invitations WHERE role='member' AND expires>? ORDER BY created DESC").all(this.now());
  }
  revokeInvite(id) {
    check(this.db.prepare("DELETE FROM invitations WHERE id=? AND role='member'").run(id).changes, badInvite, 404);
  }
  #pending(item) {
    const ticket = token(), secret = new Secret({size:20});
    const expires = Math.min(item.expires ?? Infinity, this.now() + 10 * minute);
    this.#enrollments.set(ticket, {...item, secret:secret.base32, expires});
    return {ticket, secret:secret.base32, uri:totp(item.username, secret).toString(), expires};
  }
  async enroll({invite, username, password}) {
    const hash = digest(credential(invite)), name = normalize(username);
    this.#throttle('invite:' + hash);
    const invitation = this.db.prepare('SELECT role,expires FROM invitations WHERE hash=? AND expires>?').get(hash, this.now());
    check(invitation, badInvite);
    check(namePattern.test(name), '账号需以英文或数字开头，允许英文、数字、点、横线和下划线，共 3 至 32 位。');
    checkPassword(password);
    check(!this.db.prepare('SELECT 1 FROM users WHERE username=?').get(name), '该账号不可用。');
    const salt = randomBytes(16).toString('hex');
    const encoded = await this.#derive(password, salt);
    return this.#pending({hash, username:name, salt, password:encoded, ...invitation});
  }
  #codes(userId) {
    this.db.prepare('DELETE FROM recovery WHERE user_id=?').run(userId);
    return Array.from({length:8}, () => {
      const code = randomBytes(12).toString('hex');
      this.db.prepare('INSERT INTO recovery VALUES(?,?)').run(userId, digest(code));
      return code.match(/.{4}/g).join('-');
    });
  }
  confirm({ticket, code}, client) {
    const key = credential(ticket);
    this.#throttle('verify:' + digest(key));
    const item = this.#enrollments.get(key);
    check(item, '验证已过期，请重新开始。');
    const step = verifyCode(totp(item.username, item.secret), code, this.now());
    check(step >= 0, '动态码无效，请检查时间同步。');
    const result = this.#transaction(() => {
      const id = item.userId ?? randomUUID();
      if (item.userId) {
        const changed = this.db.prepare(`UPDATE users SET totp=?,last_step=? WHERE id=? AND disabled=0 AND totp=? AND password=?
          AND EXISTS(SELECT 1 FROM recovery WHERE user_id=? AND hash=?)`)
          .run(this.#encrypt(id, item.secret), step, id, item.oldSecret, item.password, id, item.recovery);
        check(changed.changes, '恢复码已失效，请重新开始。');
        this.revokeAll(id);
      } else {
        const consumed = this.db.prepare('DELETE FROM invitations WHERE hash=? AND expires>? AND role=?')
          .run(item.hash, this.now(), item.role);
        check(consumed.changes, badInvite);
        check(!this.db.prepare('SELECT 1 FROM users WHERE username=?').get(item.username), '该账号不可用。');
        this.db.prepare('INSERT INTO users(id,username,role,salt,password,totp,last_step,created) VALUES(?,?,?,?,?,?,?,?)')
          .run(id, item.username, item.role, item.salt, item.password, this.#encrypt(id, item.secret), step, this.now());
      }
      return {...this.#newSession(id, client), recoveryCodes:this.#codes(id)};
    });
    this.#enrollments.delete(key);
    return result;
  }
  async #authenticate({username, password}, status = 401) {
    const name = normalize(username);
    this.#throttle('login:' + digest(name));
    const user = this.db.prepare('SELECT * FROM users WHERE username=?').get(name);
    const value = typeof password === 'string' && password.length <= 256 ? password : '';
    const hash = await this.#derive(value || 'invalid', user?.salt ?? this.#dummySalt);
    check(user && value && same(user.password, hash) && !user.disabled, badLogin, status);
    return user;
  }
  async recover(body) {
    const user = await this.#authenticate(body);
    const recovery = digest(normalize(body.code).replaceAll('-', ''));
    check(this.db.prepare('SELECT 1 FROM recovery WHERE user_id=? AND hash=?').get(user.id, recovery), badLogin, 401);
    // An old code is accepted only once, in the transaction that replaces the factor.
    return this.#pending({userId:user.id, username:user.username, oldSecret:user.totp, password:user.password, recovery});
  }
  async login(body, client) {
    const user = await this.#authenticate(body);
    const step = verifyCode(totp(user.username, this.#decrypt(user)), body.code, this.now());
    return this.#transaction(() => {
      const used = this.db.prepare(`UPDATE users SET last_step=? WHERE id=? AND last_step<? AND disabled=0 AND password=? AND totp=?`)
        .run(step, user.id, step, user.password, user.totp);
      check(used.changes, badLogin, 401);
      this.db.prepare('DELETE FROM attempts WHERE bucket=?').run('login:' + digest(user.username));
      return this.#newSession(user.id, client);
    });
  }
  async changePassword(session, {password, replacement, code}) {
    checkPassword(replacement);
    const user = await this.#authenticate({username:session.username, password},400);
    check(password.normalize('NFC') !== replacement.normalize('NFC'), '请设置与旧密码不同的新密码。');
    const salt = randomBytes(16).toString('hex');
    const encoded = await this.#derive(replacement, salt);
    this.#transaction(() => {
      this.#confirmSession(session,user,code);
      this.db.prepare('UPDATE users SET salt=?,password=? WHERE id=?').run(salt,encoded,user.id);
      this.revokeAll(user.id);
    });
  }
  #confirmSession(session, user, code) {
    const step = verifyCode(totp(user.username, this.#decrypt(user)), code, this.now());
    const result = this.db.prepare(`UPDATE users SET last_step=?
      WHERE id=? AND disabled=0 AND password=? AND totp=? AND last_step<? AND
        EXISTS(SELECT 1 FROM sessions WHERE user_id=? AND id=? AND expires>?)`)
      .run(step, user.id, user.password, user.totp, step, user.id, session.sessionId, this.now());
    check(result.changes, badLogin);
    this.db.prepare('DELETE FROM attempts WHERE bucket=?').run('login:' + digest(user.username));
  }
  async replaceCodes(session, {password, code}) {
    const user = await this.#authenticate({username:session.username, password},400);
    return this.#transaction(() => {
      this.#confirmSession(session,user,code);
      this.db.prepare('DELETE FROM sessions WHERE user_id=? AND id<>?').run(user.id,session.sessionId);
      return {recoveryCodes:this.#codes(user.id)};
    });
  }
  #newSession(userId, client = '') {
    const secret = token(), now = this.now();
    const label = /iPhone|iPad/i.test(client) ? 'iPhone / iPad' : /Android/i.test(client) ? 'Android' :
      /Windows/i.test(client) ? 'Windows' : /Macintosh/i.test(client) ? 'Mac' : /Linux/i.test(client) ? 'Linux' : '浏览器';
    this.db.prepare('DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE user_id=? ORDER BY created DESC,rowid DESC LIMIT -1 OFFSET 4)').run(userId);
    this.db.prepare('INSERT INTO sessions VALUES(?,?,?,?,?,?)').run(randomUUID(), userId, digest(secret), now, now + sessionLifetime, label);
    return {secret};
  }
  session(secret) {
    if (!credential(secret)) return null;
    const row = this.db.prepare(`SELECT u.id,u.username,u.role,u.daily_limit,u.queue_limit,u.network_access AS networkAccess,s.id AS sessionId,s.expires
      FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=? AND s.expires>? AND u.disabled=0`).get(digest(secret), this.now());
    return row ? {...row, networkAccess:row.networkAccess === 1, csrf:createHmac('sha256', this.#key).update('csrf:' + secret).digest('base64url')} : null;
  }
  sessions(userId) {
    return this.db.prepare('SELECT id,created,expires,client FROM sessions WHERE user_id=? AND expires>? ORDER BY created DESC,rowid DESC').all(userId, this.now());
  }
  revoke(userId, sessionId) {
    check(this.db.prepare('DELETE FROM sessions WHERE id=? AND user_id=?').run(sessionId, userId).changes, '登录会话不存在。', 404);
  }
  revokeAll(userId) { this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId); }
  users() {
    return this.db.prepare('SELECT id,username,role,created,disabled,daily_limit,queue_limit,network_access AS networkAccess FROM users ORDER BY created')
      .all().map(row => ({...row,networkAccess:row.networkAccess === 1}));
  }
  setNetwork(userId, enabled) {
    check(typeof enabled === 'boolean', '请指定是否允许联网。');
    check(this.db.prepare('UPDATE users SET network_access=? WHERE id=? AND disabled=0').run(Number(enabled),userId).changes,
      '账号不存在或已停用。',404);
  }
  disable(userId, disabled) {
    check(typeof disabled === 'boolean', '需要指定账号状态。');
    this.#transaction(() => {
      check(this.db.prepare("UPDATE users SET disabled=? WHERE id=? AND role='member'").run(Number(disabled), userId).changes, '无法修改此账号。');
      if (disabled) {
        this.db.prepare('UPDATE users SET network_access=0 WHERE id=?').run(userId);
        this.revokeAll(userId);
      }
    });
  }
  limits(userId, daily, queued) {
    check(Number.isInteger(daily) && daily >= 1 && daily <= 500 && Number.isInteger(queued) &&
      queued >= 1 && queued <= 10, '每日额度需在 1 至 500 之间，队列上限需在 1 至 10 之间。');
    check(this.db.prepare('UPDATE users SET daily_limit=?,queue_limit=? WHERE id=?').run(daily, queued, userId).changes, '账号不存在。', 404);
  }
}
