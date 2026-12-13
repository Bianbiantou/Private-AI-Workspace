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
  const quota = {today:1,queue:2};
  for (const box of document.querySelectorAll('dialog')) {
    box.showModal = () => { box.open = true; };
    box.close = () => { box.open = false; box.onclose?.(); };
  }
  const model = {id:'example',name:'测试模型',efforts:['low','high'],defaultEffort:'high'};
  const astra = {id:'gpt-6.3-astra',name:'GPT-6.3-Astra',efforts:['medium','ultra','persistent'],defaultEffort:'medium'};
  const conversations = [{id:'old',title:'旧对话'}];
  const article = {id:'chat/article',name:'海边观鸟.md',size:1063,preview:'markdown'};
  const note = {id:'chat/note',name:'笔记.txt',size:100,preview:'text'};
  const assets = {'./海边观鸟.md':article,'笔记.txt':note};
  const writes = [];
  let connected = true;
  globalThis.fetch = async (url, options={}) => {
    const body = options.body && JSON.parse(options.body);
    if (body) writes.push({url,body});
    if (url === '/api/me') return Response.json({username:'guest',sessionId:'s',csrf:'token',role:'member'});
    if (url === '/api/sessions') return Response.json([]);
    if (url.startsWith('/api/usage?days=')) {
      const days = Number(url.split('=').at(-1));
      const total = {messages:3,conversations:1,tokens:8500,images:1,completed:3,failed:0,stopped:0,pending:0,
        weekDelta:2,sampled:2,measured:3};
      return Response.json({days,start:Date.UTC(2026,10,30,16),limits:{week:{used:15},at:Date.now()},total,
        activity:[{slot:0,...total}],models:[{model:'example',...total}],
        conversations:[{id:'old',title:'旧对话',models:'example',...total}]});
    }
    if (url === '/api/images') return Response.json([{id:'art',conversationId:'old',title:'旧对话',caption:'画面'}]);
    if (url === '/api/files/chat/article?preview=1') {
      assert.equal(options.headers['X-PAW-Session'],'s');
      return Response.json({text:'# 文章标题\n\n读到**正文**。\n\n<script>alert(1)</script>'});
    }
    if (url === '/api/files/chat/note?preview=1') return Response.json({text:'<strong>仅文字</strong>'});
    if (['/api/chats','/api/chats?reconnect=1'].includes(url) && !body) return Response.json({quota,conversations,
      connection:connected ? {ok:true} : {ok:false,error:'无法读取 Codex 登录状态。'},models:connected ? [model,astra] : []});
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
    return Response.json({conversation:{...item,messages:1,weekDelta:1,sampled:1}, messages:[{id:'art',created:Date.now(),
      status:'completed',model:model.id,effort:'high',text:item.title,assets,
      reply:'**答复** [《海边观鸟》](./海边观鸟.md) [笔记](笔记.txt) [其他](missing.md)',
      tokens:8500,weekDelta:1,hasImage:true}]});
  };
  const key = (element,key,options={}) => element.dispatchEvent(new window.KeyboardEvent('keydown',
    {key,bubbles:true,cancelable:true,...options}));
  await import('../public/private.js');
  assert.equal($('#chat').hidden,false);
  assert.ok($('#workspace-links [data-view=security]'));
  assert.equal($('#workspace-links [data-view=files]'),null);
  assert.ok($('#admin-tab').hidden);
  assert.ok($('#server-check').hidden);
  assert.ok($('#phone-guide').hidden);
  const input = $('#chat-input');
  assert.ok($('#chat-send').disabled);
  $('#quick-new').click();
  const toggle = $('#chat-persistent');
  assert.equal(toggle.hidden,true);
  $('#chat-model').value = astra.id;
  $('#chat-model').onchange();
  assert.equal(toggle.hidden,false);
  assert.equal($('#chat-effort').value,'medium');
  $('#chat-effort').value = 'ultra';
  $('#chat-effort').onchange();
  toggle.click();
  $('[data-prompt]').click();
  assert.equal($('#chat-effort').disabled,true);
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
  const title = $('#chat-log .markdown a');
  assert.equal(title.getAttribute('href'),'/api/files/chat/article?download=1');
  assert.equal(title.hasAttribute('download'),false);
  assert.equal(document.querySelectorAll('.reply-attachment').length,2);
  assert.match($('#chat-log').textContent,/有链接无法打开/);
  assert.equal($('.attachment-download').getAttribute('href'),title.getAttribute('href'));
  const read = async link => {
    const click = new window.MouseEvent('click',{cancelable:true});
    await link.onclick(click);
    assert.ok(click.defaultPrevented);
    assert.ok($('#reader').open);
  };
  await read(title);
  assert.equal($('#reader-name').textContent,article.name);
  assert.equal($('#reader-body h1').textContent,'文章标题');
  assert.equal($('#reader-body strong').textContent,'正文');
  assert.equal($('#reader-body script'),null);
  assert.equal($('#reader-download').getAttribute('href'),title.getAttribute('href'));
  let copied;
  Object.defineProperty(window.navigator,'clipboard',{value:{writeText:async text => { copied=text; }}});
  await $('#reader-copy').onclick();
  assert.match(copied,/读到正文/);
  $('#reader-close').click();
  assert.equal($('#reader-body').textContent,'');
  await read(document.querySelectorAll('.attachment-open')[1]);
  assert.equal($('#reader-body').textContent,'<strong>仅文字</strong>');
  assert.equal($('#reader-body strong'),null);
  $('#reader-close').click();
  $('#chat-model').value = model.id;
  $('#chat-model').onchange();
  assert.equal(toggle.hidden,true);
  assert.equal($('#chat-effort').disabled,false);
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
  assert.equal(toggle.getAttribute('aria-checked'),'true');
  assert.equal($('#chat-effort').value,'ultra');
  assert.equal($('#chat-log').childElementCount,0);
  assert.equal(writes.length,0);

  const send = () => $('#chat-form').onsubmit({preventDefault(){}});
  await send();
  assert.equal(input.value,draft);
  assert.match($('#chat-error').textContent,/响应丢失/);
  await send();
  assert.deepEqual(writes.map(row => row.url),['/api/chats','/api/chats/send','/api/chats/send']);
  assert.equal(writes[1].body.id,writes[2].body.id);
  assert.equal(writes[1].body.model,astra.id);
  assert.equal(writes[1].body.effort,'persistent');
  assert.equal(writes[2].body.effort,'persistent');
  assert.ok(!('baseEffort' in writes[2].body));
  assert.equal(input.value,'');
  assert.equal($('#chat-log').dataset.conversation,'new');
  $('#menu').click();
  await $('#chat-list .conversation:last-child').onclick();
  assert.equal(input.value,'另一份草稿');
  assert.equal($('#chat-effort').value,'low');
  assert.equal(toggle.hidden,true);
  assert.equal(window.localStorage.length + window.sessionStorage.length,0);
  $('#menu').click();
  await $('[data-view=security]').onclick();
  assert.equal($('#security').hidden,false);
  assert.ok($('.bar-inner [data-view=chat]'));
  assert.ok($('.bar-inner #logout'));
  await $('[data-view=chat]').onclick();
  assert.equal(input.value,'另一份草稿');
  assert.ok($('#account-tools #logout'));
  assert.equal(input.maxLength,12000);
  input.value = '字'.repeat(12001);
  input.oninput();
  assert.equal($('#chat-send').disabled,true);
  assert.equal($('#length-hint').hidden,false);
  input.value = '';
  input.oninput();
  await $('#thread-usage').onclick();
  assert.match($('#explore-body').textContent,/已用 15%/);
  assert.equal(document.querySelectorAll('.day-bars button').length,7);
  await $('[data-days="30"]').onclick();
  assert.equal(document.querySelectorAll('.day-bars button').length,30);
  $('.metric-keys button:last-child').click();
  $('.day-bars button').click();
  assert.match($('.chart-focus').textContent,/周额度 约 2%/);
  $('.breakdown-tabs button').click();
  assert.match($('.breakdown').textContent,/example/);
  $('.breakdown-tabs button:last-child').click();
  await $('button.usage-line').onclick();
  assert.equal($('#explore').open,false);
  assert.match($('#chat-log').textContent,/8,500 Token · 周额度 约 1%/);
  await $('#open-images').onclick();
  $('.gallery .image-thumb').click();
  assert.equal($('#preview').open,true);
  assert.equal($('#preview a').getAttribute('href'),'/api/images/art?download');
  $('#preview-close').click();
  $('.gallery-head button').click();
  assert.equal($('#image-toggle').getAttribute('aria-pressed'),'true');
  $('#image-ratio').value = '2:3';
  $('#image-ratio').onchange();
  $('.starters button').click();
  assert.match(input.value,/摄影/);
  await $('#chat-list .conversation:last-child').onclick();
  assert.equal($('#image-toggle').getAttribute('aria-pressed'),'false');
  await $('#quick-new').onclick();
  assert.equal($('#image-ratio').value,'2:3');
  await send();
  assert.equal(writes.at(-1).body.imageRatio,'2:3');
  $('#leave-image').click();
  assert.equal($('#image-toggle').getAttribute('aria-pressed'),'false');
  assert.equal(window.localStorage.length + window.sessionStorage.length,0);
});
