import {spawn} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {visibleModels} from './models.mjs';

const terminal = new Set(['completed', 'interrupted', 'failed']);
const maxLine = 32 * 1024 * 1024;

const publicProfile = 'paw-public';

// The proxy is part of the command sandbox. A plain network_access=true
// would also expose loopback, private services and the host's proxy.
export function publicNetworkConfig(cwd, env = process.env) {
  // Only chain to the operator's validated PAW proxy. The managed proxy
  // continues to enforce destination policy before forwarding requests.
  const upstream = Boolean(codexEnvironment(env).PAW_CODEX_PROXY);
  const nodeRoot = dirname(dirname(realpathSync(process.execPath)));
  const filesystem = {':minimal':'read',':workspace_roots':{'.':'write','.codex':'read','.agents':'read'}};
  // The per-user Debian install keeps Node/npm outside the system toolchain.
  if (nodeRoot.startsWith(join(homedir(),'.local','share','paw') + '/node-v')) filesystem[nodeRoot] = 'read';
  const network = {enabled:true, mode:'full', proxy_url:'http://127.0.0.1:0',
    enable_socks5:false, enable_socks5_udp:false, allow_local_binding:false, allow_upstream_proxy:upstream,
    dangerously_allow_non_loopback_proxy:false, dangerously_allow_all_unix_sockets:false,
    domains:{'*':'allow',localhost:'deny','**.localhost':'deny','**.local':'deny','**.ts.net':'deny'}};
  return {
    features:{network_proxy:true}, default_permissions:publicProfile,
    permissions:{[publicProfile]:{filesystem,network}},
    shell_environment_policy:{inherit:'none',set:{
      PATH:[dirname(realpathSync(process.execPath)),'/usr/local/bin','/usr/bin','/bin'].join(':'),
      HOME:cwd,TMPDIR:cwd,LANG:'C.UTF-8',npm_config_cache:join(cwd,'.npm-cache')
    }}
  };
}

// Only the server operator can opt in. No proxy URLs from browser requests.
export function codexEnvironment(env, managed = false) {
  const proxy = env.PAW_CODEX_PROXY;
  if (!proxy) return env;
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(proxy);
  if (!match || Number(match[1]) > 65535) throw new Error('PAW_CODEX_PROXY 仅接受 http://127.0.0.1:端口。');
  const local = 'localhost,127.0.0.1,::1';
  const result = {...env, HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy,
    NO_PROXY: local, no_proxy: local};
  if (managed) {
    delete result.ALL_PROXY;
    delete result.all_proxy;
  }
  return result;
}

// Free-form server messages can include URLs, account details or command output.
export function failureReason(error) {
  const info = error?.codexErrorInfo;
  const status = info?.httpConnectionFailed?.httpStatusCode ?? info?.responseStreamConnectionFailed?.httpStatusCode ??
    info?.responseStreamDisconnected?.httpStatusCode ?? info?.responseTooManyFailedAttempts?.httpStatusCode;
  if (info === 'unauthorized' || status === 401) return 'Codex 授权无效或已过期，请重新登录。';
  if (status === 403) return '上游服务拒绝访问（HTTP 403），请检查访问权限和网络环境。';
  if (info === 'usageLimitExceeded' || info === 'sessionBudgetExceeded') return 'Codex 用量已达上限。';
  if (info === 'rateLimitExceeded' || status === 429) return '请求受到频率限制，请稍后再试。';
  if (info === 'modelNotFound') return '所选模型不可用，请更换模型。';
  if (info === 'contextWindowExceeded') return '对话内容超出上下文上限，请新建对话。';
  if (info === 'sandboxError') return 'Codex 沙箱执行失败，请检查服务器环境。';
  if (info === 'serverOverloaded' || (Number.isInteger(status) && status >= 500 && status < 600)) return '上游服务暂时不可用。';
  if (info?.httpConnectionFailed || info?.responseStreamConnectionFailed || info?.responseStreamDisconnected ||
      info?.responseTooManyFailedAttempts) return 'Codex 网络连接失败或中断。';
  return 'Codex 执行失败，请在服务器上检查运行状态。';
}

export function agentText(items) {
  const messages = items.filter(i => i.type === 'agentMessage');
  const final = messages.filter(i => i.phase === 'final_answer');
  return (final.length ? final : messages).map(i => i.text).join('\n\n');
}

// Member chat shares one Codex login. These overrides apply only to that thread.
export const chatInstruction = '这是受邀请成员的文字对话。只回复文字。不要调用工具，不要读取或修改任何文件，不要执行命令，不要访问网络。';
export const chatConfig = Object.freeze({
  mcp_servers: {},
  tools: Object.freeze({
    disable_defaults: true,
    shell: Object.freeze({enabled: false}),
    filesystem: Object.freeze({enabled: false}),
    javascript: Object.freeze({enabled: false}),
    agents: Object.freeze({enabled: false}),
    agent_jobs: Object.freeze({enabled: false}),
    planning: Object.freeze({enabled: false}),
    user_input: Object.freeze({enabled: false}),
    web_search: Object.freeze({enabled: false}),
    image_generation: Object.freeze({enabled: false}),
    document_generation: Object.freeze({enabled: false})
  })
});

// One stdio connection, one active turn. No automatic retries after a broken pipe.
export class AppServer {
  #pending = new Map();
  #next = 1;
  #active;
  #child;
  #closed;
  #networkAccess;
  #buffer = '';

  constructor({command = process.env.CODEX_APP_RUNTIME_CLI_PATH || 'codex', args = ['app-server', '--listen', 'stdio://'],
               cwd, rpcTimeout = 30000, networkAccess = false} = {}) {
    if (process.getuid?.() === 0) throw new Error('请使用非 root 用户运行 Codex。');
    this.#networkAccess = networkAccess === true;
    this.rpcTimeout = rpcTimeout;
    const child = this.#child = spawn(command, args, {
      cwd, env: codexEnvironment(process.env,this.#networkAccess), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      detached: this.#networkAccess && process.platform === 'linux'
    });
    this.exited = new Promise(resolve => child.once('close', resolve));
    const broken = () => this.close(new Error('Codex 连接中断，执行结果待核对。'));
    child.once('error', e => this.close(new Error('无法启动 Codex：' + e.code)));
    child.once('close', broken);
    child.stdin.on('error', broken);
    child.stdout.on('error', broken);
    child.stdout.on('end', broken);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      this.#buffer += chunk;
      try {
        let end;
        while (!this.#closed && (end = this.#buffer.indexOf('\n')) >= 0) {
          if (end > maxLine) throw new Error();
          const line = this.#buffer.slice(0, end).trim();
          this.#buffer = this.#buffer.slice(end + 1);
          if (line) this.#receive(JSON.parse(line));
        }
        if (this.#buffer.length > maxLine) throw new Error();
      } catch {
        this.close(new Error('Codex 返回无效或过大的 JSONL 消息。'));
      }
    });
  }

  static async connect(options) {
    const client = new AppServer(options);
    try {
      await client.#rpc('initialize', {
        clientInfo: {name: 'private_ai_workspace', title: 'Private AI Workspace', version: '0.1.0'},
        capabilities: client.#networkAccess ? {experimentalApi:true} : null
      });
      client.#write({method: 'initialized', params: {}});
      return client;
    } catch (e) {
      client.close();
      throw e;
    }
  }

  get closed() { return Boolean(this.#closed); }

  close(error = new Error('Codex 连接已关闭。')) {
    if (this.#closed) return this.exited;
    this.#closed = error;
    for (const p of this.#pending.values()) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    this.#pending.clear();
    this.#active?.reject(error);
    this.#child.stdin.destroy();
    if (this.#networkAccess && process.platform === 'linux' && this.#child.pid && this.#child.exitCode === null) {
      // The npm launcher and its proxy must also stop on revocation.
      try { process.kill(-this.#child.pid,'SIGTERM'); } catch { /* already exited */ }
    }
    this.#child.kill();
    return this.exited;
  }

  #write(message) {
    if (this.#closed) throw this.#closed;
    this.#child.stdin.write(JSON.stringify(message) + '\n');
  }

  #rpc(method, params, optionalTimeout) {
    return new Promise((resolve, reject) => {
      const id = this.#next++;
      this.#write({id, method, params});
      const timer = setTimeout(() => {
        // Optional telemetry must never tear down an active conversation.
        if (!optionalTimeout) return this.close(new Error(method + ' 响应超时，结果待核对。'));
        this.#pending.delete(id);
        reject(new Error(method + ' 响应超时'));
      }, optionalTimeout ?? this.rpcTimeout);
      this.#pending.set(id, {resolve, reject, timer, method});
    });
  }

  #receive({id, method, params, error, result}) {
    if (id != null && method) {
      // Never approve a server-initiated action or supply account credentials.
      if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method)) {
        return this.#write({id, result: {decision: 'decline'}});
      }
      if (method === 'item/permissions/requestApproval') {
        return this.#write({id, result: {permissions: {}, scope: 'turn'}});
      }
      return this.#write({id, error: {code: -32601, message: 'Unsupported server request'}});
    }
    if (id != null) {
      const p = this.#pending.get(id);
      if (!p) return;
      clearTimeout(p.timer);
      this.#pending.delete(id);
      if (error) {
        const rpcCode = Number.isInteger(error.code) ? error.code : null;
        p.reject(Object.assign(new Error(p.method + ' 被拒绝 (' + rpcCode + ')'),{rpcCode}));
      } else p.resolve(result);
      return;
    }
    if (method === 'account/rateLimits/updated') this.#active?.onLimits?.(params);
    if (params?.threadId && params.threadId === this.#active?.threadId) {
      this.#active.notify(method, params);
    }
  }

  rateLimits() {
    return this.#rpc('account/rateLimits/read', {excludeResetCreditDetails:true}, Math.min(5000,this.rpcTimeout));
  }

  async account({statusOnly = false} = {}) {
    if (statusOnly) {
      // Member chat only needs the login method. Avoid the network-dependent
      // account profile lookup and never request credentials.
      try {
        const {authMethod} = await this.#rpc('getAuthStatus', {includeToken: false, refreshToken: false});
        return authMethod ?? null;
      } catch (error) {
        if (error.rpcCode !== -32601) throw error;
      }
    }
    const {account} = await this.#rpc('account/read', {refreshToken: false});
    return account?.type ?? null;
  }

  async models() {
    const models = [], seen = new Set();
    let cursor;
    do {
      const page = await this.#rpc('model/list', {cursor, limit: 50, includeHidden: true});
      for (const m of page.data) {
        models.push({
          id: m.model, name: m.displayName, hidden: m.hidden,
          efforts: m.supportedReasoningEfforts?.map(e => e.reasoningEffort),
          defaultEffort: m.defaultReasoningEffort, isDefault: m.isDefault
        });
      }
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw new Error('模型分页游标重复。');
      seen.add(cursor);
    } while (cursor);
    return visibleModels(models.sort((a,b) => Number(b.isDefault) - Number(a.isDefault)));
  }

  async thread({cwd, threadId, model, writable = false, chat = false, networkAccess = false}) {
    if (chat && writable) throw new Error('成员对话不能写入工作区。');
    if (networkAccess !== this.#networkAccess || (networkAccess && !writable)) throw new Error('Codex 联网权限不匹配。');
    const params = {cwd, model, approvalPolicy: 'never', sandbox: writable ? 'workspace-write' : 'read-only'};
    if (networkAccess) {
      delete params.sandbox;
      params.permissions = publicProfile;
      params.runtimeWorkspaceRoots = [cwd];
      params.config = publicNetworkConfig(cwd);
    }
    if (chat) Object.assign(params, {config: chatConfig, developerInstructions: chatInstruction});
    const response = threadId
      ? await this.#rpc('thread/resume', {...params, threadId, excludeTurns: true})
      : await this.#rpc('thread/start', {...params, ephemeral: false});
    if (!response.thread?.id || (threadId && response.thread.id !== threadId)) throw new Error('Codex 对话编号不匹配。');
    if (response.sandbox?.type !== (writable ? 'workspaceWrite' : 'readOnly') || response.sandbox.networkAccess !== networkAccess ||
        (networkAccess && (response.activePermissionProfile?.id !== publicProfile || response.approvalPolicy !== 'never' ||
          response.runtimeWorkspaceRoots?.length !== 1 || response.runtimeWorkspaceRoots[0] !== cwd))) {
      const error = new Error('Codex 未采用要求的沙箱策略，已停止发送。');
      error.code = !networkAccess ? 'offline' : response.activePermissionProfile?.id !== publicProfile ? 'profile' :
        response.sandbox?.type !== 'workspaceWrite' ? 'workspace' : response.sandbox?.networkAccess !== true ? 'permission' : 'roots';
      throw error;
    }
    return response.thread;
  }

  async read(threadId) {
    const {thread} = await this.#rpc('thread/read', {threadId, includeTurns: false});
    if (thread.id !== threadId) throw new Error('Codex 对话编号不匹配。');
    return thread;
  }

  turns(threadId, cursor) {
    return this.#rpc('thread/turns/list', {threadId, cursor, limit: 10, sortDirection: 'desc', itemsView: 'full'});
  }

  interrupt(threadId, turnId) {
    return this.#rpc('turn/interrupt', {threadId, turnId});
  }

  async run({threadId, text, localImages = [], model, effort, onStart, onDelta, onUsage, onItem, onLimits}) {
    if (this.#active) throw new Error('Codex 正在处理另一项任务。');
    const items = new Map(), early = [];
    const done = Promise.withResolvers();
    // The child can exit while turn/start itself is still pending.
    done.promise.catch(() => {});
    let turnId;
    const notify = (method, p) => {
      if (!['item/started', 'item/agentMessage/delta', 'item/completed', 'turn/completed', 'thread/tokenUsage/updated'].includes(method)) return;
      if (!turnId) return early.push([method, p]);
      if ((p.turnId ?? p.turn?.id) !== turnId) return;
      if ((method === 'item/started' || method === 'item/completed') && p.item) onItem?.(p.item);
      if (method === 'item/started') return;
      if (method === 'thread/tokenUsage/updated') {
        const total = p.tokenUsage?.total?.totalTokens;
        if (Number.isSafeInteger(total) && total >= 0) onUsage?.(total);
      } else if (method === 'item/agentMessage/delta') {
        const item = items.get(p.itemId) ?? {type: 'agentMessage', text: ''};
        item.text += p.delta;
        items.set(p.itemId, item);
        onDelta?.(p.delta);
      } else if (method === 'item/completed' && p.item.type === 'agentMessage') {
        items.set(p.item.id, p.item);
      } else if (method === 'turn/completed' && terminal.has(p.turn.status)) {
        for (const item of p.turn.items ?? []) {
          if (item.type === 'agentMessage') items.set(item.id, item);
          else onItem?.(item);
        }
        const result = {turnId, status: p.turn.status, reply: agentText([...items.values()])};
        if (p.turn.status === 'failed') result.error = failureReason(p.turn.error);
        done.resolve(result);
      }
    };
    this.#active = {threadId, notify, onLimits, reject: done.reject};
    try {
      const {turn} = await this.#rpc('turn/start', {
        threadId, input: [{type: 'text', text, text_elements: []},
          ...localImages.map(path => ({type:'localImage',path}))], model, effort
      });
      if (!turn?.id) throw new Error('Codex 未返回轮次编号。');
      turnId = turn.id;
      onStart?.(turnId);
      for (const [method, p] of early) notify(method, p);
      if (terminal.has(turn.status)) notify('turn/completed', {turn});
      // The RPC deadline covers turn/start only. Wait for Codex to finish or confirm a manual stop.
      return await done.promise;
    } finally {
      this.#active = null;
    }
  }
}
