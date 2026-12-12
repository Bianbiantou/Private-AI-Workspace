import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {check} from './identity.mjs';

const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const deviceOrigin = new RegExp('^https://' + label + '\\.' + label + '\\.ts\\.net$');

// A single operator-configured origin. Never infer trust from client-supplied proxy headers.
export function validateOrigin(value) {
  if (typeof value !== 'string' || !deviceOrigin.test(value) || new URL(value).origin !== value) {
    throw new Error('需要此设备完整的 Tailscale HTTPS 来源，不能包含路径、端口或通配符。');
  }
  return value;
}

export function socketPath() {
  const uid = process.getuid?.();
  const directory = '/run/user/' + uid + '/paw-private';
  if (process.platform !== 'linux' || !uid || process.env.RUNTIME_DIRECTORY !== directory) {
    throw new Error('私网入口需要账号服务的专用运行目录。');
  }
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077)) {
    throw new Error('私网入口的运行目录权限异常。');
  }
  return join(directory,'serve.sock');
}

export function checkServe(req, origin) {
  const h = req.headers;
  const domain = new URL(origin).hostname;
  // Serve rewrites Host to localhost for a Unix backend and supplies the original host separately.
  // A tagged node or public Funnel does not provide a signed-in Tailscale user's identity.
  check(req.socket.remoteAddress === undefined && h.host === 'localhost' &&
    [domain,domain + ':443'].includes(h['x-forwarded-host']) && h['x-forwarded-proto'] === 'https' &&
    !Object.hasOwn(h,'tailscale-funnel-request') && !!h['tailscale-user-login']?.trim(),
    '请使用已登录的 Tailscale 私网设备访问。',403);
}
