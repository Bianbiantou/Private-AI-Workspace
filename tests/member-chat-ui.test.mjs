import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

test('成员聊天抽屉、分对话草稿、发送重试与工作台切换', async t => {
  const {window} = new JSDOM(readFileSync(new URL('../public/private.html',import.meta.url),'utf8'),
    {url:'http://127.0.0.1:4311/'});
  const {document} = window;
  const $ = selector => document.querySelector(selector);
  const previous = globalThis.fetch;
  window.matchMedia = query => ({matches:query.includes('max-width') || query.includes('coarse')});
  Object.assign(globalThis,{window,document});
  t.after(() => {
    window.dispatchEvent(new window.Event('pagehide'));
    window.close();
    globalThis.fetch = previous;
    delete globalThis.window;
    delete globalThis.document;
  });
  const quota = {daily:40,today:1,queue:2};
  const model = {id:'example',name:'测试模型',efforts:['low','high'],defaultEffort:'high'};
  const conversations = [{id:'old',title:'旧对话'}];
  const writes = [];
  let connected = true;
  globalThis.fetch = async (url, options={}) => {
    const body = options.body && JSON.parse(options.body);
    if (body) writes.push({url,body});
    if (url === '/api/me') return Response.json({username:'guest',sessionId:'s',csrf:'token',role:'member'});
    if (url === '/api/sessions') return Response.json([]);
    if (['/api/chats','/api/chats?reconnect=1'].includes(url) && !body) return Response.json({quota,conversations,
      connection:connected ? {ok:true} : {ok:false,error:'无法读取 Codex 登录状态。'},models:connected ? [model] : []});
    if (url === '/api/chats') {
      conversations.unshift({id:'new',title:'新的提问'});
      return Response.json(conversations[0]);
    }
    if (url === '/api/chats/send') {
      if (writes.length === 2) throw new TypeError('响应丢失');
      return Response.json({ok:true});
    }
    const item = conversations.find(row => url === '/api/chats/'+row.id);
    assert.ok(item,url);
    return Response.json({conversation:item, messages:[{created:Date.now(),status:'completed',model:model.id,effort:'high',
      text:item.title,reply:'**答复**'}]});
  };
  const key = (element,key,options={}) => element.dispatchEvent(new window.KeyboardEvent('keydown',
    {key,bubbles:true,cancelable:true,...options}));
  await import('../public/private.js');
  assert.equal($('#chat').hidden,false);
  assert.ok($('#workspace-links [data-view=security]'));
  assert.equal($('#workspace-links [data-view=files]'),null);
  assert.ok($('#admin-tab').hidden);
  const input = $('#chat-input');
  assert.ok($('#chat-send').disabled);
  $('#quick-new').click();
  $('[data-prompt]').click();
  const draft = input.value;
  assert.match(draft,/摘要/);
  assert.equal(key(input,'Enter'),true);
  assert.equal(key(input,'Enter',{ctrlKey:true,isComposing:true}),true);
  assert.equal(key(input,'k',{metaKey:true}),false);
  assert.equal(document.activeElement,$('#chat-search'));
  assert.ok($('.chat-shell').inert);
  $('#chat-search').value = '没有';
  $('#chat-search').oninput();
  assert.equal($('.conversation'),null);
  key($('#chat-search'),'Escape');
  await $('.conversation').onclick();
  assert.equal($('.chat-shell').inert,false);
  assert.equal(input.value,'');
  assert.equal($('#chat-log strong').textContent,'答复');
  $('#chat-effort').value = 'low';
  $('#chat-effort').onchange();
  input.value = '另一份草稿';
  input.oninput();
  connected = false;
  await $('[data-view=chat]').onclick();
  assert.equal($('#chat-warning').hidden,false);
  assert.match($('#chat-problem').textContent,/登录状态/);
  assert.equal($('#chat-send').disabled,true);
  connected = true;
  const checking = $('#chat-reconnect').onclick();
  assert.equal($('#chat-reconnect').disabled,true);
  await checking;
  assert.equal($('#chat-warning').hidden,true);
  assert.equal($('#chat-send').disabled,false);
  assert.equal(input.value,'另一份草稿');
  assert.equal($('#chat-effort').value,'low');
  assert.equal(writes.length,0);
  await $('#quick-new').onclick();
  assert.equal(input.value,draft);
  assert.equal($('#chat-log').childElementCount,0);
  assert.equal(writes.length,0);

  const send = () => $('#chat-form').onsubmit({preventDefault(){}});
  await send();
  assert.equal(input.value,draft);
  assert.match($('#chat-error').textContent,/响应丢失/);
  await send();
  assert.deepEqual(writes.map(row => row.url),['/api/chats','/api/chats/send','/api/chats/send']);
  assert.equal(writes[1].body.id,writes[2].body.id);
  assert.equal(writes[1].body.effort,'high');
  assert.equal(input.value,'');
  assert.equal($('#chat-log').dataset.conversation,'new');
  $('#menu').click();
  await $('#chat-list .conversation:last-child').onclick();
  assert.equal(input.value,'另一份草稿');
  assert.equal($('#chat-effort').value,'low');
  assert.equal(window.localStorage.length + window.sessionStorage.length,0);
  $('#menu').click();
  await $('[data-view=security]').onclick();
  assert.equal($('#security').hidden,false);
  assert.ok($('.bar-inner [data-view=chat]'));
  assert.ok($('.bar-inner #logout'));
  await $('[data-view=chat]').onclick();
  assert.equal(input.value,'另一份草稿');
  assert.ok($('#account-tools #logout'));
});
