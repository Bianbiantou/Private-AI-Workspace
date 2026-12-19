import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

function page(t) {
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
  for (const box of document.querySelectorAll('dialog')) {
    box.showModal = () => { box.open = true; };
    box.close = () => { box.open = false; box.onclose?.(); };
  }
  return {window,document,$};
}

test('成员聊天抽屉、分对话草稿、发送重试与工作台切换', async t => {
  const {window,document,$} = page(t);
  const quota = {today:1,queue:2};
  const model = {id:'example',name:'测试模型',efforts:['low','high'],defaultEffort:'high'};
  const astra = {id:'gpt-6.3-astra',name:'GPT-6.3-Astra',efforts:['medium','ultra','persistent'],defaultEffort:'medium'};
  const conversations = [{id:'old',title:'旧对话',status:'running'}];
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
  assert.equal($('#chat-list small[data-status=running]').textContent,'处理中');
  conversations[0].status = 'queued';
  await $('#chat-reconnect').onclick();
  assert.equal($('#chat-list small[data-status=queued]').textContent,'排队中');
  conversations[0].status = null;
  await $('#chat-reconnect').onclick();
  assert.equal($('#chat-list small[data-status]'),null);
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

async function attachmentPage(t,{loseSend = false, loseChunk = -1} = {}) {
  const {window,document,$} = page(t);
  const urls = new Set(), uploads = [], sends = [];
  const conversations = [{id:'old',title:'旧对话'}];
  const models = [{id:'example',name:'测试模型',efforts:['high'],defaultEffort:'high'}];
  let serial = 0, messages = [];
  window.URL.createObjectURL = () => {
    const url = 'blob:http://127.0.0.1:4311/' + ++serial;
    urls.add(url);
    return url;
  };
  window.URL.revokeObjectURL = url => urls.delete(url);
  globalThis.fetch = async (url, options={}) => {
    if (url === '/api/me') return Response.json({username:'guest',sessionId:'s',csrf:'token',role:'member'});
    if (url === '/api/chats' && !options.body) return Response.json({conversations,models,connection:{ok:true}});
    if (url === '/api/chats') {
      conversations.unshift({id:'new',title:'附件对话'});
      return Response.json(conversations[0]);
    }
    if (url === '/api/chats/uploads') {
      const headers = new Headers(options.headers);
      const id = headers.get('X-Upload-Id');
      const offset = Number(headers.get('X-Upload-Offset'));
      const name = decodeURIComponent(headers.get('X-File-Name'));
      const size = Number(headers.get('X-Upload-Size'));
      const progress = $('#chat-upload-progress').value;
      uploads.push({id,offset,name,size,headers,progress,body:options.body,method:options.method});
      if (uploads.length - 1 === loseChunk) throw new TypeError('分块响应丢失');
      return Response.json({id,offset:offset + options.body.size});
    }
    if (url === '/api/chats/send') {
      sends.push(options);
      if (loseSend && sends.length === 1) throw new TypeError('响应丢失');
      const input = JSON.parse(options.body);
      const attachments = input.attachmentIds.map(id => {
        const {name,size} = uploads.find(file => file.id === id);
        return {id,name,size,mime:name.endsWith('.png') ? 'image/png' : 'application/octet-stream'};
      });
      messages = [{...input,attachments,created:Date.now(),status:'queued'}];
      return Response.json(messages[0]);
    }
    const conversation = conversations.find(c => url === '/api/chats/'+c.id);
    assert.ok(conversation,url);
    return Response.json({conversation,messages:conversation.id === 'new' ? messages : []});
  };
  // Each test needs a fresh set of handlers bound to its own document.
  await import('../public/private.js?' + encodeURIComponent(t.name));
  const pick = (kind,...files) => {
    const input = $('#chat-' + kind);
    const open = t.mock.method(input,'click',() => {});
    $('#chat-add-file').click();
    assert.equal($('#chat-attach-menu').hidden,false);
    $('#chat-pick-' + kind).click();
    assert.equal(open.mock.callCount(),1);
    open.mock.restore();
    Object.defineProperty(input,'files',{value:files,configurable:true});
    input.dispatchEvent(new window.Event('change',{bubbles:true}));
  };
  const transfer = (type,...files) => {
    const event = new window.Event(type,{bubbles:true,cancelable:true});
    const paste = type === 'paste';
    const data = {files,types:files.length ? ['Files'] : ['text/plain']};
    Object.defineProperty(event,paste ? 'clipboardData' : 'dataTransfer',{value:data});
    $(paste ? '#chat-input' : '#chat').dispatchEvent(event);
    return event.defaultPrevented;
  };
  const count = () => document.querySelectorAll('#chat-attachments .input-file').length;
  const send = () => $('#chat-form').onsubmit({preventDefault(){}});
  return {window,$,urls,uploads,sends,transfer,pick,count,send};
}

test('成员可从文件和相册多选，移除附件后释放预览，校验空文件、数量和总大小', async t => {
  const {window,$,urls,uploads,sends,pick,transfer,count} = await attachmentPage(t);
  assert.ok($('#chat-files').multiple && $('#chat-images').multiple);
  assert.match($('#chat-images').accept,/image\//);
  assert.equal(transfer('paste'),false);
  pick('images',new window.File(['photo'],'照片.jpg',{type:'image/jpeg'}));
  assert.equal(count(),1);
  assert.ok(urls.has($('#chat-attachments img').src));
  assert.equal($('#image-toggle').getAttribute('aria-pressed'),'false');
  $('#chat-attachments .input-remove').click();
  assert.equal(urls.size,0);
  assert.equal($('#chat-send').disabled,true);
  pick('files',new window.File([],'空文件.txt'));
  assert.equal(count(),0);
  assert.ok($('#chat-error').textContent);
  pick('files',new window.File(['x'],'长'.repeat(81)+'.txt'));
  assert.equal(count(),0);
  const large = new window.File(['mock'],'大文件.pdf');
  Object.defineProperty(large,'size',{value:600 * 1024 * 1024});
  pick('files',large);
  assert.equal(count(),1);
  transfer('drop',new window.File(['x'],'多一字节.txt'));
  assert.equal(count(),1);
  assert.match($('#chat-error').textContent,/600/);
  $('#chat-attachments .input-remove').click();
  pick('files',...Array.from({length:12},(_,i) => new window.File(['x'],i+'.txt')));
  transfer('paste',new window.File(['x'],'第十三个.txt'));
  assert.equal(count(),12);
  assert.match($('#chat-error').textContent,/12/);
  assert.equal(uploads.length,0);
  assert.equal(sends.length,0);
});

test('文件、拖放和粘贴截图可作为无文字草稿切换对话，重试保留编号及文件，历史可下载和预览', async t => {
  const {window,$,urls,uploads,sends,send,pick,transfer,count} = await attachmentPage(t,{loseSend:true});
  const doc = new window.File(['pdf'],'资料.pdf',{type:'application/octet-stream'});
  const data = new window.File(['a,b'],'统计.csv',{type:'application/octet-stream'});
  const image = new window.File(['screen'],'截图.png',{type:'image/png'});
  pick('files',doc);
  assert.equal(transfer('dragover',data),true);
  assert.equal($('#chat-drop').hidden,false);
  assert.equal(transfer('drop',data),true);
  assert.equal($('#chat-drop').hidden,true);
  assert.equal(transfer('paste',image),true);
  assert.equal(count(),3);
  assert.equal($('#chat-send').disabled,false);
  await $('#chat-list .conversation').onclick();
  assert.equal(count(),0);
  assert.equal($('#chat-send').disabled,true);
  await $('#quick-new').onclick();
  assert.equal(count(),3);
  assert.equal($('#chat-input').value,'');
  assert.equal(uploads.length,0);
  const pending = send();
  assert.ok($('#chat-add-file').disabled && $('#chat-send').disabled);
  await pending;
  assert.match($('#chat-error').textContent,/响应丢失/);
  assert.equal(count(),3);
  await send();
  assert.deepEqual(uploads.map(f => f.name),[doc.name,data.name,image.name]);
  assert.deepEqual(await Promise.all(uploads.map(f => f.body.text())),['pdf','a,b','screen']);
  assert.equal(new Set(uploads.map(f => f.id)).size,3);
  for (const {method,headers,offset,body,size} of uploads) {
    assert.equal(method,'POST');
    assert.equal(headers.get('X-Conversation-Id'),'new');
    assert.equal(headers.get('X-PAW-Session'),'s');
    assert.equal(headers.get('X-PAW-CSRF'),'token');
    assert.equal(headers.get('Content-Type'),'application/octet-stream');
    assert.equal(offset,0);
    assert.equal(size,body.size);
  }
  assert.equal(sends.length,2);
  const meta = JSON.parse(sends[0].body);
  assert.ok(meta.id);
  assert.deepEqual(JSON.parse(sends[1].body),meta);
  assert.deepEqual(meta.attachmentIds,uploads.map(f => f.id));
  assert.equal(meta.conversationId,'new');
  assert.equal(meta.text,'');
  assert.equal(meta.model,'example');
  assert.equal(count(),0);
  assert.equal(urls.size,0);
  assert.ok($('#chat-send').disabled);
  assert.ok($('.message.user a[download][href="/api/files/input/'+uploads[0].id+'"]'));
  assert.equal($('.message.user img').getAttribute('src'),'/api/files/input/'+uploads[2].id+'?preview=1');
  $('.message.user .input-preview').click();
  assert.ok($('#preview').open);
  assert.equal($('#preview a').getAttribute('href'),'/api/files/input/'+uploads[2].id);
  $('#preview-close').click();
  assert.equal(window.localStorage.length + window.sessionStorage.length,0);
});

test('大文件分块传输中断后保留草稿，只重传未确认的块，上传完成后提交消息', async t => {
  const {window,$,uploads,sends,send,pick,count} = await attachmentPage(t,{loseChunk:1});
  const chunk = 4 * 1024 * 1024;
  pick('files',new window.File([new Uint8Array(chunk),'end'],'样本.bin'));
  const input = $('#chat-input');
  input.value = '读取附件';
  input.oninput();
  await send();
  assert.equal(sends.length,0);
  assert.equal(count(),1);
  assert.equal(input.value,'读取附件');
  assert.equal($('#chat-send').disabled,false);
  assert.deepEqual(uploads.map(f => f.offset),[0,chunk]);
  await send();
  assert.deepEqual(uploads.map(f => f.offset),[0,chunk,chunk]);
  assert.deepEqual(uploads.map(f => f.body.size),[chunk,3,3]);
  assert.deepEqual(uploads.map(f => f.progress),[0,99,99]);
  assert.equal(await uploads[2].body.text(),'end');
  assert.ok(uploads.every(f => f.id === uploads[0].id && f.size === chunk+3));
  assert.equal(sends.length,1);
  assert.deepEqual(JSON.parse(sends[0].body).attachmentIds,[uploads[0].id]);
  assert.equal(JSON.parse(sends[0].body).text,'读取附件');
  assert.equal(input.value,'');
  assert.equal(count(),0);
});

test('取消上传会终止在途请求，保留附件且不发送消息', async t => {
  const {window,$,sends,send,pick,count} = await attachmentPage(t);
  await $('#chat-list .conversation').onclick();
  pick('files',new window.File(['test'],'附件.txt'));
  const fetch = globalThis.fetch;
  let signal;
  globalThis.fetch = (url,options) => {
    if (url !== '/api/chats/uploads') return fetch(url,options);
    signal = options.signal;
    return new Promise((resolve,reject) => signal.addEventListener('abort',() => reject(signal.reason),{once:true}));
  };
  const pending = send();
  assert.equal($('#chat-upload-status').hidden,false);
  assert.equal(signal.aborted,false);
  $('#chat-upload-cancel').click();
  assert.equal(signal.aborted,true);
  await pending;
  assert.equal($('#chat-upload-status').hidden,true);
  assert.equal($('#chat-send').disabled,false);
  assert.equal(sends.length,0);
  assert.equal(count(),1);
});
