// Read-only diagnostics. Keep unit properties, peers, logins, IPs and stderr off the wire.
import {execFile} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseEnv,promisify} from 'node:util';
import {probeHttps,tailnetAddress,validateOrigin} from './private-https.mjs';

const exec = promisify(execFile);
async function command(name,...args) {
  const {stdout} = await exec(name,args,{timeout:4000,maxBuffer:4*1024*1024,windowsHide:true});
  return stdout.trim();
}

const item = (label,status,note) => ({label,status,note});
const unknown = label => item(label,'unknown','无法读取状态，请在 Debian 终端核对。');

async function unit(run,name,user = true) {
  const result = await run('systemctl',...(user ? ['--user'] : []),'show',name+'.service',
    '-p','ActiveState','-p','UnitFileState','-p','MainPID');
  return Object.fromEntries(result.split('\n').map(line=>line.split('=')));
}

function service(label,info) {
  if (!info?.ActiveState) return unknown(label);
  if (info.ActiveState !== 'active') return item(label,'warning','当前未运行，请检查服务。');
  if (info.UnitFileState !== 'enabled') return item(label,'warning','正在运行，尚未确认开机自启。');
  return item(label,'ok','运行中，已启用开机自启。');
}

async function proxyCheck(run,proxy) {
  const label = 'Codex 代理';
  if (!proxy) return item(label,'skip','未指定 PAW 本机代理。');
  const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(proxy)?.[1];
  if (!port || Number(port)>65535) return item(label,'warning','请核对服务的本机代理配置。');
  const [info,sockets] = await Promise.all([
    unit(run,'mihomo'),run('ss','-H','-ltnp','sport = :'+port)
  ]);
  if (!sockets) return item(label,'warning','代理端口没有监听，网页可用时对话仍可能失败。');
  const owned = Number(info.MainPID)>0 && sockets.split('\n').some(line =>
    line.split(/\s+/).includes('127.0.0.1:'+port) && line.includes('pid='+info.MainPID+','));
  if (!owned) return item(label,'unknown','端口已有监听，无法确认由本机 Mihomo 提供。');
  return service('Mihomo 代理',info);
}

async function privateRoute(run,expected,probe) {
  const label = '私网 HTTPS';
  if (expected === '') return {check:item(label,'warning','服务器尚未配置私网网址。')};
  const [current,route] = await Promise.all([
    run('tailscale','status','--json').then(JSON.parse),
    run('tailscale','serve','status','--json').then(JSON.parse)
  ]);
  if (current.BackendState !== 'Running') return {check:item(label,'warning','请检查服务器的 Tailscale 登录和连接。')};
  const name = current.Self?.DNSName?.replace(/\.$/,'');
  const origin = validateOrigin('https://'+name);
  const address = current.Self?.TailscaleIPs?.find(tailnetAddress);
  if (!address || !current.CertDomains?.includes(name) || (expected && origin !== expected)) {
    return {check:item(label,'warning','请核对私网地址、证书域名和 PAW 中的网址。')};
  }
  if (Object.values(route?.AllowFunnel || {}).some(Boolean)) {
    return {check:item(label,'warning','检测到公网 Funnel，请核对并关闭不需要的入口。')};
  }
  if (!route?.TCP?.['443']?.HTTPS || route?.Web?.[name+':443']?.Handlers?.['/']?.Proxy !== 'http://127.0.0.1:14312') {
    return {check:item(label,'warning','请检查 Tailscale Serve 的 443 转发是否指向本机 14312。')};
  }
  if (!await probe(origin,address).catch(()=>false)) {
    return {check:item(label,'warning','私网请求未通过，请检查证书、账号初始化和访问限制。')};
  }
  const phones = Object.values(current.Peer || {}).filter(p=>/^(iOS|iPadOS|Android)$/i.test(p.OS));
  return {check:item(label,'ok','转发及证书正常，匿名访问受限。'),
    origin,online:phones.filter(p=>p.Online).length,total:phones.length};
}

export async function inspectServer({origin,proxy,pid,run = command,probe = probeHttps,
  uid = process.getuid?.(),platform = process.platform} = {}) {
  if (platform !== 'linux' || !uid) {
    return {checks:[item('运行环境','unknown','请在运行账号版的 Debian 普通用户下检查。')]};
  }
  const [linger,app,tailscale,route,connection] = await Promise.all([
    run('loginctl','show-user',String(uid),'-p','Linger','--value').catch(()=>null),
    unit(run,'paw-private').catch(()=>null),
    unit(run,'tailscaled',false).catch(()=>null),
    privateRoute(run,origin,probe).catch(()=>({check:unknown('私网 HTTPS')})),
    proxyCheck(run,proxy).catch(()=>unknown('Codex 代理'))
  ]);
  const checks = [
    linger==='yes' ? item('退出后常驻','ok','已开启 Linger，无需保持 SSH 登录。') :
      linger==='no' ? item('退出后常驻','warning','最后一个登录会话退出后，用户服务可能停止。') : unknown('退出后常驻'),
    pid && app?.MainPID && Number(app.MainPID)!==pid ?
      item('PAW 账号版','unknown','当前网页进程与 Debian 账号服务不一致。') : service('PAW 账号版',app),
    service('Tailscale',tailscale),route.check,connection
  ];
  return {checks,ready:checks.every(c=>c.status==='ok' || c.status==='skip'),route};
}

// The web endpoint is opt-in per click. Requests during one probe share its
// result. Only the fixed labels, statuses and advice leave the server.
export function serverDiagnostics(origin,inspect = inspectServer) {
  let pending;
  return () => {
    if (!pending) {
      pending = inspect({origin,proxy:process.env.PAW_CODEX_PROXY,pid:process.pid})
        .then(({checks,ready})=>({checks,ready:!!ready}))
        .finally(()=>{pending = null;});
    }
    return pending;
  };
}

export function configuredProxy() {
  if (process.env.PAW_CODEX_PROXY !== undefined) return process.env.PAW_CODEX_PROXY;
  try {
    const file = join(homedir(),'.config/private-ai-workspace/service.env');
    return parseEnv(readFileSync(file,'utf8')).PAW_CODEX_PROXY;
  } catch(error) {
    if (error.code !== 'ENOENT') throw new Error('无法读取账号服务的代理设置。');
  }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const {checks,ready,route} = await inspectServer({proxy:configuredProxy()});
    for (const {label,status,note} of checks) {
      console.log('['+({ok:'正常',warning:'请检查',unknown:'未确认',skip:'未配置'})[status]+'] '+label+' · '+note);
    }
    if (route?.origin) {
      console.log('账号版私网地址 '+route.origin+'/');
      console.log('服务器可见的手机在线数 '+route.online+' / '+route.total);
    }
    if (!route?.origin || (process.argv.includes('--strict') && !ready)) process.exitCode=1;
  } catch(error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
