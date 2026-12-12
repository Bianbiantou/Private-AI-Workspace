import assert from 'node:assert/strict';
import {test} from 'node:test';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {request} from 'node:http';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {URI} from 'otpauth';
import {validateOrigin,checkServe} from '../tailnet.mjs';
import {createPrivateServer} from '../private-server.mjs';

const domain = 'workspace.example.ts.net';
const origin = 'https://' + domain;
const serve = {host:'localhost','x-forwarded-host':domain,'x-forwarded-proto':'https','tailscale-user-login':'owner@example.test'};

test('私网仅接受配置的一台 Tailscale 设备的 HTTPS 来源，禁止通配符、凭据和路径', () => {
  assert.equal(validateOrigin(origin),origin);
  for (const bad of ['','*','https://*.example.ts.net','https://example.ts.net','https://a..ts.net',
    origin+'/','http://'+domain,origin+':443',origin+'@example.org',origin+'.example.org',origin+'#',
    'https://-workspace.example.ts.net','https://work_space.example.ts.net',origin+'?q=1']) {
    assert.throws(() => validateOrigin(bad));
  }
  assert.throws(() => checkServe({socket:{remoteAddress:'127.0.0.1'},headers:serve},origin),{status:403});
});

test('私网专用套接字限制转发来源，禁止公网与首次初始化，仍要求密码、动态码及 CSRF', async t => {
  const data = mkdtempSync(join(tmpdir(),'paw-serve-'));
  const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\paw-test-' + randomUUID() : join(data,'serve.sock');
  let time = Date.UTC(2026,0,1);
  const app = createPrivateServer({data,tailnetOrigin:origin,now:()=>time,runner:{status:{ready:false}}});
  t.after(async () => { await app.close(); rmSync(data,{recursive:true,force:true}); });
  app.app.listen(0,'127.0.0.1');
  app.tailnet.listen(socketPath);
  await Promise.all([once(app.app,'listening'),once(app.tailnet,'listening')]);
  const local = 'http://127.0.0.1:' + app.app.address().port;
  const send = (path='/',headers={},body) => new Promise((resolve,reject) => {
    const bytes = body && Buffer.from(JSON.stringify(body));
    const req = request({socketPath,path,agent:false,method:body ? 'POST':'GET',headers:{
      ...serve,...(body && {'content-type':'application/json','content-length':bytes.length,'x-paw-auth':'1',origin}),...headers
    }},res => {
      const chunks = [];
      res.on('data',d => chunks.push(d));
      res.on('end',() => resolve({status:res.statusCode,headers:res.headers,text:Buffer.concat(chunks).toString()}));
    });
    req.once('error',reject);
    req.end(bytes);
  });
  assert.equal((await send()).status,403);
  assert.equal((await fetch(local+'/api/setup',{headers:{'x-forwarded-host':domain}})).status,403);
  assert.equal((await fetch(local+'/api/setup',{headers:{'tailscale-user-login':'user@example.test'}})).status,403);
  const password = randomBytes(20).toString('hex');
  const start = await app.accounts.enroll({invite:app.accounts.setup().code,username:'owner',password});
  const code = () => URI.parse(start.uri).generate({timestamp:time});
  const session = app.accounts.confirm({ticket:start.ticket,code:code()});
  for (const headers of [{host:domain},{'x-forwarded-host':'other.example.ts.net'},{'x-forwarded-proto':'http'},
    {'tailscale-user-login':''},{'tailscale-funnel-request':'?1'},{origin:'https://example.test'}]) {
    assert.equal((await send('/api/setup',headers)).status,403);
  }
  const entry = await send('/',{'sec-fetch-site':'cross-site','sec-fetch-mode':'navigate','sec-fetch-dest':'document'});
  assert.equal(entry.status,200);
  assert.ok(entry.headers['strict-transport-security']);
  assert.match(entry.text,/登录/);
  assert.deepEqual(JSON.parse((await send('/api/setup')).text),{initialized:true,tailnet:true});
  assert.equal((await send('/api/me')).status,401);
  assert.equal((await send('/api/me',{cookie:'__Host-PAW-'+app.app.address().port+'='+session.secret})).status,401);
  time+=30000;
  const login = {username:'owner',password,code:code()};
  assert.equal((await send('/api/login',{origin:local},login)).status,403);
  assert.equal((await send('/api/login',{}, {...login,code:'invalid'})).status,401);
  const auth = await send('/api/login',{},login);
  assert.equal(auth.status,200);
  const cookie = auth.headers['set-cookie'][0].split(';')[0];
  assert.ok(cookie.startsWith('__Host-PAW-Tailnet='));
  const me = JSON.parse((await send('/api/me',{cookie})).text);
  assert.equal(me.role,'owner');
  assert.equal((await send('/api/logout',{cookie},{})).status,403);
  assert.equal((await send('/api/logout',{cookie,'x-paw-csrf':me.csrf},{})).status,200);
  assert.equal((await send('/api/me',{cookie})).status,401);
  assert.ok(app.accounts.session(session.secret));
});
