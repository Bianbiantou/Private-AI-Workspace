// No Cache Storage, background sync or offline task queue. Never handle submissions, APIs or downloads.
const disconnected = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#121218"><title>暂时无法连接 · PAW</title>
<style>
:root{color-scheme:dark}
body{margin:0;display:grid;min-height:100vh;min-height:100dvh;place-items:center;background:radial-gradient(ellipse at 46% 28%,#262143,#101019 63%);color:#f9f8ff;font:16px/1.8 system-ui,sans-serif}
main{width:min(84%,24rem);margin:2rem 0}strong{display:flex;align-items:center;gap:.65rem;font-size:20px;letter-spacing:-.04em}svg{width:36px;height:36px}
h1{font-size:1.6rem;line-height:1.4;margin:1.4rem 0 .6rem}p{font-size:15px;color:#cdcadf;margin:.75rem 0 1.6rem}
a{display:inline-block;padding:.6rem 1.6rem;border-radius:13px;background:#f1efff;color:#17151e;text-decoration:none;font-weight:550}
</style></head><body><main><strong><svg viewBox="-102 -102 204 204" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><defs><path id="leaf" d="M-11 -11 Q-36 -27 -43 -62 C-72 -110 39 -127 90 -21 C51 -52 11 -58 -11 -11Z M-15 -41 C3 -57 24 -64 46 -58 C11 -91 -53 -95 -15 -41Z"/></defs><g transform="rotate(-19)"><use href="#leaf"/><use href="#leaf" transform="rotate(90)"/><use href="#leaf" transform="rotate(180)"/><use href="#leaf" transform="rotate(270)"/></g></svg>PAW</strong>
<h1>暂时无法连接工作台</h1>
<p>${self.location.origin.startsWith('https://')
  ? '请检查本机网络和 Tailscale 连接。私网网址直接连接服务器，无需打开 Windows 上的 SSH 窗口。'
  : '如果使用 SSH 转发，请保持转发窗口打开。也可连接 Tailscale 后改用工作台的私网网址。'}</p>
<a href="/">重新连接</a></main></body></html>`;

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate' || !['/', '/?enter'].some(path=>request.url===self.location.origin+path)) return;
  event.respondWith(fetch(request,{cache:'no-store'}).catch(() => new Response(disconnected,{
    status:503,
    headers:{
      'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store',
      'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff'
    }
  })));
});
