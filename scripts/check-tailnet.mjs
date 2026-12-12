// Check the local device's Serve route only. Do not print peer names, logins, IPs or responses.
import {execFileSync} from 'node:child_process';
import {get} from 'node:https';
import {validateOrigin} from '../tailnet.mjs';

const command = (name,...args) => execFileSync(name,args,{
  encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe'],maxBuffer:4*1024*1024
}).trim();
const status = (...args) => JSON.parse(command('tailscale',...args,'status','--json'));
const verify = (ok,message) => { if (!ok) throw new Error(message); };
function request(hostname, address, path) {
  return new Promise((resolve,reject) => {
    const req = get({hostname,port:443,path,agent:false,family:4,servername:hostname,
      lookup:(_,options,cb) => cb(null,address,4),timeout:9000},res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data',chunk => {
        body += chunk;
        if (body.length > 8192) req.destroy(new Error());
      });
      res.on('error',reject);
      res.on('end',() => resolve({status:res.statusCode,body}));
    });
    req.on('timeout',() => req.destroy(new Error()));
    req.on('error',reject);
  });
}

async function check() {
  verify(process.platform==='linux','请在运行账号版的 Debian 终端执行。');
  let current,route;
  try { current = status(); route = status('serve'); }
  catch { throw new Error('无法取得 Tailscale 状态，请检查客户端和服务。'); }
  verify(current.BackendState==='Running','Tailscale 未连接，请先检查服务器的登录状态。');
  const name = current.Self?.DNSName?.replace(/\.$/,'');
  const origin = validateOrigin('https://'+name);
  const address = current.Self?.TailscaleIPs?.find(ip => /^100\./.test(ip));
  verify(address && current.CertDomains?.includes(name),'未找到本机的 Tailscale 地址或证书域名。');
  verify(!Object.values(route?.AllowFunnel || {}).some(Boolean),'发现公网 Funnel 配置，请先核对并关闭不需要的公网入口。');
  verify(route?.TCP?.['443']?.HTTPS && route?.Web?.[name+':443']?.Handlers?.['/']?.Proxy==='http://127.0.0.1:14312',
    '账号版的私网转发尚未开启或目标不匹配。请运行 tailscale serve status 核对。');
  let setup,me;
  try {
    setup = await request(name,address,'/api/setup');
    me = await request(name,address,'/api/me');
  } catch { throw new Error('HTTPS 连接未成功，请检查证书、服务器时间、网络和 Tailscale 服务。'); }
  let info;
  try { info = JSON.parse(setup.body); } catch {}
  verify(setup.status===200 && info?.tailnet && info?.initialized && me.status===401,
    '未通过私网来源、管理员状态或匿名访问检查。请检查 paw-private 的运行状态和私网域名配置。');
  console.log('账号版私网地址 ' + origin + '/');
  console.log('HTTPS 证书正常，账号版已初始化，匿名请求被拒绝，未启用公网 Funnel。');
  const devices = Object.values(current.Peer || {}).filter(p => /^(iOS|iPadOS|Android)$/i.test(p.OS));
  const online = devices.filter(p => p.Online).length;
  console.log('服务器可见的手机在线数 ' + online + ' / ' + devices.length);
  if (!online) console.log('手机请打开 Tailscale，连接同一私网，确认列表中有 ' + name.split('.')[0] + '。');
  try {
    const persistent = command('loginctl','show-user',String(process.getuid()),'-p','Linger','--value')==='yes'
      && command('systemctl','--user','is-enabled','paw-private.service')==='enabled';
    if (persistent) console.log('用户服务已设置为常驻，SSH 断开后可继续提供服务。');
    else console.log('未确认服务常驻，退出 Debian 登录后可能停机。');
  } catch { console.log('未确认服务自启状态。'); }
}

check().catch(error => {
  console.error(error.message);
  process.exitCode=1;
});
