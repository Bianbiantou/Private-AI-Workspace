import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {URI} from 'otpauth';
import {JSDOM} from 'jsdom';
import {createPrivateServer} from '../private-server.mjs';

test('首次注册界面本地绘制二维码，验证后只呈现一次恢复码，不写浏览器存储', async t => {
  const data = mkdtempSync(join(tmpdir(),'paw-setup-'));
  const app = createPrivateServer({data,runner:{status:{ready:false}}});
  const fetchRaw = globalThis.fetch;
  app.app.listen(0,'127.0.0.1');
  await once(app.app,'listening');
  const url = 'http://127.0.0.1:' + app.app.address().port;
  const page = await fetchRaw(url);
  assert.match(page.headers.get('content-security-policy'), /connect-src 'self'/);
  const {window} = new JSDOM(await page.text(), {url});
  t.after(async () => {
    globalThis.fetch = fetchRaw;
    delete globalThis.window;
    delete globalThis.document;
    window.close();
    await app.close();
    rmSync(data,{recursive:true,force:true});
  });
  globalThis.window = window;
  globalThis.document = window.document;
  let cells=0, uri, invitation, cookie;
  const $ = id => window.document.getElementById(id);
  $('qr').getContext = () => ({fillRect: () => cells++});
  const routes = [];
  globalThis.fetch = async (path, options={}) => {
    assert.ok(['/api/setup','/api/enroll','/api/confirm'].includes(path));
    routes.push(path);
    const res = await fetchRaw(url + path,{...options,headers:{origin:url,...options.headers}});
    if (path === '/api/enroll') uri = (await res.clone().json()).uri;
    if (path === '/api/confirm') cookie = res.headers.get('set-cookie')?.split(';')[0];
    return res;
  };
  await import('../public/access.js');
  assert.equal($('form-title').textContent,'初始化管理员');
  invitation = app.accounts.setup();
  $('invite').value = invitation.code;
  $('username').value = 'owner';
  $('password').value = randomBytes(24).toString('hex');
  $('show-password').click();
  assert.equal($('password').type,'text');
  assert.equal($('password').getAttribute('spellcheck'),'false');
  assert.equal($('show-password').getAttribute('aria-pressed'),'true');
  window.document.dispatchEvent(new window.Event('visibilitychange'));
  assert.equal($('password').type,'password');
  assert.equal($('show-password').getAttribute('aria-pressed'),'false');
  $('repeat').value = 'not-the-same';
  await $('credentials').onsubmit({preventDefault(){}});
  assert.match($('auth-error').textContent,/不一致/);
  assert.deepEqual(routes,['/api/setup']);
  $('repeat').value = $('password').value;
  await $('credentials').onsubmit({preventDefault(){}});
  assert.ok(cells > 100);
  assert.equal($('pair').hidden,false);
  assert.equal($('password').value,'');
  assert.equal($('repeat').value,'');
  assert.equal($('invite').value,'');
  $('verify').value = URI.parse(uri).generate();
  await $('pair').onsubmit({preventDefault(){}});
  assert.equal($('backup').hidden,false);
  assert.equal($('secret').textContent,'');
  assert.equal($('backup-codes').children.length,8);
  assert.deepEqual(routes,['/api/setup','/api/enroll','/api/confirm']);
  const privatePage = await (await fetchRaw(url,{headers:{cookie}})).text();
  assert.match(privatePage,/data-view="chat" aria-current="page"/);
  assert.doesNotMatch(privatePage,/文件任务/);
  assert.doesNotMatch(privatePage,/初始化码/);
  assert.equal(window.localStorage.length + window.sessionStorage.length,0);
  assert.equal(window.dispatchEvent(new window.Event('beforeunload',{cancelable:true})),false);
  window.dispatchEvent(new window.Event('pagehide'));
  assert.equal($('backup-codes').children.length,0);
  assert.equal(window.dispatchEvent(new window.Event('beforeunload',{cancelable:true})),true);
});

test('账号版不加载外部脚本，未登录页不包含工作台内容或真实域名', () => {
  for (const page of ['access','private']) {
    const source = readFileSync(new URL('../public/' + page + '.html',import.meta.url),'utf8');
    const {window} = new JSDOM(source);
    const {document} = window;
    for (const element of document.querySelectorAll('[src],link[href]')) {
      assert.match(element.getAttribute('src') || element.getAttribute('href'), /^\/[\w.-]+$/);
    }
    const ids = [...document.querySelectorAll('[id]')].map(node => node.id);
    assert.equal(new Set(ids).size,ids.length);
    if (page === 'access') assert.equal(document.querySelector('#job-list'),null);
    window.close();
  }
});
