// No Cache Storage, background sync or offline task queue. Never handle submissions, APIs or downloads.
const disconnected = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#125846"><title>暂时无法连接 · PAW</title>
<style>
body{margin:0;display:grid;min-height:100vh;min-height:100dvh;place-items:center;background:#f6f8f4;color:#15392f;font:16px/1.7 system-ui,sans-serif}
main{width:min(84%,24rem);margin:2rem 0}strong{letter-spacing:.15em;color:#1b7057}
h1{font-size:1.6rem;margin:.6rem 0}p{color:#52685e;margin:.75rem 0 1.6rem}
a{display:inline-block;padding:.6rem 1.6rem;border-radius:12px;background:#125846;color:white;text-decoration:none}
</style></head><body><main><strong>PAW</strong><h1>暂时无法连接工作台</h1>
<p>请检查网络和 Tailscale 连接。使用电脑启动器时，请确认 SSH 窗口仍然打开。重新连接后可查看已提交的任务。</p>
<a href="/">重新连接</a></main></body></html>`;

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate' || request.url !== self.location.origin + '/') return;
  event.respondWith(fetch(request,{cache:'no-store'}).catch(() => new Response(disconnected,{
    status:503,
    headers:{
      'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store',
      'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff'
    }
  })));
});
