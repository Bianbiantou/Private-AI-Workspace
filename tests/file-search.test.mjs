import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

test('文件搜索保留焦点，忽略过时响应，支持输入法和清除筛选条件',async t=>{
  const page=readFileSync(new URL('../public/private.html',import.meta.url),'utf8');
  const {window}=new JSDOM(page,{url:'http://localhost:4311/'});
  const {document}=window;
  const $=id=>document.getElementById(id);
  const session={sessionId:'browser',csrf:'token',username:'tester',role:'member',
    runner:{ready:true,message:'就绪'}};
  const quota={today:2,daily:20,pending:0,queue:2,storage:3,storageLimit:1000};
  const item={id:'sample',kind:'summary',name:'出差报销.csv',bytes:3,created:1,status:'completed'};
  const queries=[];
  const blocked=Promise.withResolvers(), seen=Promise.withResolvers();
  function results(rows) {return Response.json({quota,rows,more:false});}
  const previous=globalThis.fetch;
  Object.assign(globalThis,{document,window});
  t.after(()=>{
    window.dispatchEvent(new window.Event('pagehide'));
    window.close();
    globalThis.fetch=previous;
    delete globalThis.document;
    delete globalThis.window;
  });
  globalThis.fetch=async(path,options={})=>{
    if(path==='/api/me')return Response.json(session);
    if(path==='/api/jobs')return results([item]);
    assert.equal(path,'/api/jobs/search');
    assert.equal(options.method,'POST');
    assert.equal(options.headers['X-PAW-Session'],session.sessionId);
    assert.equal(options.headers['X-PAW-CSRF'],session.csrf);
    const query=JSON.parse(options.body);
    queries.push(query);
    if(query.query==='较早的请求'){
      seen.resolve();
      return blocked.promise;
    }
    return results(query.filter==='completed'?[item]:[]);
  };
  await import('../public/private.js?files');
  const search=$('job-search'), filter=$('job-filter'), list=$('job-list');
  const hotkey=(key,options)=>search.dispatchEvent(new window.KeyboardEvent('keydown',
    {key,bubbles:true,cancelable:true,...options}));
  assert.ok($('admin-tab').hidden);
  assert.equal(list.children.length,1);
  assert.equal(hotkey('k',{ctrlKey:true}),false);
  assert.equal(document.activeElement,search);
  assert.equal(hotkey('Enter',{isComposing:true}),true);
  assert.equal(hotkey('Escape',{keyCode:229}),true);
  assert.deepEqual(queries,[]);
  search.value='较早的请求';
  const slow=filter.onchange();
  await seen.promise;
  search.value='  报销  ';
  filter.value='completed';
  await filter.onchange();
  blocked.resolve(results([]));
  await slow;
  assert.deepEqual(queries.at(-1),{query:'报销',filter:'completed',before:''});
  assert.equal(list.children.length,1);
  const row=list.firstElementChild;
  assert.match(row.textContent,/出差报销/);
  row.focus();
  await $('refresh').onclick();
  assert.equal(row,list.firstElementChild);
  assert.equal(row,document.activeElement);
  filter.value='active';
  await filter.onchange();
  assert.equal($('empty').hidden,false);
  assert.equal($('empty-title').textContent,'没有匹配的任务');
  await $('clear-search').onclick();
  assert.equal(filter.value,'all');
  assert.equal(search.value,'');
  assert.equal(document.activeElement,search);
  assert.equal($('empty').hidden,true);
  assert.equal(list.children.length,1);
  assert.equal(window.localStorage.length+window.sessionStorage.length,0);
  assert.equal(window.location.search,'');
});
