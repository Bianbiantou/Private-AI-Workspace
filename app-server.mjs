import {spawn} from 'node:child_process';

const terminal = new Set(['completed', 'interrupted', 'failed']);
const maxLine = 32 * 1024 * 1024;

export function agentText(items) {
  const messages = items.filter(i => i.type === 'agentMessage');
  const final = messages.filter(i => i.phase === 'final_answer');
  return (final.length ? final : messages).map(i => i.text).join('\n\n');
}

// One stdio connection, one active turn. No automatic retries after a broken pipe.
export class AppServer {
  #pending = new Map();
  #next = 1;
  #active;
  #child;
  #closed;
  #buffer = '';

  constructor({command = 'codex', args = ['app-server', '--listen', 'stdio://'],
               cwd, rpcTimeout = 30000, turnTimeout = 600000} = {}) {
    if (process.getuid?.() === 0) throw new Error('请使用非 root 用户运行 Codex。');
    this.rpcTimeout = rpcTimeout;
    this.turnTimeout = turnTimeout;
    const child = this.#child = spawn(command, args, {
      cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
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
        capabilities: null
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
    this.#child.kill();
    return this.exited;
  }

  #write(message) {
    if (this.#closed) throw this.#closed;
    this.#child.stdin.write(JSON.stringify(message) + '\n');
  }

  #rpc(method, params) {
    return new Promise((resolve, reject) => {
      const id = this.#next++;
      this.#write({id, method, params});
      const timer = setTimeout(() => this.close(new Error(method + ' 响应超时，结果待核对。')), this.rpcTimeout);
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
      if (error) p.reject(new Error(p.method + ' 被拒绝 (' + error.code + ')'));
      else p.resolve(result);
      return;
    }
    if (params?.threadId && params.threadId === this.#active?.threadId) {
      this.#active.notify(method, params);
    }
  }

  async account() {
    const {account} = await this.#rpc('account/read', {refreshToken: false});
    return account?.type ?? null;
  }

  async models() {
    const models = [], seen = new Set();
    let cursor;
    do {
      const page = await this.#rpc('model/list', {cursor, limit: 50});
      for (const m of page.data) {
        if (!m.hidden && m.supportedReasoningEfforts.length) models.push({
          id: m.model, name: m.displayName, efforts: m.supportedReasoningEfforts.map(e => e.reasoningEffort),
          defaultEffort: m.defaultReasoningEffort, isDefault: m.isDefault
        });
      }
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw new Error('模型分页游标重复。');
      seen.add(cursor);
    } while (cursor);
    return models.sort((a,b) => Number(b.isDefault) - Number(a.isDefault));
  }

  async thread({cwd, threadId, model, writable = false}) {
    const params = {cwd, model, approvalPolicy: 'never', sandbox: writable ? 'workspace-write' : 'read-only'};
    const response = threadId
      ? await this.#rpc('thread/resume', {...params, threadId, excludeTurns: true})
      : await this.#rpc('thread/start', {...params, ephemeral: false});
    if (!response.thread?.id || (threadId && response.thread.id !== threadId)) throw new Error('Codex 对话编号不匹配。');
    if (response.sandbox?.type !== (writable ? 'workspaceWrite' : 'readOnly') || response.sandbox.networkAccess) {
      throw new Error('Codex 未采用要求的沙箱策略，已停止发送。');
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

  async run({threadId, text, model, effort, onStart, onDelta}) {
    if (this.#active) throw new Error('Codex 正在处理另一项任务。');
    const items = new Map(), early = [];
    const done = Promise.withResolvers();
    // The child can exit while turn/start itself is still pending.
    done.promise.catch(() => {});
    let turnId, timer, grace;
    const notify = (method, p) => {
      if (!['item/agentMessage/delta', 'item/completed', 'turn/completed'].includes(method)) return;
      if (!turnId) return early.push([method, p]);
      if ((p.turnId ?? p.turn?.id) !== turnId) return;
      if (method === 'item/agentMessage/delta') {
        const item = items.get(p.itemId) ?? {type: 'agentMessage', text: ''};
        item.text += p.delta;
        items.set(p.itemId, item);
        onDelta?.(p.delta);
      } else if (method === 'item/completed' && p.item.type === 'agentMessage') {
        items.set(p.item.id, p.item);
      } else if (method === 'turn/completed' && terminal.has(p.turn.status)) {
        for (const item of p.turn.items ?? []) if (item.type === 'agentMessage') items.set(item.id, item);
        done.resolve({turnId, status: p.turn.status, reply: agentText([...items.values()])});
      }
    };
    this.#active = {threadId, notify, reject: done.reject};
    try {
      const {turn} = await this.#rpc('turn/start', {
        threadId, input: [{type: 'text', text, text_elements: []}], model, effort
      });
      if (!turn?.id) throw new Error('Codex 未返回轮次编号。');
      turnId = turn.id;
      onStart?.(turnId);
      for (const [method, p] of early) notify(method, p);
      if (terminal.has(turn.status)) notify('turn/completed', {turn});
      timer = setTimeout(() => {
        grace = setTimeout(() => this.close(new Error('任务超时，中断结果待核对。')), 5000);
        this.interrupt(threadId, turnId).catch(e => this.close(e));
      }, this.turnTimeout);
      return await done.promise;
    } finally {
      this.#active = null;
      clearTimeout(timer);
      clearTimeout(grace);
    }
  }
}
