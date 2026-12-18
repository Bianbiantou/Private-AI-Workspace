import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID, randomBytes} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {URI} from 'otpauth';
import {createPrivateServer} from '../private-server.mjs';
import {DockerRunner} from '../sandbox.mjs';
import {AppServer} from '../app-server.mjs';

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
  const connect = options => AppServer.connect({...options,command:process.execPath,
    args:[join(import.meta.dirname,'fixtures','app-server.mjs'),'ok']});
  const app = createPrivateServer({data,connect,runner:live ? new DockerRunner() : fixture});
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
  const uploadPart = ({id,conversationId,name,size,bytes,offset=0},headers={}) =>
    fetchApi('chats/uploads',{method:'POST',body:bytes,headers:{
      'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(name),
      'X-Conversation-Id':conversationId,'X-Upload-Id':id,'X-Upload-Size':String(size),
      'X-Upload-Offset':String(offset),...headers
    }});
  return {get:fetchApi,post,enroll,upload,uploadPart};
}

function attachment(conversationId, name, data) {
  const bytes = Buffer.from(data);
  return {id:randomUUID(),conversationId,name,size:bytes.length,bytes};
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

test('成员对话可同时发送文件和图片，重试不重复投递，原件与预览只对本人开放', {timeout:90000}, async t => {
  const {app,base} = await setup(t);
  const owner = client(base), member = client(base), other = client(base), guest = client(base);
  await owner.enroll('admin',app.accounts.setup().code);
  const invite = async () => (await (await owner.post('admin/invite')).json()).code;
  await member.enroll('member',await invite());
  await other.enroll('other',await invite());
  const conversationId = (await (await member.post('chats')).json()).id;
  const csv = attachment(conversationId,'记录 01.csv','名称,数值\r\n测试样本,17\r\n');
  const png = attachment(conversationId,'截图.png',readFileSync(new URL('../public/icon-192.png',import.meta.url)));
  assert.equal((await guest.uploadPart(csv)).status,401);
  assert.equal((await member.uploadPart(csv,{'X-PAW-CSRF':''})).status,403);
  assert.equal((await member.uploadPart(csv,{'X-PAW-Session':'stale'})).status,401);
  assert.equal((await member.uploadPart(csv,{Origin:'https://example.org'})).status,403);
  assert.equal((await other.uploadPart(csv)).status,404);
  assert.equal((await member.uploadPart(csv)).status,201);
  // Image recognition must also work when the signature spans chunks.
  assert.equal((await member.uploadPart({...png,bytes:png.bytes.subarray(0,4)})).status,201);
  assert.equal((await member.uploadPart({...png,offset:4,bytes:png.bytes.subarray(4)})).status,201);
  assert.equal((await member.get('files/input/'+csv.id)).status,404);
  await other.post('chats/uploads/discard',{id:csv.id});

  const message = {id:randomUUID(),conversationId,text:'分析这两个附件',model:'test-model',effort:'medium',
    attachmentIds:[csv.id,png.id]};
  for (const account of [other,member]) {
    const chat = await (await account.post('chats')).json();
    assert.equal((await account.post('chats/send',{...message,conversationId:chat.id})).status,404);
  }
  // A bad second ID must not consume the first file or the message ID.
  assert.equal((await member.post('chats/send',{...message,attachmentIds:[csv.id,randomUUID()]})).status,404);
  const sent = await member.post('chats/send',message);
  assert.equal(sent.status,201);
  const first = await sent.json();
  const [doc,pic] = first.attachments;
  assert.notEqual(doc.id,pic.id);
  assert.deepEqual(first.attachments,[
    {id:doc.id,name:csv.name,size:csv.size,mime:'application/octet-stream'},
    {id:pic.id,name:png.name,size:png.size,mime:'image/png'}
  ]);
  await app.chat.idle();
  const retried = await (await member.post('chats/send',message)).json();
  assert.equal(retried.id,first.id);
  assert.deepEqual(retried.attachments,first.attachments);
  assert.equal((await member.post('chats/send',{...message,attachmentIds:[png.id,csv.id]})).status,409);
  assert.equal((await member.post('chats/send',{...message,attachmentIds:[]})).status,409);
  assert.equal((await member.post('chats/send',{...message,id:randomUUID()})).status,409);

  const another = {...png,id:randomUUID()};
  assert.equal((await member.uploadPart(another)).status,201);
  const onlyImage = await member.post('chats/send',{...message,id:randomUUID(),text:'',attachmentIds:[another.id]});
  assert.equal(onlyImage.status,201);
  await app.chat.idle();
  const history = await (await member.get('chats/'+conversationId)).json();
  assert.deepEqual(history.messages.map(m => m.status),['completed','completed']);
  assert.deepEqual(history.messages[0].attachments,first.attachments);
  assert.equal(history.messages[1].attachments[0].name,png.name);
  assert.doesNotMatch(JSON.stringify(history),/测试样本|chat-workspaces|iVBORw0KGgo/);
  assert.doesNotMatch(await (await owner.get('admin/dashboard')).text(),/记录 01|截图|测试样本/);

  const download = 'files/input/'+doc.id, preview = 'files/input/'+pic.id+'?preview=1';
  // Discarding a stale draft must not delete the original of a sent message.
  assert.equal((await member.post('chats/uploads/discard',{id:doc.id})).status,200);
  for (const path of [download,preview]) {
    assert.equal((await guest.get(path)).status,401);
    assert.equal((await owner.get(path)).status,404);
    assert.equal((await other.get(path)).status,404);
  }
  // Links and image elements only supply the session cookie.
  const browser = {headers:{'X-PAW-Session':'','X-PAW-CSRF':''}};
  const source = await member.get(download,browser);
  assert.equal(source.headers.get('content-disposition'),"attachment; filename*=UTF-8''"+encodeURIComponent(csv.name));
  assert.equal(source.headers.get('content-type'),'application/octet-stream');
  assert.equal(source.headers.get('cache-control'),'no-store');
  assert.deepEqual(Buffer.from(await source.arrayBuffer()),csv.bytes);
  assert.equal((await member.get(download+'?preview=1')).status,415);
  const thumb = await member.get(preview,browser);
  assert.equal(thumb.headers.get('content-type'),'image/png');
  assert.equal(thumb.headers.get('x-content-type-options'),'nosniff');
  assert.deepEqual(Buffer.from(await thumb.arrayBuffer()),png.bytes);
  assert.equal((await member.post('logout')).status,200);
  assert.equal((await member.get(preview)).status,401);
});

test('附件分片可安全重传，拒绝冲突、越限和未完成的上传，失败时不写入消息', {timeout:90000}, async t => {
  const {app,base} = await setup(t);
  const member = client(base);
  await member.enroll('admin',app.accounts.setup().code);
  const conversationId = (await (await member.post('chats')).json()).id;
  const file = attachment(conversationId,'示例.png','plain text file with a misleading extension');
  const message = {id:randomUUID(),conversationId,text:'读取附件',model:'test-model',effort:'medium',attachmentIds:[file.id]};
  for (const invalid of [{size:0},{name:'..'},{name:'../test.txt'},{name:'a\\test.txt'},{name:'长'.repeat(81)+'.txt'},{id:'bad-id'},{offset:-1}]) {
    assert.equal((await member.uploadPart({...file,...invalid})).status,400);
  }
  const MiB = 1024*1024;
  assert.equal((await member.uploadPart({...file,size:600*MiB+1})).status,413);
  assert.equal((await member.uploadPart({...file,size:5*MiB,bytes:Buffer.alloc(4*MiB+1)})).status,413);
  assert.equal((await member.post('chats/send',message)).status,404);

  const first = {...file,bytes:file.bytes.subarray(0,4)};
  for (let attempt=0;attempt<2;attempt++) {
    const response = await member.uploadPart(first);
    assert.equal(response.status,201);
    assert.equal((await response.json()).offset,4);
  }
  assert.equal((await member.uploadPart({...first,bytes:Buffer.from('xxxx')})).status,409);
  assert.equal((await member.uploadPart({...first,offset:5})).status,409);
  assert.equal((await member.post('chats/send',message)).status,409);
  const finished = await member.uploadPart({...file,offset:4,bytes:file.bytes.subarray(4)});
  assert.equal(finished.status,201);
  const receipt = await finished.json();
  assert.equal(receipt.id,file.id);
  assert.equal(receipt.offset,file.size);
  assert.equal((await member.post('chats/send',{...message,attachmentIds:[file.id,file.id]})).status,400);
  const ids = [file.id];
  for (let i=1;i<12;i++) {
    const next = attachment(conversationId,i+'.txt','内容');
    assert.equal((await member.uploadPart(next)).status,201);
    ids.push(next.id);
  }
  assert.equal((await member.post('chats/send',{...message,attachmentIds:[...ids,randomUUID()]})).status,400);
  assert.deepEqual((await (await member.get('chats/'+conversationId)).json()).messages,[]);
  const accepted = await member.post('chats/send',{...message,attachmentIds:ids});
  assert.equal(accepted.status,201);
  const {attachments} = await accepted.json();
  assert.equal(attachments.length,12);
  assert.equal(attachments[0].mime,'application/octet-stream');
  await app.chat.idle();
  const draft = attachment(conversationId,'过期草稿.txt','草稿');
  assert.equal((await member.uploadPart(draft)).status,201);
  assert.equal((await member.post('chats/uploads/discard',{id:draft.id})).status,200);
  assert.equal((await member.post('chats/send',{...message,id:randomUUID(),attachmentIds:[draft.id]})).status,404);
  assert.equal((await member.uploadPart(draft)).status,201);
  const now = app.chat.now;
  app.chat.now = () => now()+24*60*60*1000+1;
  app.chat.expireUploads();
  app.chat.now = now;
  assert.equal((await member.post('chats/send',{...message,id:randomUUID(),attachmentIds:[draft.id]})).status,404);
  const path = 'files/input/'+attachments[0].id;
  assert.equal((await member.get(path+'?preview=1')).status,415);
  assert.deepEqual(Buffer.from(await (await member.get(path)).arrayBuffer()),file.bytes);
});
