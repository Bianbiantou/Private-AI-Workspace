import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

test('独立网页服务只推送变更信号，任务结果与用量可读，关闭时断开订阅', {timeout:30000}, async t => {
  const project = resolve(import.meta.dirname, '..');
  const parent = join(project, 'runtime', 'tests');
  mkdirSync(parent, {recursive:true});
  const cwd = mkdtempSync(join(parent, 'direct-'));
  // Isolate the server's data directory and replace its Codex process before startup.
  for (const file of readdirSync(project).filter(f => f.endsWith('.mjs'))) {
    copyFileSync(join(project, file), join(cwd, file));
  }
  const assets = ['index.html','appearance.js','fold.js','identity.js','chat.css','chat.js','companion.svg','design.css','style.css','app.js','drafts.js','mark.svg'];
  mkdirSync(join(cwd,'public'));
  for(const name of assets)copyFileSync(join(project,'public',name),join(cwd,'public',name));
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const {port} = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, ['--input-type=module','-e',`
    import {AppServer} from './app-server.mjs';
    const connect = AppServer.connect;
    AppServer.connect = options => connect({...options, command:process.execPath,
      args:[${JSON.stringify(join(import.meta.dirname, 'fixtures', 'app-server.mjs'))}, 'ok']});
    await import('./server.mjs');
  `, '--', '--app-server'], {
    cwd, windowsHide:true, stdio:['ignore','pipe','inherit'],
    env:{...process.env, CODEX_HOME:cwd, PATH:cwd, PAW_CODEX_PROXY:'', PAW_PORT:String(port)}
  });
  const exited = once(child, 'exit');
  const signal = AbortSignal.timeout(24000);
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exited;
    rmSync(cwd, {recursive:true, force:true, maxRetries:3});
  });
  const base = 'http://127.0.0.1:' + port + '/api/';
  const banner = await Promise.race([once(child.stdout, 'data', {signal}), exited]);
  assert.match(String(banner[0]), /Private AI Workspace/);
  const get = async path => (await fetch(base + path, {signal})).json();
  for(const name of assets) {
    const res=await fetch(new URL(name==='index.html'?'/':'/'+name,base),{signal});
    assert.equal(res.status,200,name);
    assert.equal(res.headers.get('cache-control'),'no-store');
    if(name==='mark.svg')assert.match(res.headers.get('content-type'),/^image\/svg\+xml/);
    assert.ok((await res.text()).length>0);
  }
  let state = await get('state');
  while (!state.connection.ok && state.connection.error === '正在连接客户端') {
    await delay(50, null, {signal});
    state = await get('state');
  }
  assert.equal(state.models[0]?.id, 'test-model', state.connection.error);
  const post = async (path, data) => {
    const res = await fetch(base + path, {signal, method:'POST', headers:{'X-Dialog-CSRF':state.csrf}, body:JSON.stringify(data)});
    assert.ok(res.ok);
    return res.json();
  };
  for (const path of ['tasks','updates']) {
    const res = await fetch(base + path, {signal, headers:{Origin:'https://example.org'}});
    assert.equal(res.status, 403);
  }
  assert.equal((await fetch(base + 'shutdown', {method:'POST', signal})).status, 403);
  const stream = await fetch(base + 'updates', {signal});
  assert.equal(stream.headers.get('content-type'), 'text/event-stream');
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  const chat = await post('conversations', {title:'测试标题'});
  const request = await post('requests', {id:crypto.randomUUID(), conversationId:chat.id, model:'test-model',
    effort:'medium', text:'保密的测试内容'});
  let received = '';
  while (!received.includes('data: changed\n\n')) {
    const {done, value} = await reader.read();
    assert.equal(done, false);
    received += value;
  }
  let summary = await get('tasks');
  while (summary.counts.running || summary.counts.queued) {
    await delay(50, null, {signal});
    summary = await get('tasks');
  }
  assert.equal(summary.rows[0].id, request.id);
  assert.equal(summary.rows[0].status, 'completed');
  assert.equal(summary.usage.tokens, 100);
  assert.doesNotMatch(JSON.stringify(summary), /保密|payload|reply|turn_id|uploads/);
  await post('shutdown', {});
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    received += value;
  }
  assert.match(received, /^retry: 3000\ndata: connected\n\n(data: changed\n\n)+$/);
  assert.equal((await exited)[0], 0);
});
