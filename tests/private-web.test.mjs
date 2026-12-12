import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID, randomBytes} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {URI} from 'otpauth';
import {createPrivateServer} from '../private-server.mjs';
import {DockerRunner} from '../sandbox.mjs';

const live = process.argv.includes('--containers');
const output = Buffer.from('number,23\n');
const fixture = {
  status:{ready:true},
  async check() { return this.status; },
  async run({signal}) {
    await delay(100,null,{signal});
    return {name:'summary.csv',summary:'计算完成',bytes:output};
  }
};
async function setup(t) {
  const data = mkdtempSync(join(tmpdir(),'paw-private-'));
  const app = createPrivateServer({data,runner:live ? new DockerRunner() : fixture});
  t.after(async () => {
    await app.close();
    rmSync(data,{recursive:true,force:true});
  });
  app.app.listen(0,'127.0.0.1');
  await once(app.app,'listening');
  const base = 'http://127.0.0.1:' + app.app.address().port;
  const status = await app.probe();
  assert.equal(status.ready,true,status.message);
  return {app,base};
}

function client(base) {
  let cookie, me = {};
  const fetchApi = (path, options={}) => fetch(base + '/api/' + path, {
    ...options, headers:{Origin:base, ...(cookie && {Cookie:cookie}), 'X-PAW-Session':me.sessionId || '',
      'X-PAW-CSRF':me.csrf || '', ...options.headers}
  });
  const post = (path, body={}, headers={}) => fetchApi(path,{method:'POST',body:JSON.stringify(body),
    headers:{'Content-Type':'application/json','X-PAW-Auth':'1',...headers}});
  async function enroll(username, invite) {
    const started = await post('enroll',{invite,username,password:randomBytes(20).toString('hex'),role:'owner'});
    assert.equal(started.status,200);
    const {ticket,uri} = await started.json();
    const res = await post('confirm',{ticket,code:URI.parse(uri).generate()});
    assert.equal(res.status,200);
    const session = res.headers.get('set-cookie');
    assert.ok(/^__Host-PAW-\d+=.+; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200$/.test(session));
    cookie = session.split(';')[0];
    const result = await res.json();
    assert.equal(result.secret,undefined);
    assert.equal(result.recoveryCodes.length,8);
    me = await (await fetchApi('me')).json();
    assert.equal(me.username,username);
    return me;
  }
  const upload = (clientId=randomUUID(), extras={}) => fetchApi('jobs', {
    method:'POST', body:Buffer.from('name,number\nA,6\nB,17\n'),
    headers:{'Content-Type':'application/octet-stream', 'X-Task-Id':clientId, 'X-Paw-Tool':'summary','X-File-Name':'private.csv',...extras}
  });
  return {get:fetchApi,post,enroll,upload};
}

test('账号版默认封闭，写入要求同源、会话和 CSRF，成员无管理员访问权', {timeout:90000}, async t => {
  const {app,base} = await setup(t);
  const owner = client(base), member = client(base);
  for (const path of ['jobs','files/'+randomUUID(),'me','admin/dashboard','events','sessions','state']) {
    assert.equal((await owner.get(path)).status,401);
  }
  assert.equal((await owner.post('enroll',{}, {'X-PAW-Auth':''})).status,403);
  assert.equal((await owner.post('login',{}, {Origin:'https://example.org'})).status,403);
  assert.equal((await owner.post('login',{}, {Origin:''})).status,403);
  assert.equal((await owner.get('setup',{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
  const admin = await owner.enroll('admin',app.accounts.setup().code);
  assert.equal(admin.role,'owner');
  assert.equal((await owner.post('admin/invite',{}, {'X-PAW-CSRF':'x'})).status,403);
  const {code} = await (await owner.post('admin/invite')).json();
  const user = await member.enroll('member',code);
  assert.equal(user.role,'member');
  assert.equal((await member.get('admin/dashboard')).status,403);
  assert.equal((await member.post('admin/invite')).status,403);
  assert.equal((await member.post('admin/limits',{userId:user.id,daily:499,queue:5})).status,403);
  assert.equal((await member.post('revoke',{id:admin.sessionId})).status,404);
  assert.equal((await member.post('admin/disable',{userId:admin.id,disabled:true})).status,403);
  assert.equal((await member.post('logout',{}, {'X-PAW-CSRF':admin.csrf})).status,403);
  assert.equal((await owner.get('jobs',{headers:{'X-PAW-Session':user.sessionId}})).status,401);
  for (const path of ['state','diagnostics','shutdown','tunnel/connect','requests','conversations']) {
    assert.equal((await member.post(path)).status,404);
  }
  const events = await member.get('events', {signal:AbortSignal.timeout(8000)});
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value,/connected/);
  assert.equal((await owner.post('admin/disable',{userId:user.id,disabled:true})).status,200);
  assert.equal((await reader.read()).value,'data: expired\n\n');
  assert.equal((await reader.read()).done,true);
  assert.equal((await member.get('me')).status,401);
  await owner.post('admin/disable',{userId:user.id,disabled:false});
  assert.equal((await member.get('jobs')).status,401);
  assert.equal((await owner.post('logout')).status,200);
  assert.equal((await owner.get('admin/dashboard')).status,401);
});

test('跨账号下载和删除被拒绝，重复提交幂等，退出或撤销会话立即失效', {timeout:90000}, async t => {
  const {app,base} = await setup(t);
  const owner = client(base), alice = client(base), bob = client(base);
  await owner.enroll('admin',app.accounts.setup().code);
  const invite = async () => (await (await owner.post('admin/invite')).json()).code;
  const user = await alice.enroll('alice',await invite());
  await bob.enroll('bob',await invite());
  assert.equal((await owner.post('admin/limits',{userId:user.id,daily:1,queue:1})).status,200);
  const id = randomUUID();
  assert.equal((await alice.upload(id,{'X-Paw-Tool':'other'})).status,400);
  assert.equal((await alice.upload(id,{'X-File-Name':'%00.csv'})).status,400);
  const submitted = await alice.upload(id);
  assert.equal(submitted.status,201);
  const job = await submitted.json();
  assert.equal((await (await alice.upload(id)).json()).id,job.id);
  assert.equal((await alice.upload()).status,429);
  assert.equal((await bob.post('cancel',{id:job.id})).status,404);
  await app.jobs.idle();
  const detail = await (await alice.get('jobs/'+job.id)).json();
  assert.equal(detail.status,'completed',detail.summary);
  assert.equal(detail.files.length,2);
  const search = {filter:'completed',query:'PRIvate.csv'};
  const found = await alice.post('jobs/search',search);
  assert.equal(found.headers.get('cache-control'),'no-store');
  assert.deepEqual((await found.json()).rows.map(row=>row.id),[job.id]);
  assert.equal((await alice.post('jobs/search',search,{'X-PAW-CSRF':''})).status,403);
  assert.equal((await alice.post('jobs/search',search,{'X-PAW-Session':''})).status,401);
  assert.equal((await alice.post('jobs/search',{...search,filter:'missing'})).status,400);
  assert.equal((await (await bob.get('jobs')).json()).rows.length,0);
  for (const other of [owner,bob]) {
    assert.equal((await other.get('jobs/'+job.id)).status,404);
    assert.equal((await (await other.post('jobs/search',search)).json()).rows.length,0);
    assert.equal((await other.post('jobs/search',{...search,before:job.id})).status,404);
    assert.equal((await other.post('remove',{id:job.id})).status,404);
    for (const file of detail.files) assert.equal((await other.get('files/'+file.id)).status,404);
  }
  const board = await (await owner.get('admin/dashboard')).json();
  assert.doesNotMatch(JSON.stringify(board),/private\.csv|ticket|csrf|secret|hash|totp|password|preview/);
  assert.equal(board.users.find(u => u.id===user.id).quota.completed,1);
  const download = await alice.get('files/'+detail.files[1].id);
  assert.match(download.headers.get('content-disposition'),/attachment.*summary\.csv/);
  assert.equal(download.headers.get('cache-control'),'no-store');
  assert.match(await download.text(),/23/);
  assert.equal((await owner.post('admin/revoke',{userId:user.id})).status,200);
  assert.equal((await alice.get('files/'+detail.files[1].id)).status,401);
  assert.equal((await bob.get('jobs')).status,200);
});
