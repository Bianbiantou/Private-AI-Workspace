// Shared by the launcher and Debian diagnostics. No cookies or credentials.
import {lookup} from 'node:dns';
import {isIPv4} from 'node:net';
import {get} from 'node:https';

const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const deviceOrigin = new RegExp('^https://' + label + '\\.' + label + '\\.ts\\.net$');

export function validateOrigin(value) {
  if (typeof value !== 'string' || !deviceOrigin.test(value) || new URL(value).origin !== value) {
    throw new Error('需要此设备完整的 Tailscale HTTPS 来源，不能包含路径、端口或通配符。');
  }
  return value;
}

export function tailnetAddress(ip) {
  if (!isIPv4(ip)) return false;
  const [first,second] = ip.split('.').map(Number);
  return first === 100 && second >= 64 && second < 128;
}

function request(hostname, address, path, signal) {
  return new Promise((resolve,reject) => {
    const req = get({hostname,port:443,path,agent:false,family:4,servername:hostname,
      signal, rejectUnauthorized:true,
      lookup(name,options,cb) {
        const found = (err,ip) => {
          if (err || !tailnetAddress(ip)) return cb(new Error('请先连接 Tailscale 私网。'));
          cb(null,ip,4);
        };
        if (address) found(null,address);
        else lookup(name,{family:4},found);
      }
    },res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data',chunk => {
        body += chunk;
        if (body.length > 8192) res.destroy(new Error('响应过长。'));
      });
      res.once('error',reject);
      res.once('end',() => resolve({status:res.statusCode,body}));
    });
    req.once('error',reject);
  });
}

// On Debian, pin the device IP from tailscaled. On Windows use local private
// DNS, just like the browser. Keep TLS name verification and reject redirects.
export async function probeHttps(origin, address, read = request) {
  const host = new URL(validateOrigin(origin)).hostname;
  if (address !== undefined && !tailnetAddress(address)) throw new Error('私网地址无效。');
  const signal = AbortSignal.timeout(address ? 9000 : 4000);
  const [setup,me] = await Promise.all(['/api/setup','/api/me'].map(path => read(host,address,path,signal)));
  const info = JSON.parse(setup.body);
  return setup.status === 200 && info?.tailnet === true && info.initialized === true && me.status === 401;
}
