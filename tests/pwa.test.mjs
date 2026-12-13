import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {runInNewContext} from 'node:vm';
import {createPrivateServer} from '../private-server.mjs';

test('账号版两个入口引用同一份安装清单，图标格式、尺寸和返回类型正确', async t => {
  const data = mkdtempSync(join(tmpdir(),'paw-pwa-'));
  const service = createPrivateServer({data,runner:{status:{ready:false}}});
  service.app.listen(0,'127.0.0.1');
  await once(service.app,'listening');
  t.after(async () => { await service.close(); rmSync(data,{recursive:true,force:true}); });
  const base = 'http://127.0.0.1:' + service.app.address().port;
  for (const name of ['private','access']) {
    const page = readFileSync(new URL('../public/'+name+'.html',import.meta.url),'utf8');
    assert.match(page,/rel="manifest" href="\/manifest.webmanifest"/);
    assert.match(page,/apple-touch-icon/);
    assert.match(page,/src="\/pwa.js"/);
  }
  const response = await fetch(base+'/manifest.webmanifest');
  assert.match(response.headers.get('content-type'),/^application\/manifest\+json/);
  const manifest = await response.json();
  assert.equal(manifest.display,'standalone');
  assert.equal(manifest.start_url,'/');
  assert.equal(manifest.scope,'/');
  assert.deepEqual(manifest.icons.map(item=>item.sizes),['192x192','512x512','512x512']);
  assert.ok(manifest.icons.some(item=>item.purpose==='maskable'));
  for (const {src,sizes} of [...manifest.icons,{src:'/touch-icon.png',sizes:'180x180'}]) {
    const file = await fetch(base+src);
    assert.equal(file.headers.get('content-type'),'image/png');
    const bytes = Buffer.from(await file.arrayBuffer());
    assert.equal(bytes.toString('ascii',1,4),'PNG');
    assert.equal([bytes.readUInt32BE(16),bytes.readUInt32BE(20)].join('x'),sizes);
  }
  for (const name of ['appearance.js','fold.js','identity.js','chat.css','chat.js','reader.js','studio.css','companion.svg','design.css','mark.svg']) {
    const asset=await fetch(base+'/'+name);
    assert.equal(asset.status,200);
    assert.equal(asset.headers.get('cache-control'),'no-store');
    const mime=name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'image/svg+xml';
    assert.equal(asset.headers.get('content-type').split(';')[0],mime);
    assert.equal(await asset.text(),readFileSync(new URL('../public/'+name,import.meta.url),'utf8'));
  }
  const script = await fetch(base+'/paw-worker.js');
  assert.equal(script.status,200);
  assert.match(script.headers.get('content-type'),/javascript/);
  assert.match(script.headers.get('content-security-policy'),/worker-src 'self'/);
});

test('离线提示只处理首页导航，不保存会话、文件、API 或任务，也不重试上传', async () => {
  const origin = 'https://workspace.example.ts.net';
  let listener, online=true, calls=0;
  const reply = new Response('server',{status:401});
  const source = readFileSync(new URL('../public/paw-worker.js',import.meta.url),'utf8');
  assert.doesNotMatch(source,/\bcaches\b|indexedDB|localStorage|sessionStorage/);
  runInNewContext(source,{Response,self:{location:{origin},addEventListener:(event,fn) => {
    assert.equal(event,'fetch');
    listener = fn;
  }},fetch:async (_,options) => {
    assert.equal(options.cache,'no-store');
    calls++;
    if (!online) throw new Error('no network');
    return reply;
  }});
  function handle(url,method='GET',mode='navigate') {
    let response;
    listener({request:{url,method,mode},respondWith:p => { response = p; }});
    return response;
  }
  for (const path of ['/api/me','/api/files/abc','/api/jobs','/api/events','/access.js','/?ticket=x']) {
    assert.equal(handle(origin+path),undefined);
  }
  assert.equal(handle(origin+'/','POST'),undefined);
  assert.equal(handle(origin+'/','GET','same-origin'),undefined);
  assert.equal(handle('https://example.org/'),undefined);
  assert.equal(calls,0);
  assert.equal(await handle(origin+'/'),reply);
  online=false;
  const offline = await handle(origin+'/');
  assert.equal(offline.status,503);
  assert.equal(offline.headers.get('cache-control'),'no-store');
  const notice = await offline.text();
  assert.match(notice,/重新连接/);
  assert.match(notice,/无需打开 Windows/);
  assert.doesNotMatch(notice,/保持转发窗口打开/);
  const returning = await handle(origin+'/?enter');
  assert.equal(returning.status,503);
  assert.match(await returning.text(),/暂时无法连接工作台/);
  assert.equal(calls,3);
});
