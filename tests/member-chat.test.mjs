import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID, randomBytes} from 'node:crypto';
import {linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync,readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {URI} from 'otpauth';
import {createPrivateServer, loadMemberProxy} from '../private-server.mjs';
import {memberPrompt, safeCause} from '../member-chat.mjs';
import {AppServer} from '../app-server.mjs';
import {generatedImage} from '../chat-images.mjs';
import {codexWindows, migrateChat, todayStart, weeklyChange} from '../chat-usage.mjs';

test('旧版账号服务仅读取已配置的本机 Codex 代理，保留显式设置和手动启动环境', t => {
  const home = mkdtempSync(join(tmpdir(),'paw-member-env-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const dir = join(home,'.config','private-ai-workspace');
  const config = join(dir,'service.env');
  const env = {INVOCATION_ID:'test',PAW_PORT:'14311'};
  loadMemberProxy(env,home);
  assert.equal(env.PAW_CODEX_PROXY,undefined);
  mkdirSync(dir,{recursive:true});
  writeFileSync(config,'PAW_CODEX_PROXY="http://127.0.0.1:7890"\nUNRELATED=skip\n');
  const manual = {PAW_PORT:'14311'};
  loadMemberProxy(manual,home);
  assert.equal(manual.PAW_CODEX_PROXY,undefined);
  const disabled = {...env,PAW_CODEX_PROXY:''};
  loadMemberProxy(disabled,home);
  assert.equal(disabled.PAW_CODEX_PROXY,'');
  loadMemberProxy(env,home);
  assert.equal(env.PAW_CODEX_PROXY,'http://127.0.0.1:7890');
  assert.equal(env.UNRELATED,undefined);
  writeFileSync(config,'PAW_CODEX_PROXY=http://external.example:7890\n');
  delete env.PAW_CODEX_PROXY;
  assert.throws(() => loadMemberProxy(env,home),/PAW_CODEX_PROXY/);
  assert.equal(env.PAW_CODEX_PROXY,undefined);
});

function codexDouble() {
  const calls = [];
  let release = () => {};
  const gate = new Promise(resolve => { release = resolve; });
  const client = {
    closed: false,
    account: async () => 'chatgpt',
    models: async () => [{id:'gpt-test', name:'测试模型', efforts:['medium'], defaultEffort:'medium', isDefault:true}],
    thread: async params => {
      calls.push({kind:'thread', ...params});
      if (params.writable !== true || params.chat) throw new Error('成员对话参数错误。');
      return {id: params.threadId || 'thr-' + calls.length, cwd: params.cwd, status:{type:'idle'}};
    },
    read: async id => ({id, status:{type:'idle'}}),
    run: async params => {
      calls.push({kind:'run', text: params.text, model:params.model, effort:params.effort});
      params.onStart?.('turn-1');
      params.onUsage?.(40);
      params.onDelta?.('可见回复');
      if (params.text.includes('TOOL')) params.onItem?.({type:'commandExecution'});
      else params.onItem?.({type:'agentMessage'});
      if (params.text.includes('HOLD')) await gate;
      return {turnId:'turn-1', status:'completed', reply: params.text.includes('TOOL') ? '已在目录中执行命令。' : '可见回复'};
    },
    interrupt: async () => release(),
    close: async () => { client.closed = true; release(); }
  };
  return {calls, connect: async options => {
    if (options?.networkAccess === undefined) return client;
    return {...client, async close() { this.closed = true; release(); }};
  }};
}

async function setup(t, connect) {
  const data = mkdtempSync(join(tmpdir(), 'paw-chat-'));
  const app = createPrivateServer({data, connect, runner:{status:{ready:false, message:'未使用容器'}, async check(){ return this.status; }}});
  t.after(async () => {
    await app.close();
    rmSync(data, {recursive:true, force:true});
  });
  app.app.listen(0, '127.0.0.1');
  await once(app.app, 'listening');
  return {app, data, base:'http://127.0.0.1:' + app.app.address().port};
}

function client(base) {
  let cookie, me = {};
  const fetchApi = (path, options = {}) => fetch(base + '/api/' + path, {
    ...options, headers:{Origin:base, ...(cookie && {Cookie:cookie}), 'X-PAW-Session':me.sessionId || '',
      'X-PAW-CSRF':me.csrf || '', ...options.headers}
  });
  const post = (path, body = {}, headers = {}) => fetchApi(path, {method:'POST', body:JSON.stringify(body),
    headers:{'Content-Type':'application/json', 'X-PAW-Auth':'1', ...headers}});
  async function enroll(username, invite) {
    const started = await post('enroll', {invite, username, password:randomBytes(20).toString('hex')});
    assert.equal(started.status, 200);
    const {ticket, uri} = await started.json();
    const res = await post('confirm', {ticket, code:URI.parse(uri).generate()});
    assert.equal(res.status, 200);
    cookie = res.headers.get('set-cookie').split(';')[0];
    me = await (await fetchApi('me')).json();
    return me;
  }
  const page = () => fetch(base + '/', {headers: cookie ? {Cookie: cookie} : {}});
  return {get:fetchApi, post, enroll, page};
}

async function until(read, attempts = 100) {
  for (let i = 0; i < attempts; i++) {
    if (read()) return;
    await delay(10);
  }
  throw new Error('等待超时。');
}

test('未登录不能读取对话，成员只能看到自己的文字并且不能改额度', async t => {
  const bridge = codexDouble();
  const {app, base} = await setup(t, bridge.connect);
  const owner = client(base), member = client(base), other = client(base);
  assert.equal((await owner.get('chats')).status, 401);
  await owner.enroll('admin', app.accounts.setup().code);
  assert.match(await (await owner.page()).text(), /data-view="chat"/);
  const user = await member.enroll('member', (await (await owner.post('admin/invite')).json()).code);
  await other.enroll('other', (await (await owner.post('admin/invite')).json()).code);
  assert.equal((await member.post('admin/limits', {userId:user.id, daily:10, queue:2, chat:5})).status, 403);
  const created = await (await member.post('chats', {})).json();
  const clientId = randomUUID();
  const sent = await member.post('chats/send', {id:clientId, conversationId:created.id, text:'今天天气', model:'gpt-test', effort:'medium'});
  assert.equal(sent.status, 201);
  const sentBody = await sent.json();
  await app.chat.idle();
  const replay = await member.post('chats/send', {id:clientId, conversationId:created.id, text:'今天天气', model:'gpt-test', effort:'medium'});
  assert.equal(replay.status, 201);
  assert.equal((await replay.json()).id, sentBody.id);
  const changed = await member.post('chats/send', {id:clientId, conversationId:created.id, text:'另一句', model:'gpt-test', effort:'medium'});
  assert.equal(changed.status, 409);
  const history = await (await member.get('chats/' + created.id)).json();
  assert.equal(history.messages.length, 1);
  assert.equal(history.messages[0].text, '今天天气');
  assert.equal(history.messages[0].reply, '可见回复');
  assert.equal(history.conversation.title, '今天天气');
  assert.equal(history.quota.today, 1);
  assert.equal(JSON.stringify(history).includes('请在当前目录处理任务'), false);
  assert.equal((await other.get('chats/' + created.id)).status, 404);
  assert.equal((await other.post('chats/send', {id:randomUUID(), conversationId:created.id, text:'偷看', model:'gpt-test', effort:'medium'})).status, 404);
  assert.equal((await (await other.get('chats')).json()).conversations.length, 0);
  const board = await (await owner.get('admin/dashboard')).json();
  assert.equal(JSON.stringify(board).includes('今天天气'), false);
  assert.equal(JSON.stringify(board).includes('可见回复'), false);
  assert.equal(board.users.find(item => item.id === user.id).chat.today, 1);
  assert.equal(board.chats[0].model, 'gpt-test');
  assert.equal(board.chats[0].status, 'completed');
  const run = bridge.calls.find(item => item.kind === 'run');
  const thread = bridge.calls.find(item => item.kind === 'thread');
  assert.equal(run.text, memberPrompt('今天天气'));
  assert.equal(run.text.includes(thread.cwd), false);
  assert.equal(thread.writable, true);
  assert.equal(thread.chat, undefined);
});

test('上传原件独立保存，同名附件在对话内分别落盘，仅真实图片作为视觉输入', async t => {
  const bridge = codexDouble(), codex = await bridge.connect();
  const {app,base} = await setup(t,bridge.connect);
  const member = client(base);
  const me = await member.enroll('owner',app.accounts.setup().code);
  const conversationId = app.chat.create(me).id;
  const png = readFileSync(new URL('../public/icon-192.png',import.meta.url));
  const upload = (name,bytes) => app.chat.upload(me,{id:randomUUID(),name,conversationId,offset:0,size:bytes.length},bytes).id;
  const original = Buffer.from('这是一份文档');
  const attachmentIds = [upload('截图.png',original),upload('截图.png',png)];
  let input;
  codex.run = async params => {
    input = params;
    return {status:'completed',reply:'已收到。'};
  };
  await app.chat.send(me,{id:randomUUID(),conversationId,text:'',model:'gpt-test',effort:'medium',attachmentIds});
  await app.chat.idle();
  const {cwd} = bridge.calls.find(c => c.kind === 'thread');
  const paths = JSON.parse(input.text.match(/\["input-.*?"\]/)[0]);
  assert.equal(paths.length,2);
  assert.notEqual(paths[0],paths[1]);
  assert.equal(input.text.includes(cwd),false);
  assert.deepEqual(readFileSync(join(cwd,paths[0])),original);
  assert.deepEqual(input.localImages,[join(cwd,paths[1])]);
  assert.deepEqual(readFileSync(input.localImages[0]),png);
  writeFileSync(join(cwd,paths[0]),'已被编辑');
  const download = await member.get('files/input/'+attachmentIds[0]);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),original);
  assert.equal(app.chat.history(me,conversationId).conversation.title,'截图.png');
});

test('旧额度不再生效，保留可写上下文、文件额度和单条消息限制', async t => {
  const bridge = codexDouble();
  const {app, base} = await setup(t, bridge.connect);
  const owner = client(base), member = client(base);
  await owner.enroll('admin', app.accounts.setup().code);
  const user = await member.enroll('member', (await (await owner.post('admin/invite')).json()).code);
  app.chat.db.exec('CREATE TABLE chat_limits (user_id TEXT PRIMARY KEY, daily_limit INTEGER NOT NULL)');
  app.chat.db.prepare('INSERT INTO chat_limits VALUES (?,2)').run(user.id);
  assert.equal((await owner.post('admin/limits', {userId:user.id, daily:17, queue:3})).status, 200);
  assert.equal((await owner.post('admin/limits', {userId:user.id, chat:2})).status, 400);
  const board = await (await owner.get('admin/dashboard')).json();
  const updated = board.users.find(item => item.id === user.id);
  assert.equal(updated.chat.daily,undefined);
  assert.equal(updated.quota.daily,17);
  assert.equal(updated.quota.queue,3);
  const created = await (await member.post('chats', {})).json();
  assert.equal((await member.post('chats/send', {id:randomUUID(), conversationId:created.id, text:'请 TOOL', model:'gpt-test', effort:'medium'})).status, 201);
  await app.chat.idle();
  const history = await (await member.get('chats/' + created.id)).json();
  assert.equal(history.messages[0].reply, '已在目录中执行命令。');
  assert.equal(history.messages[0].status, 'completed');
  const remoteId = app.chat.db.prepare('SELECT remote_id FROM conversations WHERE id=?').get(created.id).remote_id;
  assert.ok(remoteId);
  assert.equal((await member.post('chats/send', {id:randomUUID(), conversationId:created.id, text:'再来一句', model:'gpt-test', effort:'medium'})).status, 201);
  await app.chat.idle();
  const threads = bridge.calls.filter(item => item.kind === 'thread');
  assert.equal(threads.at(-1).threadId, remoteId);
  assert.equal(threads.at(-1).writable, true);
  const send = text => member.post('chats/send', {id:randomUUID(), conversationId:created.id, text, model:'gpt-test', effort:'medium'});
  assert.equal((await send('字'.repeat(12000))).status,201);
  await app.chat.idle();
  assert.equal((await send('字'.repeat(12001))).status,400);
  assert.equal((await send('字'.repeat(25000))).status,413);
  assert.equal((await send('   ')).status,400);
  for (let i=4; i<=41; i++) {
    assert.equal((await send('第' + i + '条')).status,201);
    await app.chat.idle();
  }
  assert.equal(app.chat.quota(user).today,41);
  assert.match(safeCause(new Error('thread/start 被拒绝 (-32602)')), /无法打开对话/);
  assert.equal(safeCause(new Error('原始密钥 /home/user/.codex')), '对话没有完成，请稍后再试。');
});

test('成员对话按模型验证并原样转发 Ultra 与 Persistent', async t => {
  const bridge = codexDouble();
  const session = await bridge.connect();
  const previous = await session.models();
  const astra = {id:'gpt-6.3-astra',name:'GPT-6.3-Astra',efforts:['medium','ultra','persistent']};
  session.models = async () => [...previous,astra];
  const {app,base} = await setup(t,bridge.connect);
  const member = client(base);
  await member.enroll('admin',app.accounts.setup().code);
  const conversationId = (await (await member.post('chats')).json()).id;
  const send = (model,effort) => member.post('chats/send',{id:randomUUID(),conversationId,text:'测试',model,effort});
  assert.equal((await send(previous[0].id,'persistent')).status,400);
  for (const effort of ['persistent','ultra']) {
    assert.equal((await send(astra.id,effort)).status,201);
    await app.chat.idle();
    assert.equal(bridge.calls.at(-1).model,astra.id);
    assert.equal(bridge.calls.at(-1).effort,effort);
  }
  const {messages} = await (await member.get('chats/' + conversationId)).json();
  assert.deepEqual(messages.map(m => m.effort), ['persistent','ultra']);
});

test('读取登录状态短暂失败后恢复，共用一次连接检查，发送与轮询不重复查询模型', async t => {
  const bridge = codexDouble();
  const session = await bridge.connect();
  let reads = 0, catalogs = 0;
  session.account = async options => {
    assert.deepEqual(options,{statusOnly:true});
    if (++reads <= 2) throw new Error('getAuthStatus 被拒绝 (-32603)');
    return 'chatgpt';
  };
  const models = session.models;
  session.models = async () => { catalogs++; return models(); };
  const {app, base} = await setup(t,bridge.connect);
  const owner = client(base);
  await owner.enroll('admin',app.accounts.setup().code);
  const results = await Promise.all([owner.get('chats'),owner.get('chats')]);
  for (const response of results) assert.equal((await response.json()).connection.ok,true);
  const created = await (await owner.post('chats')).json();
  const body = {id:randomUUID(),conversationId:created.id,text:'test',model:'gpt-test',effort:'medium'};
  assert.equal((await owner.post('chats/send',body)).status,201);
  await app.chat.idle();
  await owner.get('chats');
  assert.equal(reads,3);
  assert.equal(catalogs,1);
  assert.equal(bridge.calls.filter(c => c.kind === 'run').length,1);
  assert.equal(app.chat.quota(app.accounts.users()[0]).today,1);
  const now = app.chat.now();
  app.chat.now = () => now + 61000;
  await app.chat.refresh();
  assert.equal(catalogs,2);
});

test('断开的子进程重新连接，不自动重发已交给 Codex 的消息', async t => {
  const first = codexDouble(), second = codexDouble();
  const session = await first.connect();
  let runs = 0, connects = 0;
  session.run = async () => {
    runs++;
    await session.close();
    throw new Error('Codex 连接中断，执行结果待核对。');
  };
  const {app,base} = await setup(t,async options => {
    if (options.networkAccess === undefined) return second.connect();
    return ++connects === 1 ? session : second.connect(options);
  });
  const owner = client(base);
  await owner.enroll('admin',app.accounts.setup().code);
  const created = await (await owner.post('chats')).json();
  const body = {id:randomUUID(),conversationId:created.id,text:'test',model:'gpt-test',effort:'medium'};
  assert.equal((await owner.post('chats/send',body)).status,201);
  await app.chat.idle();
  assert.equal((await (await owner.get('chats')).json()).connection.ok,true);
  assert.equal(connects,1);
  assert.equal(runs,1);
  assert.equal(second.calls.length,0);
  const history = await (await owner.get('chats/'+created.id)).json();
  assert.equal(history.messages.length,1);
  assert.equal(history.messages[0].status,'failed');
  assert.match(history.messages[0].error,/待核对/);
  assert.equal((await owner.post('chats/send',{...body,id:randomUUID(),text:'下一条'})).status,201);
  await app.chat.idle();
  assert.equal(connects,2);
  assert.equal(runs,1);
  assert.equal(second.calls.filter(c => c.kind === 'run').length,1);
});

test('持续读取失败时限制重试、区分登录和模型错误，不把服务端原文发给成员', async t => {
  const bridge = codexDouble();
  const session = await bridge.connect();
  let reads = 0;
  session.account = async () => { reads++; throw new Error('account/read 被拒绝 (-32603)'); };
  const {app} = await setup(t,bridge.connect);
  await assert.rejects(app.chat.refresh());
  assert.equal(reads,3);
  assert.match(app.chat.connection.error,/登录状态/);
  session.account = async () => 'chatgpt';
  session.models = async () => { throw new Error('model/list 响应超时，private details'); };
  await assert.rejects(app.chat.refresh());
  assert.match(app.chat.connection.error,/模型列表/);
  assert.doesNotMatch(app.chat.connection.error,/private details/);
  session.account = async () => null;
  await assert.rejects(app.chat.refresh(),/codex login/);
  assert.equal(session.closed,true);
});

test('慢速连接期间先返回本人历史，检查失败后可手动重连且不会触发发送', async t => {
  const bridge = codexDouble();
  const session = await bridge.connect();
  const blocked = Promise.withResolvers();
  let reads = 0;
  session.account = async () => {
    if (++reads === 1) return blocked.promise;
    return 'chatgpt';
  };
  const {app,base} = await setup(t,bridge.connect);
  const owner = client(base);
  await owner.enroll('admin',app.accounts.setup().code);
  const created = await (await owner.post('chats')).json();
  const pending = await (await owner.get('chats')).json();
  assert.deepEqual(pending.connection,{ok:false,checking:true});
  assert.equal(pending.conversations[0].id,created.id);
  let notified = 0;
  app.chat.changed = () => { notified++; };
  blocked.reject(new Error('account/read 响应超时'));
  await assert.rejects(app.chat.refreshing);
  assert.equal(notified,1);
  const failed = await (await owner.get('chats')).json();
  assert.match(failed.connection.error,/登录状态/);
  assert.equal(reads,1);
  const recovered = await (await owner.get('chats?reconnect=1')).json();
  assert.equal(recovered.connection.ok,true);
  assert.equal(reads,2);
  assert.equal(bridge.calls.length,0);
});

test('管理员单独授予联网，拒绝伪造、跨成员影响和旧会话，撤权中断并让排队消息离线续聊', async t => {
  const clients = [];
  const {app,base} = await setup(t,async options => {
    const bridge = codexDouble(), codex = await bridge.connect();
    if (options.networkAccess !== undefined) clients.push({options,codex,calls:bridge.calls});
    return codex;
  });
  const owner = client(base), member = client(base), other = client(base);
  await owner.enroll('admin',app.accounts.setup().code);
  const alice = await member.enroll('alice',app.accounts.invite().code);
  const bob = await other.enroll('bob',app.accounts.invite().code);
  const grant = {userId:alice.id,enabled:true};
  assert.equal(alice.networkAccess,false);
  assert.equal((await member.post('admin/network',grant)).status,403);
  assert.equal((await owner.post('admin/network',grant,{'X-PAW-CSRF':'invalid'})).status,403);
  assert.equal((await owner.post('admin/network',grant,{'X-PAW-Session':'old'})).status,401);
  assert.equal((await owner.post('admin/network',{...grant,enabled:'true'})).status,400);
  assert.equal((await owner.post('admin/network',{...grant,userId:randomUUID()})).status,404);
  const chat = app.chat.create(alice).id;
  const send = async (who,conversationId,text) => {
    const r = await who.post('chats/send',{id:randomUUID(),conversationId,text,model:'gpt-test',effort:'medium',networkAccess:true});
    assert.equal(r.status,201);
    return r.json();
  };
  await send(member,chat,'不能自行授权');
  await app.chat.idle();
  assert.equal(clients[0].calls[0].networkAccess,false);
  assert.equal((await owner.post('admin/network',grant)).status,200);
  assert.equal((await (await member.get('me')).json()).networkAccess,true);
  assert.equal((await (await other.get('me')).json()).networkAccess,false);
  const board = await (await owner.get('admin/dashboard')).json();
  assert.deepEqual(board.users.filter(u=>u.networkAccess).map(u=>u.id),[alice.id]);
  await send(other,app.chat.create(bob).id,'其他人仍然离线');
  await app.chat.idle();
  assert.equal(clients[1].calls[0].networkAccess,false);
  await send(member,chat,'联网续聊');
  await app.chat.idle();
  assert.equal(clients[2].options.networkAccess,true);
  assert.equal(clients[2].calls[0].threadId,'thr-1');
  assert.equal(clients[2].calls[0].networkAccess,true);
  assert.equal(clients[2].codex.closed,true);
  const running = await send(member,chat,'HOLD 联网');
  await until(() => app.chat.db.prepare('SELECT turn_id FROM messages WHERE id=?').get(running.id)?.turn_id);
  const queued = await send(member,chat,'撤权后执行');
  await owner.post('admin/network',{userId:bob.id,enabled:false});
  assert.equal(clients.at(-1).codex.closed,false);
  await owner.post('admin/network',{...grant,enabled:false});
  await app.chat.idle();
  const messages = app.chat.history(alice,chat).messages;
  assert.equal(messages.find(m=>m.id===running.id).status,'interrupted');
  assert.equal(messages.find(m=>m.id===queued.id).status,'completed');
  assert.equal(clients.at(-1).calls[0].threadId,'thr-1');
  assert.equal(clients.at(-1).calls[0].networkAccess,false);
  assert.equal(clients.filter(c=>c.options.networkAccess).length,2);
});

test('三个独立子进程并发，同对话顺序执行，跳过队头阻塞，空位自动补入且只取消指定任务', {timeout:30000}, async t => {
  const workers = [];
  const {app,base} = await setup(t,async options => {
    const isWorker = options.networkAccess !== undefined;
    const mode = isWorker && workers.length < 4 ? 'wait' : 'ok';
    if (isWorker) workers.push(options.cwd);
    return AppServer.connect({...options,command:process.execPath,args:[join(import.meta.dirname,'fixtures','app-server.mjs'),mode]});
  });
  const owner = client(base);
  const user = await owner.enroll('parallel',app.accounts.setup().code);
  const [a,b,c,d] = Array.from({length:4},()=>app.chat.create(user).id);
  const send = async (conversationId,text) => {
    const response = await owner.post('chats/send',{id:randomUUID(),conversationId,text,model:'test-model',effort:'medium'});
    assert.equal(response.status,201);
    return (await response.json()).id;
  };
  const read = id => app.chat.db.prepare('SELECT * FROM messages WHERE id=?').get(id);
  const first = await send(a,'A1'), follow = await send(a,'A2');
  const second = await send(b,'B'), third = await send(c,'C'), fourth = await send(d,'D');
  const started = id => read(id).turn_id && read(id).status === 'running';
  await until(()=>[first,second,third].every(started),1000);
  assert.equal(new Set(workers).size,3);
  assert.equal(read(follow).status,'queued');
  assert.equal(read(fourth).status,'queued');
  assert.equal(app.chat.quota(user).queued,2);
  assert.equal(app.chat.quota(user).pending,5);
  const list = (await (await owner.get('chats')).json()).conversations;
  assert.deepEqual(list.filter(r=>r.status==='running').map(r=>r.id).sort(),[a,b,c].sort());
  assert.deepEqual(list.filter(r=>r.status==='queued').map(r=>r.id),[d]);
  assert.equal((await owner.post('chats/cancel',{id:second})).status,200);
  await until(()=>started(fourth),1000);
  assert.equal(read(second).status,'interrupted');
  assert.ok([first,third,fourth].every(started));
  assert.equal(read(follow).status,'queued');
  app.chat.cancel(user.id,first);
  await until(()=>read(follow).status==='completed',1000);
  assert.equal(workers[0],workers[4]);
  assert.equal(read(follow).reply,'完成');
  assert.ok([third,fourth].every(started));
  for (const id of [third,fourth]) app.chat.cancel(user.id,id);
  await app.chat.idle();
  for (const id of [first,second,third,fourth,follow]) {
    assert.equal(read(id).week_delta,null);
    assert.equal(read(id).status,id===follow?'completed':'interrupted');
  }
  assert.equal(read(third).tokens,100);
  assert.equal(app.chat.quota(user).pending,0);
});

test('不同成员共用三个位置，撤权和停用只停止目标账号的全部相关任务', async t => {
  const workers = [];
  const {app,base} = await setup(t,async options => {
    const bridge = codexDouble(), worker = await bridge.connect();
    if (options.networkAccess !== undefined) workers.push({worker,options});
    return worker;
  });
  const owner = client(base);
  const admin = await owner.enroll('admin',app.accounts.setup().code);
  const alice = await client(base).enroll('alice',app.accounts.invite().code);
  const set = async enabled => assert.equal((await owner.post('admin/network',{userId:alice.id,enabled})).status,200);
  const hold = user => app.chat.send(user,{id:randomUUID(),conversationId:app.chat.create(user).id,
    text:'HOLD',model:'gpt-test',effort:'medium'});
  const status = message => app.chat.db.prepare('SELECT status FROM messages WHERE id=?').get(message.id).status;
  await set(true);
  const [a,b,c,d,e] = await Promise.all([hold(alice),hold(admin),hold(alice),hold(alice),hold(alice)]);
  await until(()=>workers.length===3);
  assert.deepEqual(workers.map(w=>w.options.networkAccess),[true,false,true]);
  assert.deepEqual([a,b,c,d,e].map(status),['running','running','running','queued','queued']);
  await set(false);
  await until(()=>workers.length===5);
  assert.deepEqual([a,b,c,d,e].map(status),['interrupted','running','interrupted','running','running']);
  assert.ok(workers.slice(3).every(w=>!w.options.networkAccess));
  assert.equal((await owner.post('admin/disable',{userId:alice.id,disabled:true})).status,200);
  await until(()=>[d,e].every(m=>status(m)==='interrupted'));
  assert.equal(status(b),'running');
  assert.equal(workers[1].worker.closed,false);
  app.chat.cancel(admin.id,b.id);
  await app.chat.idle();
  assert.ok(workers.every(w=>w.worker.closed));
});

test('三个对话同时关闭后只自动恢复排队消息，不重发已运行的任务', async t => {
  const {app,base,data} = await setup(t,async () => codexDouble().connect());
  const user = await client(base).enroll('admin',app.accounts.setup().code);
  for (let i=0;i<5;i++) {
    await app.chat.send(user,{id:randomUUID(),conversationId:app.chat.create(user).id,
      text:i<3?'HOLD '+i:'恢复 '+i,model:'gpt-test',effort:'medium'});
  }
  await until(()=>app.chat.db.prepare('SELECT count(turn_id) AS n FROM messages').get().n===3);
  assert.equal(app.chat.quota(user).queued,2);
  await app.close();
  const bridge = codexDouble();
  const second = createPrivateServer({data,connect:bridge.connect,runner:{status:{ready:false}}});
  try {
    second.app.listen(0,'127.0.0.1');
    await once(second.app,'listening');
    await second.chat.idle();
    const states = second.chat.db.prepare('SELECT status FROM messages ORDER BY rowid').all().map(r=>r.status);
    assert.deepEqual(states,['interrupted','interrupted','interrupted','completed','completed']);
    assert.deepEqual(bridge.calls.filter(c=>c.kind==='run').map(c=>c.text).sort(),[memberPrompt('恢复 3'),memberPrompt('恢复 4')]);
  } finally { await second.close(); }
});

test('队列满时拒绝新消息，停用账号会停止正在进行的对话', async t => {
  const bridge = codexDouble();
  const {app, base} = await setup(t, bridge.connect);
  const owner = client(base), member = client(base);
  await owner.enroll('admin', app.accounts.setup().code);
  const user = await member.enroll('member', (await (await owner.post('admin/invite')).json()).code);
  const created = await (await member.post('chats', {})).json();
  const running = await (await member.post('chats/send', {id:randomUUID(), conversationId:created.id, text:'HOLD 这一条', model:'gpt-test', effort:'medium'})).json();
  await until(() => app.chat.db.prepare('SELECT turn_id FROM messages WHERE id=?').get(running.id)?.turn_id);
  const queued = await (await member.post('chats/send', {id:randomUUID(), conversationId:created.id, text:'稍后', model:'gpt-test', effort:'medium'})).json();
  assert.equal(queued.status, 'queued');
  const next = await member.post('chats/send', {id:randomUUID(), conversationId:created.id, text:'第三条', model:'gpt-test', effort:'medium'});
  assert.equal(next.status,201);
  assert.equal((await member.post('chats/send', {id:randomUUID(), conversationId:created.id, text:'第四条', model:'gpt-test', effort:'medium'})).status, 429);
  assert.equal((await member.post('chats/cancel', {id:queued.id})).status, 200);
  assert.equal((await owner.post('admin/disable', {userId:user.id, disabled:true})).status, 200);
  await app.chat.idle();
  assert.equal(app.chat.db.prepare('SELECT status FROM messages WHERE id=?').get(running.id).status, 'interrupted');
  assert.equal(app.chat.db.prepare('SELECT status FROM messages WHERE id=?').get(queued.id).status, 'cancelled');
  assert.equal(app.chat.db.prepare('SELECT status FROM messages WHERE id=?').get((await next.json()).id).status,'cancelled');
  assert.equal((await member.get('chats')).status, 401);
});

const sample = (usedPercent,resetsAt,windowDurationMins = 10080) => ({usedPercent,windowDurationMins,resetsAt});
test('只识别 Codex 的周窗口，重置、倒退和缺失不产生用量，旧数据库升级可重复执行', () => {
  const now = Date.now(), reset = Math.floor(now/1000) + 3600;
  const raw = {email:'private',rateLimits:{limitId:'other',secondary:sample(100,reset)}};
  assert.equal(codexWindows(raw,now),null);
  raw.rateLimitsByLimitId = {codex:{primary:sample(11,reset),secondary:sample(42,reset,300),credits:'private'}};
  const limits = codexWindows(raw,now);
  assert.deepEqual(limits,{week:{used:11,reset:reset*1000},fiveHours:{used:42,reset:reset*1000}});
  assert.equal(codexWindows(raw,reset*1000),null);
  assert.equal(weeklyChange(limits.week,{used:20,reset:reset*1000+60000}),null);
  assert.equal(weeklyChange(limits.week,{used:12,reset:reset*1000+1000}),1);
  assert.equal(weeklyChange(limits.week,{used:1,reset:reset*1000}),null);
  assert.equal(weeklyChange(undefined,limits.week),null);
  assert.equal(weeklyChange(limits.week,limits.week),0);
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE conversations(id TEXT PRIMARY KEY)');
    db.exec("CREATE TABLE messages(id TEXT PRIMARY KEY, user_id TEXT, created INTEGER,status TEXT); INSERT INTO messages VALUES('1','x',1,'completed')");
    migrateChat(db);
    migrateChat(db);
    const row = db.prepare('SELECT * FROM messages').get();
    assert.equal(row.id,'1');
    assert.equal(row.tokens,null);
    assert.equal(row.week_delta,null);
    assert.equal(row.image_ratio,null);
  } finally { db.close(); }
});

test('按发送日统计本人近 7/30 天的模型、消息、Token 增量与周额度，切换线程不重复扣除', async t => {
  const bridge = codexDouble(), codex = await bridge.connect();
  const {app,base} = await setup(t,bridge.connect);
  const a = client(base), b = client(base);
  assert.equal((await a.get('usage')).status,401);
  await a.enroll('owner',app.accounts.setup().code);
  await b.enroll('member',(await (await a.post('admin/invite')).json()).code);
  const now = Date.now(), start = todayStart(now), reset = Math.floor(now/1000)+3600;
  const day = 86400000;
  const percentages = [1,2,3,4,6,6,7,8];
  const tokens = [100,155,200,231,12];
  codex.rateLimits = async () => ({rateLimits:{primary:sample(20,reset,300),secondary:sample(percentages.shift(),reset),
    credits:{email:'secret'}}});
  codex.models = async () => ['a','b'].map(id => ({id,name:id,efforts:['medium']}));
  codex.run = async params => {
    const total = tokens.shift();
    params.onStart(randomUUID());
    params.onUsage(total);
    params.onUsage(total-1);
    params.onUsage(total);
    return {status:'completed',reply:'不应出现在报告中'};
  };
  const conversationId = (await (await a.post('chats')).json()).id;
  const send = async (time,model) => {
    app.chat.now = () => time;
    const res = await a.post('chats/send',{id:randomUUID(),conversationId,text:'本人标题',model,effort:'medium'});
    assert.equal(res.status,201);
    await app.chat.idle();
  };
  await send(start-29*day-1,'a');
  await send(start-29*day,'a');
  await send(start-6*day-1,'a');
  await send(start-6*day,'b');
  codex.read = async () => ({status:{type:'active'}});
  await send(now,'b');
  const history = await (await a.get('chats/'+conversationId)).json();
  assert.deepEqual(history.messages.map(row => row.tokens),[100,55,45,31,12]);
  assert.equal(history.conversation.tokens,243);
  assert.equal(history.conversation.weekDelta,5);
  assert.equal((await a.get('usage?days=90')).status,400);
  const week = await (await a.get('usage?days=7')).json();
  assert.equal(week.total.messages,2);
  assert.equal(week.conversations[0].weekDelta,1);
  assert.equal(week.models[0].tokens,43);
  assert.deepEqual(week.activity.map(row => row.slot),[0,6]);
  assert.equal(week.limits.week.used,8);
  const month = await (await a.get('usage?days=30')).json();
  assert.equal(month.total.messages,4);
  assert.equal(month.total.tokens,143);
  assert.equal(month.total.weekDelta,4);
  assert.deepEqual(month.models.map(row => row.model),['a','b']);
  assert.doesNotMatch(JSON.stringify(month),/secret|不应出现/);
  const other = await (await b.get('usage?days=30')).json();
  assert.equal(other.total.messages,0);
  assert.equal(other.total.tokens,null);
  assert.doesNotMatch(JSON.stringify(other),/本人标题/);
  app.chat.now = () => reset*1000;
  const next = await (await a.get('chats/'+conversationId)).json();
  assert.equal(next.conversation.weekDelta,null);
  assert.equal(next.messages.at(-1).weekDelta,1);
  codex.read = async () => ({status:{type:'idle'}});
  tokens.push(undefined,50,65);
  for (let i=0;i<3;i++) await send(reset*1000+i,'b');
  const gap = await (await a.get('chats/'+conversationId)).json();
  assert.deepEqual(gap.messages.slice(-3).map(m => m.tokens),[null,null,15]);
});

test('生图只接受本线程的可信图像事件，历史、预览和下载按成员隔离，额度查询失败不影响生成',async t => {
  const bridge = codexDouble(), codex = await bridge.connect();
  const {app,base} = await setup(t,bridge.connect);
  const a = client(base), b = client(base);
  await a.enroll('owner',app.accounts.setup().code);
  await b.enroll('member',(await (await a.post('admin/invite')).json()).code);
  const conversationId = (await (await b.post('chats')).json()).id;
  const input = {id:randomUUID(),conversationId,text:'云海',model:'gpt-test',effort:'medium',imageRatio:'3:2'};
  assert.equal((await b.post('chats/send',{...input,imageRatio:'no'})).status,400);
  assert.equal((await b.post('chats/send',{...input,text:'x'.repeat(12001)})).status,400);
  const png = readFileSync(new URL('../public/icon-192.png',import.meta.url));
  const item = {type:'imageGeneration',status:'completed',result:png.toString('base64')};
  const home = mkdtempSync(join(tmpdir(),'paw-images-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const folder = join(home,'generated_images','thread');
  mkdirSync(folder,{recursive:true});
  const saved = {type:'imageGeneration',status:'completed',savedPath:join(folder,'a.png')};
  writeFileSync(saved.savedPath,png);
  assert.deepEqual(generatedImage(saved,'thread',home).content,png);
  assert.equal(generatedImage(saved,'other',home),undefined);
  assert.equal(generatedImage({...item,result:Buffer.from('<svg/>').toString('base64')},'thread'),undefined);
  codex.rateLimits = async () => { throw Error('private'); };
  let prompt;
  codex.run = async params => {
    prompt = params.text;
    params.onItem({...item,status:'inProgress'});
    params.onItem(item);
    params.onItem(item);
    return {status:'completed',reply:''};
  };
  const result = await (await b.post('chats/send',input)).json();
  await app.chat.idle();
  assert.match(prompt,/image_generation.*3:2.*\n\n云海/);
  assert.equal((await b.post('chats/send',{...input,imageRatio:'1:1'})).status,409);
  const path = 'images/'+result.id;
  assert.equal((await a.get(path)).status,404);
  assert.equal((await client(base).get(path)).status,401);
  assert.deepEqual(await (await a.get('images')).json(),[]);
  assert.equal((await (await b.get('images')).json())[0].caption,'云海');
  const image = await b.get(path);
  assert.equal(image.headers.get('content-type'),'image/png');
  assert.equal(image.headers.get('cache-control'),'no-store');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()),png);
  assert.match((await b.get(path+'?download')).headers.get('content-disposition'),/^attachment/);
  const messages = async () => (await (await b.get('chats/'+conversationId)).json()).messages;
  assert.equal((await messages())[0].hasImage,true);
  assert.equal((await messages())[0].weekDelta,null);
  assert.equal((await (await b.get('usage')).json()).total.images,1);
  codex.run = async () => ({status:'completed',reply:'一段文字'});
  await b.post('chats/send',{...input,id:randomUUID()});
  await app.chat.idle();
  assert.equal((await messages())[1].status,'failed');
  assert.match((await messages())[1].error,/未收到/);
});

test('文章标题链接可预览和下载，旧回复首次打开时恢复，文件按消息和成员隔离',async t => {
  const bridge = codexDouble(), codex = await bridge.connect();
  const {app,base} = await setup(t,bridge.connect);
  const owner = client(base), member = client(base);
  await owner.enroll('owner',app.accounts.setup().code);
  await member.enroll('member',(await (await owner.post('admin/invite')).json()).code);
  const conversationId = (await (await member.post('chats')).json()).id;
  const name = '海边观鸟的行为观察.md';
  const source = '# 海边观鸟\n\n这是**文章正文**。';
  const reply = '[《海边观鸟的行为观察》](./' + name + ')\n\n正文约五百字。';
  let cwd;
  codex.run = async () => {
    cwd = bridge.calls.find(c => c.kind === 'thread').cwd;
    writeFileSync(join(cwd,name),source);
    writeFileSync(join(cwd,'文章 2.txt'),'普通文本');
    writeFileSync(join(cwd,'archive.zip'),Buffer.from([1,0,2]));
    writeFileSync(join(cwd,'..','outside.md'),'其他文件');
    linkSync(join(cwd,'..','outside.md'),join(cwd,'hard.md'));
    const sibling = join(cwd,'..','sibling');
    mkdirSync(sibling);
    writeFileSync(join(sibling,'outside.md'),'其他对话');
    symlinkSync(sibling,join(cwd,'linked'),'junction');
    return {status:'completed',reply:reply+'\n\n[文本](文章%202.txt) [压缩包](archive.zip) [重复](./'+name+
      ') [父目录](%2e%2e/outside.md) [目录链接](linked/outside.md) [硬链接](hard.md) [无效](%zz) [外部](https://example.com)'};
  };
  const sent = await (await member.post('chats/send',{id:randomUUID(),conversationId,text:'文章',model:'gpt-test',effort:'medium'})).json();
  await app.chat.idle();
  writeFileSync(join(cwd,name),'原文件已改写');
  const getMessages = async () => (await (await member.get('chats/'+conversationId)).json()).messages;
  const [message] = await getMessages();
  assert.equal(message.id,sent.id);
  assert.equal(message.status,'completed');
  assert.doesNotMatch(JSON.stringify(message),/文章正文/);
  const assets = message.assets;
  assert.deepEqual(Object.keys(assets),['./'+name,'文章%202.txt','archive.zip']);
  const article = assets['./'+name];
  assert.equal(article.preview,'markdown');
  assert.equal(article.name,name);
  assert.equal(article.size,Buffer.byteLength(source));
  const file = 'files/'+article.id;
  assert.equal((await client(base).get(file)).status,401);
  assert.equal((await owner.get(file)).status,404);
  assert.equal((await owner.get(file+'?preview=1')).status,404);
  assert.equal((await member.get(file+'?preview=1',{headers:{'X-PAW-Session':'wrong'}})).status,401);
  assert.equal((await member.get('files/chat/'+sent.id)).status,404);
  assert.equal((await member.get('files/chat/'+name)).status,404);
  assert.equal((await (await member.get(file+'?preview=1')).json()).text,source);
  const download = await member.get(file+'?download=1');
  assert.equal(download.headers.get('content-disposition'),"attachment; filename*=UTF-8''"+encodeURIComponent(name));
  assert.equal(download.headers.get('content-type'),'application/octet-stream');
  assert.equal(download.headers.get('cache-control'),'no-store');
  assert.equal(await download.text(),source);
  assert.equal(assets['文章%202.txt'].preview,'text');
  assert.equal(assets['archive.zip'].preview,null);
  assert.equal((await member.get('files/'+assets['archive.zip'].id+'?preview=1')).status,415);
  assert.doesNotMatch(await (await owner.get('admin/dashboard')).text(),/观鸟|文章正文/);

  // Reproduce an old server that persisted only the raw Markdown answer.
  app.chat.db.prepare('DELETE FROM chat_files WHERE message_id=?').run(sent.id);
  app.chat.db.prepare('UPDATE messages SET assets=NULL,reply=? WHERE id=?').run(reply,sent.id);
  const [legacy] = await getMessages();
  const recovered = legacy.assets['./'+name];
  assert.ok(recovered);
  assert.equal((await (await member.get('files/'+recovered.id+'?preview=1')).json()).text,'原文件已改写');
  rmSync(join(cwd,name));
  assert.deepEqual((await getMessages())[0].assets,legacy.assets);
  assert.equal(app.chat.db.prepare('SELECT count(*) AS n FROM chat_files').get().n,1);
});
