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
import {memberPrompt, safeCause} from '../member-chat.mjs';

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
      calls.push({kind:'run', text: params.text});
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
  return {calls, connect: async () => client};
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
  return {app, base:'http://127.0.0.1:' + app.app.address().port};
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

async function until(read) {
  for (let i = 0; i < 100; i++) {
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

test('可写对话会保留命令执行的回复并沿用上下文，额度用完后拒绝', async t => {
  const bridge = codexDouble();
  const {app, base} = await setup(t, bridge.connect);
  const owner = client(base), member = client(base);
  await owner.enroll('admin', app.accounts.setup().code);
  const user = await member.enroll('member', (await (await owner.post('admin/invite')).json()).code);
  assert.equal((await owner.post('admin/limits', {userId:user.id, daily:17, queue:3, chat:5})).status, 200);
  assert.equal((await owner.post('admin/limits', {userId:user.id, chat:2})).status, 200);
  const board = await (await owner.get('admin/dashboard')).json();
  const updated = board.users.find(item => item.id === user.id);
  assert.equal(updated.chat.daily,2);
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
  assert.equal((await member.post('chats/send', {id:randomUUID(), conversationId:created.id, text:'第三句', model:'gpt-test', effort:'medium'})).status, 429);
  assert.equal(safeCause(new Error('thread/start 被拒绝 (-32602)')), 'Codex 连接中断，请稍后再试。');
  assert.equal(safeCause(new Error('原始密钥 /home/user/.codex')), '对话没有完成，请稍后再试。');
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
  assert.equal((await member.post('chats/send', {id:randomUUID(), conversationId:created.id, text:'第三条', model:'gpt-test', effort:'medium'})).status, 429);
  assert.equal((await member.post('chats/cancel', {id:queued.id})).status, 200);
  assert.equal((await owner.post('admin/disable', {userId:user.id, disabled:true})).status, 200);
  await app.chat.idle();
  assert.equal(app.chat.db.prepare('SELECT status FROM messages WHERE id=?').get(running.id).status, 'interrupted');
  assert.equal(app.chat.db.prepare('SELECT status FROM messages WHERE id=?').get(queued.id).status, 'cancelled');
  assert.equal((await member.get('chats')).status, 401);
});
