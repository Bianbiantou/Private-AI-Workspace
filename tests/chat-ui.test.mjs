import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setImmediate as flushed} from 'node:timers/promises';
import {JSDOM} from 'jsdom';
import {drafts} from '../public/drafts.js';
import {setupModelPicker} from '../public/chat.js';

test('模型目录稍后加载时保留 Persistent 草稿，切到不支持的模型时关闭', t => {
  const {window} = new JSDOM('<select></select><select></select><button hidden></button>');
  globalThis.document = window.document;
  t.after(() => { window.close(); delete globalThis.document; });
  const [model,effort] = document.querySelectorAll('select');
  const toggle = document.querySelector('button');
  const picker = setupModelPicker(model,effort,toggle,()=>{});
  const draft = {model:'gpt-6.3-astra',effort:'persistent',baseEffort:'ultra'};
  const catalog = [
    {id:'older',name:'普通模型',efforts:['medium'],isDefault:true},
    {id:draft.model,name:'GPT-6.3-Astra',efforts:['medium','ultra','persistent']}
  ];
  picker.setModels([]);
  picker.restore(draft);
  assert.deepEqual(picker.draft,draft);
  picker.setModels(catalog);
  assert.deepEqual(picker.selection,{model:draft.model,effort:'persistent'});
  assert.equal(effort.value,'ultra');
  picker.setModels([]);
  picker.setModels(catalog);
  assert.deepEqual(picker.draft,draft);
  model.value = 'older';
  model.onchange();
  assert.equal(toggle.hidden,true);
  assert.deepEqual(picker.selection,{model:'older',effort:'medium'});
  model.value = draft.model;
  model.onchange();
  assert.equal(toggle.getAttribute('aria-checked'),'false');
});

test('草稿存储不可用时只回退到当前页面，删除后不会读回过期内容',t=>{
  const key='test-local-only';
  globalThis.localStorage={
    getItem:()=> 'stale',
    setItem(){throw new Error('blocked');},
    removeItem(){throw new Error('blocked');}
  };
  t.after(()=>{delete globalThis.localStorage;});
  drafts.setItem(key,'draft');
  assert.equal(drafts.getItem(key),'draft');
  drafts.removeItem(key);
  assert.equal(drafts.getItem(key),null);
});

test('个人版的快捷草稿、键盘搜索、切换历史、触屏回车与发送互不干扰',async t=>{
  const {window}=new JSDOM(readFileSync(new URL('../public/index.html',import.meta.url),'utf8'),
    {url:'http://127.0.0.1:4310/'});
  const {document}=window;
  let touch=true;
  const phone={matches:true,addEventListener(){}};
  window.matchMedia=query=>query.includes('max-width')?phone:{matches:query.includes('coarse')&&touch};
  const $=selector=>document.querySelector(selector);
  const previous=globalThis.fetch;
  Object.assign(globalThis,{window,document,localStorage:window.localStorage});
  t.after(()=>{
    window.close();
    globalThis.fetch=previous;
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.localStorage;
  });
  const writes=[], conversations=[{id:'one',title:'旧对话',scope:'projectless',remote_id:'test'}];
  const ack=Promise.withResolvers();
  globalThis.fetch=async(path,options={})=>{
    if(options.method==='POST')writes.push({path,body:JSON.parse(options.body)});
    if(path==='/api/state')return Response.json({direct:true,connection:{ok:true},csrf:'fixture',
      conversations,emails:[],models:[{id:'test',name:'测试模型',efforts:['high'],defaultEffort:'high'},
        {id:'gpt-6.3-astra',name:'GPT-6.3-Astra',efforts:['medium','ultra','persistent'],defaultEffort:'medium'}],
      notification:{email:'',enabled:false,version:0},pending:0});
    if(path==='/api/conversations'){
      const item={id:'two',...writes.at(-1).body};
      conversations.push(item);
      return Response.json(item);
    }
    if(path==='/api/requests')return ack.promise;
    if(path.startsWith('/api/history'))return Response.json([{id:'sample',created:new Date().toISOString(),
      payload:{text:'消息',model:'test',effort:'high',files:[]},status:'completed',reply:'**回复**'}]);
    assert.fail(path);
  };
  await import('../public/app.js');
  const key=(el,key,options={})=>el.dispatchEvent(new window.KeyboardEvent('keydown',
    {key,bubbles:true,cancelable:true,...options}));
  const message=$('#message');
  assert.equal(message.readOnly,false);
  assert.equal($('#send').disabled,true);
  const model=$('#model'),effort=$('#effort'),toggle=$('#persistent');
  assert.equal(toggle.hidden,true);
  model.value='gpt-6.3-astra';
  model.onchange();
  assert.equal(toggle.hidden,false);
  assert.equal(toggle.getAttribute('aria-checked'),'false');
  assert.deepEqual([...effort.options].map(o=>o.textContent),['中','Ultra']);
  effort.value='ultra';
  effort.onchange();
  toggle.click();
  assert.equal(effort.disabled,true);
  $('[data-prompt]').click();
  const draft=message.value;
  assert.match(draft,/摘要/);
  assert.equal($('#send').disabled,false);
  assert.equal(writes.length,0);
  assert.equal(key(message,'Enter'),true);
  touch=false;
  assert.equal(key(message,'Enter',{isComposing:true}),true);
  assert.equal(key(message,'Enter',{shiftKey:true}),true);
  assert.deepEqual(writes,[]);
  key(message,'k',{ctrlKey:true});
  assert.ok(document.body.classList.contains('sidebar-open'));
  assert.equal(document.activeElement,$('#search'));
  $('#search').value='旧对话';
  key($('#search'),'Enter');
  await flushed();
  assert.equal(document.body.classList.contains('sidebar-open'),false);
  assert.equal($('#chat-title').textContent,'旧对话');
  assert.equal(toggle.getAttribute('aria-checked'),'false');
  assert.equal($('#messages strong').textContent,'回复');
  await $('.copy-reply').onclick();
  assert.match($('#toast').textContent,/选择文字复制/);
  assert.equal(message.value,'');
  $('#quick-new').click();
  assert.equal(message.value,draft);
  assert.equal(toggle.getAttribute('aria-checked'),'true');
  assert.equal(effort.disabled,true);
  toggle.click();
  assert.equal(effort.disabled,false);
  assert.equal(effort.value,'ultra');
  assert.deepEqual(writes,[]);
  const sending=$('#composer').onsubmit({preventDefault(){}});
  await flushed();
  assert.equal(message.readOnly,true);
  assert.equal($('#send').disabled,true);
  assert.deepEqual(writes.map(w=>w.path),['/api/conversations','/api/requests']);
  assert.equal(writes.at(-1).body.text,draft);
  assert.equal(writes.at(-1).body.model,'gpt-6.3-astra');
  assert.equal(writes.at(-1).body.effort,'ultra');
  ack.resolve(Response.json({ok:true}));
  await sending;
  assert.equal(message.readOnly,false);
  assert.equal(message.value,'');
  assert.equal($('#send').disabled,true);
  assert.equal($('#messages').dataset.conversation,'two');
});
