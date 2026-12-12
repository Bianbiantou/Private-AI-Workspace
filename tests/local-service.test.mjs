import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {Store} from '../store.mjs';
import {AppServer} from '../app-server.mjs';
import {LocalService} from '../local-service.mjs';

async function fixture(t, mode = 'ok') {
  const root = fs.mkdtempSync(join(tmpdir(), 'paw-local-'));
  const store = new Store(root);
  const service = new LocalService(store, {}, options => AppServer.connect({
    ...options, command: process.execPath, args: [join(import.meta.dirname, 'fixtures/app-server.mjs'), mode]
  }));
  t.after(async () => {
    await service.close();
    store.close();
    fs.rmSync(root, {recursive: true, force: true});
  });
  await service.refresh();
  const c = store.newConversation('本地测试', 'projectless');
  const submit = (data = {}) => service.submit({
    id: randomUUID(), conversationId: c.id, text: '测试', model: 'test-model', effort: 'medium', ...data
  });
  return {store, service, submit, c};
}

test('独占目录时拒绝第二个实例，正常关闭后才允许恢复发送中的请求', t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'paw-lock-'));
  let store = new Store(root, {exclusive:true});
  t.after(() => {
    store.close();
    fs.rmSync(root, {recursive:true, force:true});
  });
  const chat = store.newConversation('目录锁', 'projectless');
  const id = randomUUID();
  store.submit(id, chat.id, {model:'test-model'});
  store.update(id, {status:'sending'});
  assert.equal(store.openTaskCount(), 1);
  assert.throws(() => new Store(root, {exclusive:true}), /独占/);
  assert.equal(store.request(id).status, 'sending');
  store.close();
  store = new Store(root, {exclusive:true});
  assert.equal(store.request(id).status, 'uncertain');
});

test('任务记录始终保留待核对和排队任务，另附最近 30 条结束记录', async t => {
  const {store, submit} = await fixture(t);
  const first = submit();
  store.update(first.id, {status:'uncertain'});
  const queued = submit({conversationId:store.newConversation('队列','projectless').id});
  const chat = store.newConversation('历史','projectless');
  const ids = [];
  for (let i = 0; i < 32; i++) {
    const {id} = submit({conversationId:chat.id});
    store.update(id, {status:'completed'});
    ids.push(id);
  }
  const {rows, counts} = store.taskOverview();
  assert.equal(counts.total, 34);
  assert.equal(counts.completed, 32);
  assert.deepEqual(rows.map(r => r.id), [queued.id, first.id, ...ids.reverse().slice(0,30)]);
});

test('直连任务保留对话和轮次编号，附件只在对话目录内处理，重复提交不派发', async t => {
  const {store, service, submit, c} = await fixture(t);
  const file = store.upload('资料.csv', Buffer.from('test'));
  const r = submit({attachmentIds: [file.id]});
  await Promise.all([service.tick(), service.tick()]);
  const result = store.request(r.id);
  assert.equal(result.status, 'completed');
  assert.equal(result.reply, '完成');
  assert.equal(result.turn_id, 'turn-1');
  assert.equal(store.conversation(c.id).remote_id, 'thread');
  const cwd = service.directory(c);
  const dir = fs.readdirSync(cwd)[0];
  assert.equal(fs.readFileSync(join(cwd, dir, '1-资料.csv'), 'utf8'), 'test');
  assert.equal(submit({id: r.id, attachmentIds: [file.id]}).status, 'completed');
  const next = submit();
  await service.tick();
  assert.equal(store.request(next.id).turn_id, 'turn-2');
  assert.equal(store.taskOverview().usage.tokens, 200);
  assert.equal(store.taskOverview().usage.conversations, 1);
  assert.ok(store.request(next.id).started);
});

test('任务概览只含必要元数据，排队按提交顺序，统计不重复累加', async t => {
  const {service,store,submit,c} = await fixture(t);
  assert.equal(store.taskOverview().usage.tokens, null);
  const first = submit({text:'保密内容'});
  const secondChat = store.newConversation('对话二','projectless');
  const second = submit({conversationId:secondChat.id});
  const third = submit({conversationId:store.newConversation('对话三','projectless').id});
  store.update(first.id,{status:'sent',turn_id:'private-id',reply:'保密回复'});
  assert.deepEqual(store.taskOverview().rows.map(r => r.id),[first.id,second.id,third.id]);
  await service.cancel(second.id);
  store.recordUsage(c.id, 100);
  store.recordUsage(c.id, 100);
  store.recordUsage(secondChat.id, 41);
  const overview = store.taskOverview();
  assert.equal(overview.counts.running, 1);
  assert.equal(overview.counts.queued, 1);
  assert.equal(overview.usage.tokens, 141);
  assert.equal(overview.rows[1].id,third.id);
  assert.doesNotMatch(JSON.stringify(overview), /保密|private-id|payload|uploads/);
});

test('直连拒绝项目对话、邮件与被改动的附件', async t => {
  const {store, service, submit, c} = await fixture(t);
  assert.throws(() => submit({conversationId: store.newConversation('项目').id}), /本地/);
  assert.throws(() => submit({notify: true}), /邮件/);
  const file = store.upload('data.txt', Buffer.from('abc'));
  fs.writeFileSync(file.path, 'xyz');
  const r = submit({attachmentIds: [file.id]});
  await service.tick();
  assert.equal(store.request(r.id).status, 'failed');
  assert.equal(store.conversation(c.id).remote_id, null);
});

test('取消正在创建对话的任务，不保存空线程或派发消息', async t => {
  const {store, service, submit, c} = await fixture(t);
  const r = submit();
  const thread = service.client.thread.bind(service.client);
  service.client.thread = async options => {
    await service.cancel(r.id);
    return thread(options);
  };
  await service.tick();
  assert.equal(store.request(r.id).status, 'cancelled');
  assert.equal(store.conversation(c.id).remote_id, null);
});

test('未登录时清空模型列表，外部 CLI 登录后刷新会新建连接', async t => {
  const {service} = await fixture(t);
  const previous = service.client;
  previous.account = async () => null;
  await assert.rejects(service.refresh(), /codex login/);
  assert.equal(previous.closed, true);
  assert.deepEqual(service.modelList, []);
  await service.refresh();
  assert.notEqual(previous, service.client);
  assert.equal(service.connection.ok, true);
  assert.equal(service.modelList.length, 1);
});

test('排队时可取消，运行中等待 App Server 确认中断', async t => {
  const {store, service, submit} = await fixture(t, 'wait');
  const first = submit();
  await service.cancel(first.id);
  assert.equal(store.request(first.id).status, 'cancelled');
  const second = submit();
  const started = Promise.withResolvers();
  const run = service.client.run.bind(service.client);
  service.client.run = options => run({...options, onStart: id => {options.onStart(id); started.resolve();}});
  const work = service.tick();
  await started.promise;
  assert.equal(store.request(second.id).status, 'sent');
  await service.cancel(second.id);
  await work;
  assert.equal(store.request(second.id).status, 'interrupted');
});

test('发送时断线，保留远端编号，不自动重发或错误关联历史', async t => {
  const {store, service, submit, c} = await fixture(t, 'lost');
  const r = submit();
  await service.tick();
  assert.equal(store.conversation(c.id).remote_id, 'thread');
  assert.equal(store.request(r.id).status, 'uncertain');
  await service.tick();
  assert.equal(store.request(r.id).status, 'uncertain');
  assert.equal(store.request(r.id).turn_id, null);
  assert.equal(store.request(r.id).reply, '');
});

test('重启后只读核对指定轮次，保存可下载文件', async t => {
  const {store, service, submit, c} = await fixture(t);
  const r = submit();
  const cwd = service.directory(c);
  fs.writeFileSync(join(cwd, 'result.csv'), 'value\n42');
  store.link(c.id, 'thread');
  store.update(r.id, {status: 'sent', turn_id: 'target'});
  await service.close();
  const restarted = new LocalService(store, {}, async () => ({
    account: async () => 'chatgpt', models: async () => service.modelList,
    read: async () => ({id: 'thread', cwd}),
    turns: async (_, cursor) => cursor ? {data: [{id: 'target', status: 'completed',
      items: [{type: 'agentMessage', text: '[结果](result.csv)'}]}]} :
      {data: [{id: 'other', status: 'failed', items: []}], nextCursor: 'page2'}
  }));
  assert.equal(store.request(r.id).status, 'uncertain');
  await restarted.tick();
  const result = store.request(r.id);
  assert.equal(result.status, 'completed');
  const file = store.file(result.assets['result.csv'].id);
  assert.equal(fs.readFileSync(file.path, 'utf8'), 'value\n42');
});
