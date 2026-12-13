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

test('管理员登录后直达对话，成员管理只修改对话额度', async t => {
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
  const chat = {today:2,pending:1,daily:40};
  const owner = {id:'owner',role:'owner',username:'admin',sessions:1,chat};
  const calls = [];
  const writes = [];
  globalThis.fetch = async (url,options) => {
    calls.push(url);
    if (url === '/api/me') return Response.json({...owner,sessionId:'s',csrf:'token'});
    if (url === '/api/chats') return Response.json({quota:chat,models:[],conversations:[],connection:{ok:false}});
    if (url === '/api/admin/dashboard') return Response.json({users:[owner],invitations:[],chats:[]});
    if (url === '/api/admin/limits') {
      writes.push(JSON.parse(options.body));
      chat.daily = writes.at(-1).chat;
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
  assert.match($('#members').textContent,/今日对话 2 \/ 40/);
  await $('#members button').onclick();
  const form = $('#modal-body form');
  assert.equal(form.querySelectorAll('input').length,1);
  form.querySelector('input').value = '62';
  form.requestSubmit();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes,[{userId:owner.id,chat:62}]);
  assert.match($('#members').textContent,/今日对话 2 \/ 62/);
  await $('[data-view=chat]').onclick();
  assert.equal($('#chat-quota').textContent,'2 / 62');
});
