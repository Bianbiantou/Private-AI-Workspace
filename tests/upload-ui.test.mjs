import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

test('移动端示例、上传进度、停止与断线恢复均保留提交编号，不自动重发',async t => {
  const doc = readFileSync(new URL('../public/private.html',import.meta.url),'utf8');
  const {window} = new JSDOM(doc,{url:'http://127.0.0.1:4311/'});
  const original = {fetch:globalThis.fetch,XMLHttpRequest:globalThis.XMLHttpRequest};
  const requests = [];
  const $ = id => window.document.getElementById(id);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  let online = true, scrolled = false;
  window.matchMedia = () => ({matches:true});
  window.document.querySelector('.history').scrollIntoView = () => { scrolled = true; };
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.fetch = async (url,options) => {
    if (!online) throw new TypeError('Offline');
    assert.equal(options.method,undefined);
    if (url === '/api/me') return Response.json({role:'member',username:'phone',sessionId:'phone-session',csrf:'test-csrf',
      runner:{ready:true,message:'已就绪'}});
    assert.equal(url,'/api/jobs');
    return Response.json({rows:[],more:false,quota:{today:0,daily:20,pending:0,queue:2,storage:0,storageLimit:1024}});
  };
  globalThis.XMLHttpRequest = class {
    upload = {};
    headers = {};
    open(method,path) { this.method=method; this.path=path; }
    setRequestHeader(key,value) { this.headers[key.toLowerCase()]=value; }
    send(bytes) { this.file=bytes; requests.push(this); }
    abort() { this.onabort(); }
  };
  t.after(() => {
    window.dispatchEvent(new window.Event('pagehide'));
    window.close();
    Object.assign(globalThis,original);
    delete globalThis.window;
    delete globalThis.document;
  });
  await import('../public/private.js');
  assert.ok($('admin-tab').hidden);
  assert.ok($('run').disabled);
  $('sample').click();
  assert.equal($('filename').textContent,'PAW-sample.csv');
  assert.equal($('run').disabled,false);
  const submit = () => $('job-form').onsubmit({preventDefault(){}});
  const first = submit();
  const xhr = requests[0];
  assert.equal(xhr.method,'POST');
  assert.equal(xhr.path,'/api/jobs');
  assert.equal(xhr.headers['x-paw-csrf'],'test-csrf');
  assert.equal(xhr.headers['x-paw-session'],'phone-session');
  assert.equal(xhr.headers['content-type'],'application/octet-stream');
  assert.equal(xhr.headers['x-paw-tool'],'summary');
  assert.match(xhr.headers['x-task-id'],/^[0-9a-f-]{36}$/);
  const example = readFileSync(new URL('../examples/PAW-sample.csv',import.meta.url),'utf8');
  const normalized = value => value.trim().replaceAll('\r','');
  assert.equal(normalized(await xhr.file.text()),normalized(example));
  assert.equal($('transfer').hidden,false);
  xhr.upload.onprogress({lengthComputable:true,total:100,loaded:50});
  assert.equal($('transfer-value').value,50);
  await submit();
  assert.equal(requests.length,1);
  $('abort-upload').click();
  await first;
  await tick();
  assert.match($('job-error').textContent,/已停止/);
  assert.equal($('transfer').hidden,true);
  const retry = submit();
  assert.equal(requests[1].headers['x-task-id'],xhr.headers['x-task-id']);
  requests[1].upload.onload();
  assert.ok($('abort-upload').hidden);
  assert.equal($('transfer-value').value,100);
  online = false;
  requests[1].onerror();
  await retry;
  await tick();
  assert.equal($('connection-warning').hidden,false);
  assert.ok($('run').disabled);
  assert.match($('job-error').textContent,/未收到服务器确认/);
  online = true;
  await $('reconnect').onclick();
  assert.equal($('connection-warning').hidden,true);
  assert.equal(requests.length,2);
  const final = submit();
  assert.equal(requests[2].headers['x-task-id'],xhr.headers['x-task-id']);
  requests[2].status = 201;
  requests[2].response = {id:'one',status:'queued'};
  requests[2].onload();
  await final;
  assert.equal(scrolled,true);
  assert.ok($('choice').hidden);
  assert.ok($('run').disabled);
  assert.equal($('job-error').textContent,'');
  assert.equal(window.sessionStorage.length+window.localStorage.length,0);
});
