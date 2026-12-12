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

export function checkServe(req, origin) {
  const h = req.headers;
  const domain = new URL(origin).hostname;
  // The dedicated listener binds only to loopback. Serve preserves the original Host for HTTP.
  // A tagged node or public Funnel does not provide a signed-in Tailscale user's identity.
  check(req.socket.remoteAddress === '127.0.0.1' && req.socket.localAddress === '127.0.0.1' &&
    [domain,domain + ':443'].includes(h.host) && h['x-forwarded-host'] === h.host && h['x-forwarded-proto'] === 'https' &&
    !Object.hasOwn(h,'tailscale-funnel-request') && !!h['tailscale-user-login']?.trim(),
    '请使用已登录的 Tailscale 私网设备访问。',403);
}
