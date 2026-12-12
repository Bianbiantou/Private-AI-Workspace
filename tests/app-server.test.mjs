import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {AppServer} from '../app-server.mjs';

const program = join(import.meta.dirname, 'fixtures/app-server.mjs');
const options = (mode, extra) => ({command: process.execPath, args: [program, mode], ...extra});
const session = async (t, mode = 'ok', extra) => {
  const client = await AppServer.connect(options(mode, extra));
  t.after(() => client.close());
  return client;
};
const input = {threadId: 'thread', text: '你好\n第二行', model: 'test-model', effort: 'medium'};

test('JSONL 握手、并行请求乱序应答、登录状态脱敏', async t => {
  const c = await session(t, 'reorder');
  const [type, models] = await Promise.all([c.account(), c.models()]);
  assert.equal(type, 'chatgpt');
  assert.equal(models[0].id, 'test-model');
  assert.deepEqual(models[0].efforts, ['medium']);
});

test('关联早到事件、忽略其他轮次、拒绝审批、优先采用最终回答，支持续聊', async t => {
  const c = await session(t);
  const {id} = await c.thread({cwd: process.cwd()});
  const deltas = [];
  const result = await c.run({...input, threadId: id, onDelta: d => deltas.push(d)});
  assert.deepEqual(deltas, ['进度']);
  assert.deepEqual(result, {turnId: 'turn-1', status: 'completed', reply: '完成'});
  await c.thread({threadId: id, cwd: process.cwd()});
  assert.equal((await c.run(input)).turnId, 'turn-2');
  assert.equal((await c.read(id)).id, id);
  assert.equal((await c.turns(id)).data[0].status, 'completed');
});

test('策略不符时停止发送，失败轮次不标记成功', async t => {
  const c = await session(t, 'network');
  await assert.rejects(c.thread({cwd: process.cwd()}), /沙箱/);
  const failed = await session(t, 'fail');
  assert.equal((await failed.run(input)).status, 'failed');
});

test('串行执行并等待中断的最终确认', async t => {
  const c = await session(t, 'wait');
  const started = Promise.withResolvers();
  const task = c.run({...input, onStart: started.resolve});
  await assert.rejects(c.run(input), /另一项/);
  await c.interrupt(input.threadId, await started.promise);
  assert.equal((await task).status, 'interrupted');
});

test('轮次超时请求中断', async t => {
  const c = await session(t, 'wait', {turnTimeout: 50});
  assert.equal((await c.run(input)).status, 'interrupted');
});

test('子进程退出、损坏 JSONL、超时及命令不存在均能收尾', async t => {
  const c = await session(t, 'exit');
  await assert.rejects(c.account(), /中断/);
  assert.equal(c.closed, true);
  await assert.rejects(AppServer.connect(options('broken')), /JSONL/);
  await assert.rejects(AppServer.connect(options('hang', {rpcTimeout: 150})), /超时/);
  await assert.rejects(AppServer.connect({command: 'paw-missing-codex'}), /无法启动/);
});
