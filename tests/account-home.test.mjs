import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const source = file => readFileSync(new URL('../public/' + file,import.meta.url),'utf8');

test('账号版登录页、安装清单、断网提示和工作台均不再提供离线任务入口', () => {
  for (const file of ['access.html','manifest.webmanifest','paw-worker.js','private.html']) {
    assert.doesNotMatch(source(file),/文件工作台|文件任务|离线处理|任务调度|离线容器|示例表格/,file);
  }
});

test('管理员登录后直达对话，成员管理保留统计并移除额度表单', async t => {
  const {window} = new JSDOM(source('private.html'),{url:'http://127.0.0.1:4311/'});
  const {document} = window;
  const $ = selector => document.querySelector(selector);
  const previous = globalThis.fetch;
  Object.assign(globalThis,{window,document});
  t.after(() => {
    window.dispatchEvent(new window.Event('pagehide'));
    window.close();
    globalThis.fetch = previous;
    delete globalThis.window;
    delete globalThis.document;
  });
  const chat = {today:2,pending:1,tokens:900};
  const owner = {id:'owner',role:'owner',username:'admin',sessions:1,chat};
  const member = {id:'member',role:'member',username:'alice',sessions:1,chat,networkAccess:false};
  const calls = [];
  globalThis.fetch = async (url,init) => {
    calls.push(url);
    if (url === '/api/me') return Response.json({...owner,sessionId:'s',csrf:'token'});
    if (url === '/api/chats') return Response.json({quota:chat,models:[],conversations:[],connection:{ok:false}});
    if (url === '/api/admin/dashboard') return Response.json({users:[owner,member],invitations:[],chats:[]});
    if (url === '/api/admin/network') {
      assert.equal(init.headers['X-PAW-CSRF'],'token');
      assert.equal(init.headers['X-PAW-Session'],'s');
      assert.deepEqual(JSON.parse(init.body),{userId:member.id,enabled:!member.networkAccess});
      member.networkAccess = !member.networkAccess;
      return Response.json({ok:true});
    }
    assert.fail(url);
  };
  $('#modal').showModal = function () { this.open = true; };
  $('#modal').close = function () { this.open = false; this.onclose(); };
  await import('../public/private.js');
  assert.deepEqual(calls,['/api/me','/api/chats']);
  assert.equal($('#chat').hidden,false);
  assert.equal($('#files,#job-form,#all-jobs,#probe,[data-view=files]'),null);
  assert.equal($('#workspace-links #admin-tab').hidden,false);
  await $('#admin-tab').onclick();
  assert.equal($('#page-error').textContent,'');
  assert.equal($('#admin').hidden,false);
  assert.match($('#members').textContent,/今日消息 2 · 待回复 1/);
  await $('#members button').onclick();
  assert.equal($('#modal-body form'),null);
  assert.match($('#modal-body').textContent,/900 Token/);
  $('#close').click();
  for (const enabled of [false,true]) {
    await $('#members .row:last-child button').onclick();
    const toggle = $('#modal-body [role=switch]');
    assert.equal(toggle.getAttribute('aria-checked'),String(enabled));
    await toggle.onclick();
    assert.match($('#modal-body').textContent,/alice/);
    assert.equal(member.networkAccess,enabled);
    await $('#modal-body .actions button:last-child').onclick();
    assert.equal(member.networkAccess,!enabled);
    assert.match($('#members .row:last-child').textContent,enabled ? /联网已关闭/ : /联网已开启/);
  }
  await $('[data-view=chat]').onclick();
  assert.equal($('#chat-quota'),null);
  assert.ok($('#open-usage'));
});
