import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {AppServer, agentText, failureReason} from './app-server.mjs';
import {ChatService, marker} from './service.mjs';
import {collectReplyFiles} from './assets.mjs';

const final = new Set(['completed', 'failed', 'interrupted']);

// This mode has its own database. Only conversations created in it may be resumed.
export class LocalService extends ChatService {
  constructor(store, config, connect = AppServer.connect) {
    super(store, null, config);
    this.connect = connect;
    this.catalog = [];
    this.root = path.join(store.root, 'workspaces');
    fs.mkdirSync(this.root, {recursive: true, mode: 0o700});
    for (const r of store.active()) {
      if (r.status === 'sent') store.update(r.id, {status: 'uncertain', error: '服务曾中断，等待核对。'});
    }
  }

  get modelList() { return this.catalog; }

  async refresh() {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        if (!this.client || this.client.closed) this.client = await this.connect({cwd: this.root});
        if (this.stopping) return this.client.close();
        if (!await this.client.account()) {
          // The CLI may sign in separately after this process started.
          await this.client.close();
          throw new Error('请在服务器上运行 codex login 并刷新。');
        }
        this.catalog = await this.client.models();
        if (!this.catalog.length) throw new Error('Codex 暂未返回可用模型。');
        this.connection = {ok: true, checkedAt: new Date().toISOString()};
      } catch (e) {
        this.catalog = [];
        this.connection = {ok: false, error: e.message};
        throw e;
      }
    })().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  submit(body) {
    if (body.notify) throw new Error('直连模式暂不支持邮件通知。');
    const c = this.store.conversation(body.conversationId);
    if (!c?.created_here || c.scope !== 'projectless') throw new Error('只能使用本地创建的对话。');
    return super.submit({...body, email: ''});
  }

  directory(c) {
    if (!c.created_here || c.scope !== 'projectless' || !/^local-[a-f0-9-]{36}$/.test(c.id)) {
      throw new Error('未知的本地对话。');
    }
    const cwd = path.join(this.root, c.id);
    if (!fs.existsSync(cwd)) fs.mkdirSync(cwd, {mode: 0o700});
    if (fs.lstatSync(cwd).isSymbolicLink() || !fs.statSync(cwd).isDirectory()) throw new Error('工作目录无效。');
    return fs.realpathSync(cwd);
  }

  prepare(r, cwd) {
    const {files, text} = r.payload;
    const names = [];
    if (files.length) {
      const folder = fs.mkdtempSync(path.join(cwd, 'input-'));
      for (const f of files) {
        const bytes = fs.readFileSync(f.path);
        if (bytes.length !== f.size || createHash('sha256').update(bytes).digest('hex') !== f.sha256) {
          throw new Error('附件已改变，停止转交。');
        }
        const dest = path.join(folder, (names.length + 1) + '-' + path.basename(f.name));
        fs.writeFileSync(dest, bytes, {flag: 'wx', mode: 0o600});
        names.push(path.relative(cwd, dest));
      }
    }
    return [marker(r.id), '请在当前目录处理任务，交付文件时使用 Markdown 相对路径链接。需要澄清请在回复中提问。',
      '附件路径：' + JSON.stringify(names), text].join('\n\n');
  }

  finish(r, cwd, {status, reply, turnId, error}) {
    this.store.update(r.id, {
      status, reply, turn_id: turnId, mail_status: 'skipped',
      assets: JSON.stringify(collectReplyFiles(this.store, r, reply, cwd)),
      error: status === 'failed' ? error || failureReason() : ''
    });
  }

  async execute(r) {
    const {model, effort} = r.payload;
    let attempted = false;
    let partial = '', lastWrite = 0;
    try {
      const c = this.store.conversation(r.conversation_id);
      const cwd = this.directory(c);
      const text = this.prepare(r, cwd);
      if (c.remote_id) {
        const existing = await this.client.read(c.remote_id);
        if (!['notLoaded', 'idle'].includes(existing.status.type)) throw new Error('对话仍在运行，请稍后再试。');
      }
      const thread = await this.client.thread({cwd, threadId: c.remote_id, model, writable: true});
      if (fs.realpathSync(thread.cwd) !== cwd || thread.status.type === 'active') throw new Error('对话目录或状态异常。');
      if (this.stopping || this.store.request(r.id).status !== 'pending') return;
      if (!c.remote_id) this.store.link(c.id, thread.id);
      this.store.update(r.id, {status: 'sending', started: new Date().toISOString()});
      attempted = true;
      const result = await this.client.run({
        threadId: thread.id, model, effort, text,
        onStart: turn_id => this.store.update(r.id, {status: 'sent', turn_id}),
        onUsage: tokens => this.store.recordUsage(c.id, tokens),
        onDelta: delta => {
          partial += delta;
          if (Date.now() - lastWrite >= 500) {
            lastWrite = Date.now();
            this.store.update(r.id, {reply: partial});
          }
        }
      });
      this.finish(r, cwd, result);
    } catch (e) {
      if (this.store.request(r.id).status !== 'cancelled') {
        this.store.update(r.id, {status: attempted ? 'uncertain' : 'failed', error: e.message, reply: partial});
      }
      if (this.client.closed) {
        this.connection = {ok: false, error: e.message};
        this.catalog = [];
      }
    }
  }

  async reconcile(id) {
    const r = this.store.request(id);
    if (r?.status !== 'uncertain') return;
    const c = this.store.conversation(r.conversation_id);
    const cwd = this.directory(c);
    if (!c.remote_id) return;
    if (!this.client || this.client.closed) await this.refresh();
    const t = await this.client.read(c.remote_id);
    if (fs.realpathSync(t.cwd) !== cwd) throw new Error('对话目录不匹配。');
    let cursor;
    const seen = new Set();
    do {
      const page = await this.client.turns(t.id, cursor);
      const match = page.data.find(turn => r.turn_id ? turn.id === r.turn_id :
        turn.items.some(i => i.type === 'userMessage' && i.content[0]?.text?.startsWith(marker(r.id) + '\n')));
      if (match) {
        if (final.has(match.status) && this.store.request(id).status === 'uncertain') {
          this.finish(r, cwd, {status: match.status, reply: agentText(match.items), turnId: match.id,
            error: failureReason(match.error)});
        }
        return;
      }
      cursor = page.nextCursor;
      if (seen.has(cursor)) return;
      seen.add(cursor);
    } while (cursor);
  }

  async tick() {
    if (this.ticking || this.stopping) return;
    this.ticking = true;
    try {
      const active = this.store.active();
      if (!active.length) return;
      if (!this.connection.ok || this.client.closed) await this.refresh();
      for (const r of active.filter(r => r.status === 'uncertain')) {
        try { await this.reconcile(r.id); } catch (e) { this.store.update(r.id, {error: e.message}); }
      }
      const next = this.store.active().find(r => r.status === 'pending');
      if (next && !this.stopping && !this.client.closed) await this.execute(next);
    } finally {
      this.ticking = false;
    }
  }

  async cancel(id) {
    const r = this.store.request(id);
    if (r?.status === 'pending') return this.store.update(id, {status: 'cancelled'});
    if (r?.status !== 'sent' || !r.turn_id) throw new Error('当前状态无法取消。');
    await this.client.interrupt(this.store.conversation(r.conversation_id).remote_id, r.turn_id);
  }

  close() {
    this.stopping = true;
    return this.client?.close();
  }
}
