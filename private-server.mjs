import http from 'node:http';
import {pipeline} from 'node:stream/promises';
import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {parseEnv} from 'node:util';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Accounts, check, RequestError, same, sessionLifetime} from './identity.mjs';
import {Jobs, validId} from './jobs.mjs';
import {DockerRunner, maxInput} from './sandbox.mjs';
import {MemberChat} from './member-chat.mjs';
import {chunkBytes} from './chat-inputs.mjs';
import {codexEnvironment} from './app-server.mjs';
import {checkServe, validateOrigin} from './tailnet.mjs';
import {serverDiagnostics} from './scripts/check-tailnet.mjs';

const root = import.meta.dirname;
const files = new Map([
  ['/attachments.js','text/javascript'], ['/upload.js','text/javascript'],
  ['/insights.js','text/javascript'], ['/reader.js','text/javascript'], ['/studio.css','text/css'],
  ['/chat.js','text/javascript'], ['/chat.css','text/css'], ['/companion.svg','image/svg+xml'],
  ['/design.css','text/css'], ['/appearance.js','text/javascript'],
  ['/identity.js','text/javascript'], ['/fold.js','text/javascript'],
  ['/accounts.css','text/css'], ['/access.js','text/javascript'],
  ['/qr.js','text/javascript'], ['/private.js','text/javascript'], ['/mark.svg','image/svg+xml'],
  ['/recovery.js','text/javascript'], ['/pwa.js','text/javascript'], ['/paw-worker.js','text/javascript'],
  ['/manifest.webmanifest','application/manifest+json'], ['/rich.css','text/css'], ['/rich.js','text/javascript'],
  ['/touch-icon.png','image/png'],
  ['/icon-192.png','image/png'], ['/icon-512.png','image/png'], ['/maskable-512.png','image/png']
]);
const authRoutes = new Set(['/api/login','/api/enroll','/api/confirm','/api/recover']);
const missing = () => { throw new RequestError(404, '页面或记录不存在。'); };
const json = (res, data, status = 200) => {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(data));
};
function headers(res) {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
}

function getCookie(req, name) {
  const values = (req.headers.cookie || '').split(';').map(item => item.trim())
    .filter(item => item.startsWith(name + '='));
  return values.length === 1 ? values[0].slice(name.length + 1) : '';
}
function putCookie(res, name, secret) {
  const age = secret ? sessionLifetime / 1000 : 0;
  res.setHeader('Set-Cookie', name + '=' + secret + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + age);
}

async function read(req, limit) {
  const size = Number(req.headers['content-length']);
  check(Number.isSafeInteger(size) && size > 0 && size <= limit, '文件或请求大小无效。', 413);
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    check(length <= size, '请求过大。', 413);
    chunks.push(chunk);
  }
  check(length === size, '请求不完整。');
  return Buffer.concat(chunks);
}
async function payload(req, limit = 8192) {
  check(req.headers['content-type']?.split(';')[0] === 'application/json', '请求类型无效。', 415);
  const input = await read(req, limit);
  let body;
  try { body = JSON.parse(input.toString('utf8')); } catch {}
  check(body && typeof body === 'object' && !Array.isArray(body), '无效的请求数据。');
  return body;
}

export function createPrivateServer({data = join(root,'data','private'), runner = new DockerRunner(), now = Date.now, tailnetOrigin = '', connect, inspect} = {}) {
  if (tailnetOrigin) validateOrigin(tailnetOrigin);
  const diagnostics = serverDiagnostics(tailnetOrigin,inspect);
  const accounts = new Accounts(data,{now});
  const listeners = new Set();
  const uploads = new Set();
  const expired = '登录已失效，请重新登录。';
  const requireSession = secret => {
    const session = accounts.session(secret);
    check(session, expired, 401);
    return session;
  };
  const notify = (userId, event = 'changed') => {
    for (const client of listeners) {
      if (client.res.destroyed || client.res.writableEnded) {
        listeners.delete(client);
        continue;
      }
      const valid = accounts.session(client.secret);
      if (!valid) {
        listeners.delete(client);
        client.res.end('data: expired\n\n');
      }
      else if ((!userId || valid.id === userId || valid.role === 'owner') && !client.res.writableNeedDrain) {
        client.res.write('data: ' + event + '\n\n');
      }
    }
  };
  const jobs = new Jobs(data,{accounts,runner,changed:notify,now});
  const chat = new MemberChat(data,{accounts,changed:notify,now,...(connect && {connect})});
  let closing = false;
  const probe = async () => {
    const status = await runner.check();
    if (!closing) { jobs.wake(); notify(); }
    return status;
  };
  const heartbeat = setInterval(() => {
    accounts.cleanup();
    chat.expireUploads();
    notify(null, 'heartbeat');
    jobs.wake();
  }, 15000);
  heartbeat.unref();
  const listener = remote => http.createServer({requestTimeout:65000, headersTimeout:15000}, async (req,res) => {
    headers(res);
    try {
      check(!closing, '服务正在关闭。', 503);
      const port = remote ? null : app.address().port;
      const host = req.headers.host;
      const site = req.headers['sec-fetch-site'];
      if (remote) {
        checkServe(req,tailnetOrigin);
        check(accounts.hasOwner(), '请先在本机完成管理员初始化。', 403);
        res.setHeader('Strict-Transport-Security','max-age=86400');
      } else {
        check(['localhost:' + port, '127.0.0.1:' + port].includes(host) &&
          !Object.keys(req.headers).some(key => /^(?:forwarded$|x-forwarded-|tailscale-)/.test(key)), '仅允许本机访问。', 403);
      }
      const name = '__Host-PAW-' + (remote ? 'Tailnet' : port);
      const secret = getCookie(req,name);
      const landing = req.method === 'GET' && req.url === '/' && req.headers['sec-fetch-mode'] === 'navigate' &&
        req.headers['sec-fetch-dest'] === 'document' && !req.headers.origin;
      check(!site || site === 'same-origin' || site === 'none' || landing, '请求来源不受信任。', 403);
      const origin = remote ? tailnetOrigin : 'http://' + host;
      check(req.headers.origin === origin || (!req.headers.origin && req.method === 'GET'), '请求来源不受信任。', 403);
      check(req.url.startsWith('/') && !req.url.startsWith('//'), '请求路径无效。');
      const url = new URL(req.url, origin);
      const path = url.pathname;
      if (req.method === 'GET' && /^\/fonts\/[A-Za-z0-9_-]+\.(?:woff2?|ttf)$/.test(path)) {
        const font = join(root, 'public', path);
        if (!existsSync(font)) missing();
        const type = path.endsWith('.woff2') ? 'font/woff2' : path.endsWith('.woff') ? 'font/woff' : 'font/ttf';
        res.setHeader('Content-Type', type);
        return res.end(readFileSync(font));
      }
      if (req.method === 'GET' && (path === '/' || files.has(path))) {
        const page = accounts.session(secret) ? 'private.html' : 'access.html';
        const file = path === '/' ? page : path.slice(1);
        if (path !== '/' && !existsSync(join(root, 'public', file))) missing();
        const type = files.get(path) || 'text/html';
        res.setHeader('Content-Type',type + (type === 'image/png' ? '' : '; charset=utf-8'));
        return res.end(readFileSync(join(root,'public',file)));
      }
      if (req.method === 'GET' && path === '/api/setup') {
        return json(res,{initialized:accounts.hasOwner(), ...(remote && {tailnet:true}),
          ...(accounts.session(secret) && {signedIn:true})});
      }
      if (req.method === 'POST' && authRoutes.has(path)) {
        check(req.headers['x-paw-auth'] === '1', '请使用工作台登录。', 403);
        check(!accounts.session(secret), '当前浏览器已登录，请刷新网页。', 409);
        const body = await payload(req);
        if (path === '/api/enroll') return json(res,await accounts.enroll(body));
        if (path === '/api/recover') return json(res,await accounts.recover(body));
        const client = req.headers['user-agent'];
        const result = path === '/api/login' ? await accounts.login(body,client) : accounts.confirm(body,client);
        putCookie(res,name,result.secret);
        notify(accounts.session(result.secret).id);
        return json(res,{ok:true,recoveryCodes:result.recoveryCodes});
      }

      const session = requireSession(secret);
      const owner = session.role === 'owner';
      if (path.startsWith('/api/admin/')) check(owner, '需要管理员权限。', 403);
      if (req.method === 'GET') {
        if (path === '/api/me') return json(res,{...session,runner:runner.status,quota:jobs.quota(session),
          ...(owner && tailnetOrigin && {mobileUrl:tailnetOrigin + '/'})});
        if (path === '/api/events') {
          check([...listeners].filter(x => x.secret === secret).length < 4, '已打开多个工作台。', 429);
          const client = {res, secret};
          listeners.add(client);
          res.once('close', () => listeners.delete(client));
          res.writeHead(200, {'Content-Type':'text/event-stream','X-Accel-Buffering':'no'});
          res.write('retry: 5000\ndata: connected\n\n');
          return;
        }
        if (path.startsWith('/api/images/')) {
          const id = path.slice('/api/images/'.length);
          if (!validId(id)) missing();
          const {mime,content} = chat.image(session,id);
          const disposition = url.searchParams.has('download') ? 'attachment' : 'inline';
          res.writeHead(200,{'Content-Type':mime,'Content-Length':content.length,
            'Content-Disposition':disposition + '; filename="PAW-' + id + '.' + mime.slice(6) + '"'});
          return res.end(content);
        }
        if (path.startsWith('/api/files/input/')) {
          const id = path.slice('/api/files/input/'.length);
          if (!validId(id)) missing();
          const file = chat.input(session,id);
          const preview = url.searchParams.has('preview');
          check(!preview || file.mime.startsWith('image/'),'此文件请下载后打开。',415);
          const name = encodeURIComponent(file.name).replace(/'/g,'%27');
          res.writeHead(200,{'Content-Disposition':(preview ? 'inline' : 'attachment') + "; filename*=UTF-8''" + name,
            'Content-Type':preview ? file.mime : 'application/octet-stream','Content-Length':file.size});
          return await pipeline(file.content,res);
        }
        if (path.startsWith('/api/files/chat/')) {
          const id = path.slice('/api/files/chat/'.length);
          if (!validId(id)) missing();
          if (url.searchParams.has('preview')) {
            check(same(session.sessionId,req.headers['x-paw-session']),expired,401);
            return json(res,chat.file(session,id,true));
          }
          const file = chat.file(session,id);
          const name = encodeURIComponent(file.name).replace(/'/g,'%27');
          res.writeHead(200,{'Content-Disposition':"attachment; filename*=UTF-8''" + name,
            'Content-Type':'application/octet-stream','Content-Length':file.content.length});
          return res.end(file.content);
        }
        if (path.startsWith('/api/files/')) {
          const id = path.slice('/api/files/'.length);
          if (!validId(id)) missing();
          const file = jobs.file(session.id,id);
          const encoded = encodeURIComponent(file.name).replace(/'/g, '%27');
          res.writeHead(200,{'Content-Disposition':"attachment; filename*=UTF-8''" + encoded,
            'Content-Type':'application/octet-stream','Content-Length':file.size});
          return res.end(file.content);
        }
        // Detect an account change in another tab before rendering any workspace content.
        check(same(session.sessionId, req.headers['x-paw-session']), expired, 401);
        if (path === '/api/admin/availability') {
          const report = await diagnostics();
          check(requireSession(secret).role === 'owner','需要管理员权限。',403);
          return json(res,{...report,tailnet:remote});
        }
        if (path === '/api/sessions') return json(res, accounts.sessions(session.id));
        if (path === '/api/images') return json(res,chat.images(session));
        if (path === '/api/usage') {
          const days = Number(url.searchParams.get('days') ?? 7);
          check(days === 7 || days === 30,'请选择最近 7 天或 30 天。');
          return json(res,await chat.usage(session,days));
        }
        if (path === '/api/admin/dashboard') {
          const board = jobs.admin();
          board.users = board.users.map(user => ({...user, chat: chat.quota(user)}));
          board.chats = chat.recent();
          return json(res, board);
        }
        if (path === '/api/chats') return json(res, await chat.overview(session,url.searchParams.get('reconnect') === '1'));
        if (path.startsWith('/api/chats/')) {
          const id = path.slice('/api/chats/'.length);
          if (!validId(id)) missing();
          return json(res, chat.history(session, id));
        }
        if (path === '/api/jobs') return json(res,jobs.list(session,url.searchParams.get('before')));
        if (path.startsWith('/api/jobs/')) return json(res,jobs.detail(session.id,path.slice('/api/jobs/'.length)));
        missing();
      }
      if (req.method !== 'POST') missing();
      check(same(session.csrf,req.headers['x-paw-csrf']), '请刷新后重试。', 403);
      if (path === '/api/jobs' || path === '/api/chats/uploads') {
        const isChat = path === '/api/chats/uploads';
        if (isChat) check(same(session.sessionId,req.headers['x-paw-session']),expired,401);
        check(!uploads.has(session.id) && uploads.size < 2, '正在上传其他文件，请稍后重试。', 429);
        check(req.headers['content-type'] === 'application/octet-stream', '文件请求类型无效。', 415);
        let filename;
        try { filename = decodeURIComponent(req.headers['x-file-name'] || ''); } catch {}
        uploads.add(session.id);
        try {
          const bytes = await read(req,isChat ? chunkBytes : maxInput);
          if (isChat) {
            const meta = {id:req.headers['x-upload-id'],conversationId:req.headers['x-conversation-id'],name:filename,
              size:Number(req.headers['x-upload-size']),offset:Number(req.headers['x-upload-offset'])};
            return json(res,chat.upload(requireSession(secret),meta,bytes),201);
          }
          const job = jobs.submit(requireSession(secret), {bytes, name:filename,
            kind:req.headers['x-paw-tool'], clientId:req.headers['x-task-id']});
          return json(res,job,201);
        } finally { uploads.delete(session.id); }
      }
      const body = await payload(req, path === '/api/chats/send' ? 65536 : 8192);
      requireSession(secret);
      if (path === '/api/chats') return json(res, chat.create(requireSession(secret)), 201);
      if (path === '/api/chats/uploads/discard') {
        check(validId(body.id),'附件编号无效。');
        chat.discardUpload(session,body.id);
        return json(res,{ok:true});
      }
      if (path === '/api/chats/send') return json(res, await chat.send(requireSession(secret), body), 201);
      if (path === '/api/chats/cancel') {
        check(validId(body.id), '记录编号无效。');
        chat.cancel(session.id, body.id);
        notify(session.id);
        return json(res, {ok: true});
      }
      // Keep filenames out of URLs and logs. Searching never notifies other clients.
      if (path === '/api/jobs/search') {
        check(same(session.sessionId,req.headers['x-paw-session']),expired,401);
        return json(res,jobs.list(session,body.before,body));
      }
      if (['/api/revoke','/api/cancel','/api/remove','/api/admin/revoke-invite','/api/admin/cancel'].includes(path)) {
        check(validId(body.id),'记录编号无效。');
      }
      if (['/api/admin/limits','/api/admin/network','/api/admin/disable','/api/admin/revoke','/api/admin/cancel','/api/admin/chat-cancel'].includes(path)) {
        check(validId(body.userId),'账号编号无效。');
      }
      if (path === '/api/logout') {
        accounts.revoke(session.id,session.sessionId);
        putCookie(res,name,'');
      } else if (path === '/api/revoke') {
        check(validId(body.id), '登录会话无效。');
        accounts.revoke(session.id,body.id);
        if (body.id === session.sessionId) putCookie(res,name,'');
      } else if (path === '/api/password') {
        await accounts.changePassword(session,body);
        putCookie(res,name,'');
      } else if (path === '/api/recovery-codes') {
        const result = await accounts.replaceCodes(session,body);
        notify(session.id);
        return json(res,result);
      } else if (path === '/api/cancel') {
        jobs.cancel(session.id,body.id);
      } else if (path === '/api/remove') {
        jobs.remove(session.id,body.id);
      } else if (owner && path === '/api/admin/invite') {
        const invite = accounts.invite();
        notify(session.id);
        return json(res,invite,201);
      } else if (owner && path === '/api/admin/revoke-invite') {
        accounts.revokeInvite(body.id);
      } else if (owner && path === '/api/admin/probe') {
        check(!jobs.admin().tasks.some(task => task.status === 'running'), '请等待正在处理的任务结束。', 409);
        return json(res,await probe());
      } else if (owner && path === '/api/admin/limits') {
        check(body.chat === undefined, '每日对话限制已取消。');
        accounts.limits(body.userId,body.daily,body.queue);
      } else if (owner && path === '/api/admin/network') {
        check(same(session.sessionId,req.headers['x-paw-session']),expired,401);
        accounts.setNetwork(body.userId,body.enabled);
        if (!body.enabled) chat.revokeNetwork(body.userId);
      } else if (owner && path === '/api/admin/disable') {
        accounts.disable(body.userId,body.disabled);
        if (body.disabled) {
          jobs.disable(body.userId);
          chat.disable(body.userId);
        }
      } else if (owner && path === '/api/admin/chat-cancel') {
        check(validId(body.id), '记录编号无效。');
        chat.cancel(body.userId, body.id);
      } else if (owner && path === '/api/admin/revoke') {
        check(validId(body.userId) && body.userId !== session.id, '请选择其他账号。');
        accounts.revokeAll(body.userId);
      } else if (owner && path === '/api/admin/cancel') {
        jobs.cancel(body.userId,body.id);
      } else missing();
      notify(path.startsWith('/api/admin/') && validId(body.userId) ? body.userId : session.id);
      return json(res,{ok:true});
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy();
      const known = error instanceof RequestError;
      json(res,{error:known ? error.message : '工作台暂时无法处理请求。'},known ? error.status : 500);
    }
  });
  const app = listener(false);
  app.once('listening',() => chat.wake());
  const tailnet = tailnetOrigin ? listener(true) : null;
  async function close() {
    if (closing) return;
    closing = true;
    clearInterval(heartbeat);
    for (const client of listeners) client.res.end();
    const done = Promise.all([app,tailnet].filter(server => server?.listening).map(server => {
      const stopped = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      return stopped;
    }));
    await jobs.close();
    await chat.close();
    await done;
    accounts.close();
  }
  return {app,tailnet,accounts,jobs,chat,probe,close};
}

// Older systemd installations predate the service.env entry in paw-private.
// Honor the operator's existing loopback proxy only. Never source the file.
export function loadMemberProxy(env, home) {
  if (!env.INVOCATION_ID || env.PAW_PORT !== '14311' || env.PAW_CODEX_PROXY !== undefined) return;
  const file = join(home,'.config','private-ai-workspace','service.env');
  if (!existsSync(file)) return;
  const proxy = parseEnv(readFileSync(file,'utf8')).PAW_CODEX_PROXY;
  if (!proxy) return;
  codexEnvironment({PAW_CODEX_PROXY:proxy});
  env.PAW_CODEX_PROXY = proxy;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.getuid?.() === 0) throw new Error('必须使用普通用户运行工作台。');
  process.umask(0o077);
  try { loadMemberProxy(process.env,homedir()); }
  catch { console.warn('未能加载 service.env 的本机 Codex 代理，请检查权限与格式。'); }
  const port = Number(process.env.PAW_PORT || 4311);
  check(Number.isInteger(port) && port > 0 && port <= 65535, '网页端口无效。');
  const workspace = createPrivateServer({tailnetOrigin:process.env.PAW_TAILNET_ORIGIN});
  if (workspace.tailnet) workspace.tailnet.listen(14312,'127.0.0.1');
  workspace.app.listen(port,'127.0.0.1',async () => {
    console.log('Private AI Workspace http://127.0.0.1:' + port);
    console.log((await workspace.probe()).message);
  });
  process.once('SIGINT',workspace.close);
  process.once('SIGTERM',workspace.close);
}
