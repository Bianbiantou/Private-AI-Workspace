import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectServer,serverDiagnostics} from '../scripts/check-tailnet.mjs';
import {probeHttps,tailnetAddress} from '../scripts/private-https.mjs';
import {privateUrl} from '../scripts/connect.mjs';

const name = 'paw.example.ts.net';
const origin = 'https://'+name;
const address = '100.64.0.2';
const proxy = 'http://127.0.0.1:7890';
function environment() {
  const logs = [], probes = [];
  const device = {BackendState:'Running',Self:{DNSName:name+'.',TailscaleIPs:[address]},
    CertDomains:[name],Peer:{example:{OS:'Android',Online:true,HostName:'private-phone'}}};
  const route = {TCP:{443:{HTTPS:true}},Web:{[name+':443']:{Handlers:{'/':{Proxy:'http://127.0.0.1:14312'}}}}};
  const info = 'ActiveState=active\nUnitFileState=enabled\nMainPID=';
  const values = {loginctl:'yes','paw-private.service':info+88,'tailscaled.service':info+55,
    'mihomo.service':info+21,ss:'LISTEN 0 512 127.0.0.1:7890 0.0.0.0:* users:(("mihomo",pid=21,fd=7))'};
  const run = async (cmd,...args)=>{
    logs.push([cmd,...args].join(' '));
    if (cmd==='tailscale') return JSON.stringify(args[0]==='serve' ? route : device);
    const value = values[cmd==='systemctl' ? args[args.indexOf('show')+1] : cmd];
    if (value===undefined) throw new Error('private-error');
    return value;
  };
  const probe = async (...args)=>{ probes.push(args); return true; };
  const options = {platform:'linux',uid:1000,pid:88,run,probe,origin,proxy};
  return {values,device,route,logs,probes,options};
}

test('私网直连只打开校验过的工作台根网址，匿名接口拒绝登录以外的访问',async()=>{
  for (const ip of ['100.64.0.1','100.127.255.255']) assert.ok(tailnetAddress(ip));
  for (const ip of ['100.63.255.255','100.128.0.0','127.0.0.1','100.66.777.3','::1']) assert.ok(!tailnetAddress(ip));
  const read = (status,me,body={tailnet:true,initialized:true})=>async (host,ip,path,signal)=>{
    assert.equal(host,name);
    assert.equal(ip,address);
    assert.ok(signal instanceof AbortSignal);
    if(path==='/api/me')return {status:me};
    assert.equal(path,'/api/setup');
    return {status,body:JSON.stringify(body)};
  };
  assert.equal(await probeHttps(origin,address,read(200,401)),true);
  for(const response of [read(302,401),read(200,200),read(200,401,{initialized:true}),read(200,401,{tailnet:true})]){
    assert.equal(await probeHttps(origin,address,response),false);
  }
  await assert.rejects(probeHttps(origin,'100.63.1.1',read(200,401)),/地址无效/);
  const called = [];
  const ok = async url=>{called.push(url); return true;};
  for(const value of [origin+'/login',origin+'?token=secret',origin+':443',origin+'//','http://'+name,
    origin+'@example.com',origin+'\n'+origin,'https://example.org']) await assert.rejects(privateUrl(value,ok));
  assert.equal(await privateUrl(' '+origin+'/\n',ok),origin+'/');
  assert.deepEqual(called,[origin]);
  await assert.rejects(privateUrl(origin,async()=>false),/无法确认/);
});

test('常驻检查独立核对服务级别、进程归属、私网路由和代理，不泄露诊断原文',async()=>{
  const {logs,probes,options} = environment();
  const {checks,ready,route} = await inspectServer(options);
  assert.equal(ready,true);
  assert.equal(route.online,1);
  assert.deepEqual(probes,[[origin,address]]);
  assert.deepEqual(checks.map(c=>c.status),Array(5).fill('ok'));
  assert.match(logs.join('\n'),/systemctl --user show paw-private.service/);
  assert.match(logs.join('\n'),/systemctl show tailscaled.service/);
  assert.match(logs.join('\n'),/ss -H -ltnp sport = :7890/);
  assert.doesNotMatch(logs.join('\n'),/enable|start|restart|stop|sudo/);
  assert.doesNotMatch(JSON.stringify(checks),/100\.64|127\.0|private-phone|example|7890|pid=/);
});

test('不把会话存活、未自启、其他进程监听或检查失败误报为可独立运行',async()=>{
  for (const alter of [
    e=>{e.values.loginctl='no';},
    e=>{e.values['paw-private.service']=e.values['paw-private.service'].replace('enabled','enabled-runtime');},
    e=>{e.values['tailscaled.service']=e.values['tailscaled.service'].replace('active','inactive');},
    e=>{e.values['mihomo.service']=e.values['mihomo.service'].replace('enabled','disabled');},
    e=>{e.options.pid=152;}, e=>{e.values.ss=e.values.ss.replace('pid=21','pid=211');},
    e=>{e.values.ss='';}, e=>{delete e.values.loginctl;},
    e=>{e.options.proxy='http://proxy.invalid:3128';},
    e=>{e.options.probe=async()=>{throw new Error('private-error');};}
  ]) {
    const e=environment();
    alter(e);
    const result=await inspectServer(e.options);
    assert.equal(result.ready,false,String(alter));
    assert.doesNotMatch(JSON.stringify(result),/private-error|proxy.invalid/);
  }
  const {options,logs}=environment();
  delete options.proxy;
  const report=await inspectServer(options);
  assert.equal(report.ready,true);
  assert.equal(report.checks.at(-1).status,'skip');
  assert.doesNotMatch(logs.join('\n'),/mihomo|ss -H/);
});

test('私网未配置、域名或 Serve 目标不符、离线和公网路由都会阻止 HTTPS 探测',async()=>{
  for(const alter of [
    e=>{e.options.origin='';}, e=>{e.options.origin='https://other.example.ts.net';},
    e=>{e.route.AllowFunnel={[name+':443']:true};},e=>{e.route.Web={};},
    e=>{e.device.Self.TailscaleIPs=['127.0.0.1'];},e=>{e.device.BackendState='Stopped';},
    e=>{e.device.CertDomains=[];},e=>{e.route.Web[name+':443'].Handlers['/'].Proxy='http://127.0.0.1:14310';}
  ]) {
    const e=environment();
    alter(e);
    const {ready}=await inspectServer(e.options);
    assert.equal(ready,false);
    assert.deepEqual(e.probes,[]);
  }
});

test('网页同时检查时复用进行中的请求，完成后重新检查，过滤命令行专用信息',async()=>{
  let count=0;
  const check=serverDiagnostics(origin,async opts=>{
    assert.equal(opts.origin,origin);
    count++;
    return {checks:[],ready:true,route:{origin,online:3}};
  });
  const first=check();
  assert.equal(check(),first);
  assert.deepEqual(await first,{checks:[],ready:true});
  await check();
  assert.equal(count,2);
  const unsupported=await inspectServer({platform:'win32',run:()=>assert.fail()});
  assert.equal(unsupported.checks[0].status,'unknown');
});
