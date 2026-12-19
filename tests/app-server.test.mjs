import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {AppServer, codexEnvironment, publicNetworkConfig, failureReason} from '../app-server.mjs';

const program = join(import.meta.dirname, 'fixtures/app-server.mjs');
const options = (mode, extra) => ({command: process.execPath, args: [program, mode], ...extra});
const session = async (t, mode = 'ok', extra) => {
  const client = await AppServer.connect(options(mode, extra));
  t.after(() => client.close());
  return client;
};
const input = {threadId: 'thread', text: '你好\n第二行', model: 'test-model', effort: 'medium'};

test('成员登录检查不读取令牌，只有缺少状态接口才回退到账号资料查询', async t => {
  const status = await session(t,'status-only');
  assert.equal(await status.account({statusOnly:true}),'chatgpt');
  const older = await session(t,'profile-only');
  assert.equal(await older.account({statusOnly:true}),'chatgpt');
  const signedOut = await session(t,'signed-out');
  assert.equal(await signedOut.account({statusOnly:true}),null);
  const failed = await session(t,'auth-error');
  await assert.rejects(failed.account({statusOnly:true}),{rpcCode:-32603,message:'getAuthStatus 被拒绝 (-32603)'});
});

test('JSONL 握手、并行请求乱序应答、登录状态脱敏', async t => {
  const c = await session(t, 'reorder');
  const [type, models] = await Promise.all([c.account(), c.models()]);
  assert.equal(type, 'chatgpt');
  assert.equal(models[0].id, 'test-model');
  assert.deepEqual(models[0].efforts, ['medium']);
});

test('旧目录补充 GPT-6.3-Astra，分页返回的原生选项和隐藏标记优先', async t => {
  const legacy = await session(t, 'astra-legacy');
  const models = await legacy.models();
  assert.deepEqual(models.map(m => m.id), ['gpt-6.2-astra','gpt-6.3-astra']);
  assert.equal(models[1].defaultEffort, 'medium');
  assert.deepEqual(models[1].efforts, ['low','medium','high','xhigh','max','ultra','persistent']);
  for (const effort of ['ultra','persistent']) {
    const result = await legacy.run({...input,model:models[1].id,effort});
    assert.equal(result.status, 'completed');
  }
  const listed = await session(t, 'astra-listed');
  const actual = (await listed.models()).filter(m => m.id === 'gpt-6.3-astra');
  assert.deepEqual(actual.map(m => m.efforts), [['medium']]);
  const hidden = await session(t, 'astra-hidden');
  assert.deepEqual((await hidden.models()).map(m => m.id), ['gpt-6.2-astra']);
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

test('图片按选择顺序作为本地图片输入传给 Codex', async t => {
  const c = await session(t,'input-images');
  const result = await c.run({...input,localImages:['input-1/照片.jpg','input-1/截图.png']});
  assert.equal(result.status,'completed');
});

test('成员对话与个人版一样使用可写工作区，不能同时要求关闭工具', async t => {
  const c = await session(t);
  assert.equal((await c.thread({cwd: process.cwd(), writable: true, model: 'test-model'})).id, 'thread');
  await assert.rejects(c.thread({cwd: process.cwd(), chat: true, writable: true}), /不能写入/);
});

test('策略不符时停止发送，失败轮次不标记成功', async t => {
  const c = await session(t, 'network');
  await assert.rejects(c.thread({cwd: process.cwd()}), /沙箱/);
  const failed = await session(t, 'fail');
  const result = await failed.run(input);
  assert.equal(result.status, 'failed');
  assert.match(result.error, /HTTP 403/);
  assert.doesNotMatch(JSON.stringify(result), /sensitive/);
  assert.match(failureReason({codexErrorInfo: 'usageLimitExceeded'}), /上限/);
  assert.match(failureReason({codexErrorInfo: 'unauthorized'}), /授权/);
});

test('联网仅接受专属进程、指定目录和受管代理，续聊也校验服务端实际策略', async t => {
  const options = {cwd:process.cwd(), writable:true,networkAccess:true};
  const offline = await session(t);
  await assert.rejects(offline.thread(options),/联网权限/);
  const online = await session(t,'ok',{networkAccess:true});
  await assert.rejects(online.thread({...options,networkAccess:false}),/联网权限/);
  await assert.rejects(online.thread({...options,writable:false}),/联网权限/);
  const {id} = await online.thread(options);
  assert.equal((await online.thread({...options,threadId:id})).id,id);
  for (const mode of ['unmanaged','other-root','ignored']) {
    const c = await session(t,mode,{networkAccess:true});
    await assert.rejects(c.thread(options),/沙箱/);
    await assert.rejects(c.thread({...options,threadId:id}),/沙箱/);
  }
});

test('仅接受显式设置的本机代理，保留主服务环境', () => {
  const env = {PATH:'path', HTTPS_PROXY:'unchanged', PAW_CODEX_PROXY:'http://127.0.0.1:7890'};
  const child = codexEnvironment(env);
  assert.equal(child.HTTPS_PROXY, env.PAW_CODEX_PROXY);
  assert.equal(child.http_proxy, env.PAW_CODEX_PROXY);
  assert.match(child.NO_PROXY, /127.0.0.1/);
  assert.equal(env.HTTPS_PROXY, 'unchanged');
  assert.equal(codexEnvironment({PATH:'path'}).HTTPS_PROXY, undefined);
  for (const value of ['http://127.0.0.1:7890@remote.test','http://host:8080','http://127.0.0.1:65536','http://127.0.0.1:0']) {
    assert.throws(() => codexEnvironment({PAW_CODEX_PROXY:value}), /PAW_CODEX_PROXY/);
  }
});

test('联网沙箱仅跟随服务器配置的 PAW 回环代理，不能注入其他代理或开启内网', () => {
  const rules = env => publicNetworkConfig(process.cwd(),env).permissions['paw-public'].network;
  assert.equal(rules({HTTPS_PROXY:'http://example.org'}).allow_upstream_proxy,false);
  assert.throws(() => rules({PAW_CODEX_PROXY:'http://10.0.0.1:1234'}),/PAW_CODEX_PROXY/);
  const env = {PAW_CODEX_PROXY:'http://127.0.0.1:7890',ALL_PROXY:'http://example.org'};
  assert.equal(rules(env).allow_upstream_proxy,true);
  assert.equal(rules(env).allow_local_binding,false);
  assert.equal(codexEnvironment(env,true).ALL_PROXY,undefined);
  assert.equal(codexEnvironment(env).ALL_PROXY,env.ALL_PROXY);
  assert.equal(codexEnvironment(env).HTTPS_PROXY,env.PAW_CODEX_PROXY);
  assert.ok(!JSON.stringify(publicNetworkConfig(process.cwd(),env)).includes('7890'));
});

test('过滤其他轮次或异常的 Token 统计事件', async t => {
  const c = await session(t);
  const snapshots = [];
  await c.run({...input,onUsage: value => snapshots.push(value)});
  assert.deepEqual(snapshots, [100]);
});

test('额度查询超时不打断对话，接收账号级通知和本轮生图结果',async t => {
  const slow = await session(t,'slow-limits',{rpcTimeout:1000});
  await assert.rejects(slow.rateLimits(),/响应超时/);
  assert.equal((await slow.run(input)).status,'completed');
  const c = await session(t,'image');
  assert.equal((await c.rateLimits()).rateLimits.secondary.usedPercent,9);
  const events = [],images = [];
  await c.run({...input,onLimits:report => events.push(report.rateLimits.secondary.usedPercent),
    onItem:item => { if (item.type === 'imageGeneration') images.push(item.id); }});
  assert.deepEqual(events,[11]);
  assert.deepEqual(images,['image-1']);
});

test('串行执行并等待中断的最终确认', async t => {
  const c = await session(t, 'wait');
  const started = Promise.withResolvers();
  const task = c.run({...input, onStart: started.resolve});
  await assert.rejects(c.run(input), /另一项/);
  await c.interrupt(input.threadId, await started.promise);
  assert.equal((await task).status, 'interrupted');
});

test('单轮超过 10 分钟仍可正常完成，不会自动请求中断', async t => {
  const c = await session(t);
  const interrupt = t.mock.method(c, 'interrupt');
  t.mock.timers.enable({apis: ['setTimeout']});
  const started = Promise.withResolvers();
  const task = c.run({...input, onStart: started.resolve});
  await started.promise;
  t.mock.timers.tick(60 * 60 * 1000);
  assert.deepEqual(await task, {turnId: 'turn-1', status: 'completed', reply: '完成'});
  assert.equal(interrupt.mock.callCount(), 0);
});

test('子进程退出、损坏 JSONL、超时及命令不存在均能收尾', async t => {
  const c = await session(t, 'exit');
  await assert.rejects(c.account(), /中断/);
  assert.equal(c.closed, true);
  await assert.rejects(AppServer.connect(options('broken')), /JSONL/);
  await assert.rejects(AppServer.connect(options('hang', {rpcTimeout: 150})), /超时/);
  await assert.rejects(AppServer.connect({command: 'paw-missing-codex'}), /无法启动/);
});
