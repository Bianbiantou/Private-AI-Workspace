import {mkdirSync, lstatSync, realpathSync} from 'node:fs';
import {join, sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {check, RequestError} from './identity.mjs';
import {validId} from './jobs.mjs';
import {AppServer} from './app-server.mjs';

const day = 86400000;
const dailyDefault = 40;
const queueDefault = 2;
const catalogLifetime = 60_000;
const open = "status IN ('queued','running')";

export function memberPrompt(text) {
  return '请在当前目录处理任务，交付文件时使用 Markdown 相对路径链接。需要澄清请在回复中提问。\n\n' + text;
}

export function connectMemberCodex(options = {}) {
  return AppServer.connect(options);
}

function clip(text) {
  return typeof text === 'string' ? text.slice(0, 200000) : '';
}

function titleFrom(text) {
  const line = text.trim().split(/\s+/).join(' ').slice(0, 32);
  return line || '新对话';
}

function samePath(left, right) {
  const norm = value => process.platform === 'win32' ? value.toLowerCase() : value;
  return norm(left) === norm(right);
}

function inside(root, target) {
  const norm = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const base = norm(root.endsWith(sep) ? root : root + sep);
  return norm(target).startsWith(base);
}

export function safeCause(error) {
  const message = String(error?.message || '');
  if (/^(?:getAuthStatus|account\/read) (被拒绝|响应超时)/.test(message)) return '无法读取 Codex 登录状态，请检查服务器网络和登录状态。';
  if (/^model\/list (被拒绝|响应超时)/.test(message)) return '无法获取 Codex 模型列表，请检查服务器网络后重试。';
  if (/^initialize (被拒绝|响应超时)/.test(message)) return 'Codex 启动握手失败，请检查服务器上的 Codex 服务。';
  if (/^thread\/(start|resume) 被拒绝/.test(message)) return 'Codex 无法打开对话，请检查模型和工作区设置。';
  if (/^turn\/start 被拒绝/.test(message)) return 'Codex 拒绝了本次请求，请检查模型和思考强度。';
  if (/^(Codex |无法启动 Codex|请在服务器上运行 codex|对话目录|对话仍在运行|成员对话不能写入)/.test(message)) return message;
  if (/(响应超时|被拒绝|连接中断|无效或过大|无法启动)/.test(message)) return 'Codex 连接中断，请稍后再试。';
  return '对话没有完成，请稍后再试。';
}

// 成员共用管理员的 Codex 登录。每个对话使用与个人版相同的可写工作区，目录按成员隔离。
export class MemberChat {
  #worker;
  #catalogExpires = 0;
  #retryAfter = 0;
  #notifyConnection = false;
  #wakePending = false;
  #active;
  #stopping = false;
  #cancelRequested = new Set();
  constructor(root, {accounts, connect = connectMemberCodex, changed = () => {}, now = Date.now}) {
    this.accounts = accounts;
    this.connect = connect;
    this.changed = changed;
    this.now = now;
    this.catalog = [];
    this.connection = {ok: false, error: '正在连接 Codex。'};
    this.workspaces = join(root, 'chat-workspaces');
    mkdirSync(this.workspaces, {recursive: true, mode: 0o700});
    if (lstatSync(this.workspaces).isSymbolicLink()) throw new Error('对话目录无效。');
    this.workspaceRoot = realpathSync(this.workspaces);
    this.lock = new DatabaseSync(join(root, 'chat.lock.sqlite'));
    try {
      this.lock.exec('BEGIN EXCLUSIVE');
      this.db = new DatabaseSync(join(root, 'chats.sqlite'));
      this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS conversations (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL, remote_id TEXT,
          created INTEGER NOT NULL, updated INTEGER NOT NULL,
          tokens INTEGER NOT NULL DEFAULT 0, spent INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS conversations_user ON conversations(user_id, updated);
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
          client_id TEXT NOT NULL, status TEXT NOT NULL, text TEXT NOT NULL, reply TEXT NOT NULL DEFAULT '',
          model TEXT NOT NULL, effort TEXT NOT NULL, error TEXT NOT NULL DEFAULT '', turn_id TEXT,
          created INTEGER NOT NULL, started INTEGER, ended INTEGER,
          UNIQUE(user_id, client_id)
        );
        CREATE INDEX IF NOT EXISTS messages_conversation ON messages(conversation_id, created);
        CREATE TABLE IF NOT EXISTS chat_limits (user_id TEXT PRIMARY KEY, daily_limit INTEGER NOT NULL);
      `);
      this.db.prepare(`UPDATE messages SET status='interrupted', ended=?, error='服务已中断，请再发送一次。' WHERE status='running'`).run(now());
    } catch (error) {
      this.db?.close();
      this.lock.close();
      throw new Error('无法独占对话数据库，请检查目录和运行中的实例。', {cause: error});
    }
  }
  #transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  #dayStart() {
    return Math.floor((this.now() + day / 3) / day) * day - day / 3;
  }
  #publicConversation(row) {
    return {id: row.id, title: row.title, created: row.created, updated: row.updated};
  }
  #publicMessage(row) {
    return {
      id: row.id, conversationId: row.conversation_id, status: row.status, text: row.text,
      reply: row.reply, model: row.model, effort: row.effort, error: row.error,
      created: row.created, ended: row.ended
    };
  }
  #directory(userId, conversationId) {
    if (!validId(userId) || !validId(conversationId)) throw new Error('对话目录无效。');
    const cwd = join(this.workspaceRoot, userId, conversationId);
    mkdirSync(cwd, {recursive: true, mode: 0o700});
    if (lstatSync(cwd).isSymbolicLink()) throw new Error('对话目录无效。');
    const real = realpathSync(cwd);
    if (!samePath(real, cwd) || !inside(this.workspaceRoot, real)) throw new Error('对话目录无效。');
    return real;
  }
  #dropThread(conversationId) {
    this.db.prepare('UPDATE conversations SET spent=spent+tokens, tokens=0, remote_id=NULL, updated=? WHERE id=?')
      .run(this.now(), conversationId);
  }
  #finish(id, status, error, reply = '') {
    this.db.prepare(`UPDATE messages SET status=?, error=?, reply=?, ended=? WHERE id=? AND status IN ('queued','running')`)
      .run(status, error, clip(reply), this.now(), id);
  }
  #stopActive(messageId) {
    const active = this.#active;
    if (!active || active.id !== messageId) return;
    this.#cancelRequested.add(messageId);
    const stop = active.turnId
      ? this.client.interrupt(active.threadId, active.turnId).catch(() => this.client.close())
      : this.client.close();
    void Promise.resolve(stop).catch(() => {});
  }
  quota(user) {
    const start = this.#dayStart();
    const counts = this.db.prepare(`SELECT count(*) AS today,
      count(*) FILTER (WHERE ${open}) AS pending FROM messages WHERE user_id=? AND created>=?`).get(user.id, start);
    const pending = this.db.prepare(`SELECT count(*) AS pending FROM messages WHERE user_id=? AND ${open}`).get(user.id).pending;
    const {tokens} = this.db.prepare('SELECT coalesce(sum(spent + tokens),0) AS tokens FROM conversations WHERE user_id=?').get(user.id);
    const saved = this.db.prepare('SELECT daily_limit FROM chat_limits WHERE user_id=?').get(user.id);
    return {today: counts.today, pending, daily: saved?.daily_limit ?? dailyDefault, queue: queueDefault, tokens};
  }
  limit(userId, daily) {
    check(Number.isInteger(daily) && daily >= 1 && daily <= 500, '每日对话额度需在 1 至 500 之间。');
    check(this.accounts.users().some(user => user.id === userId), '账号不存在。', 404);
    this.db.prepare(`INSERT INTO chat_limits(user_id, daily_limit) VALUES(?,?)
      ON CONFLICT(user_id) DO UPDATE SET daily_limit=excluded.daily_limit`).run(userId, daily);
  }
  recent() {
    return this.db.prepare(`SELECT id, user_id AS userId, status, model, created, started, ended
      FROM messages ORDER BY rowid DESC LIMIT 30`).all();
  }
  async #checkConnection() {
    // Retry only the initial handshake and read-only calls. A failed turn
    // may already be running, so never replay a thread or message here.
    for (let attempt = 0; ; attempt++) {
      if (this.#stopping) throw new Error('服务正在关闭。');
      try {
        if (!this.client || this.client.closed) this.client = await this.connect({cwd: this.workspaceRoot});
        if (this.#stopping) {
          await this.client.close();
          throw new Error('服务正在关闭。');
        }
        if (!await this.client.account({statusOnly:true})) {
          await this.client.close();
          throw new Error('请在服务器上运行 codex login 并刷新。');
        }
        const catalog = await this.client.models();
        if (!catalog.length) throw new Error('Codex 暂未返回可用模型。');
        return catalog;
      } catch (error) {
        const temporary = /^(?:(?:getAuthStatus|account\/read|model\/list) 被拒绝 \(-32603\)|Codex 连接中断)/.test(error.message);
        if (this.#stopping || !temporary || attempt >= 2) throw error;
        await delay(250 * (attempt + 1));
      }
    }
  }
  async refresh() {
    if (this.#active) return;
    if (this.refreshing) return this.refreshing;
    if (this.connection.ok && !this.client?.closed && this.now() < this.#catalogExpires) return;
    this.refreshing = (async () => {
      try {
        this.catalog = await this.#checkConnection();
        this.#catalogExpires = this.now() + catalogLifetime;
        this.#retryAfter = 0;
        this.connection = {ok: true};
      } catch (error) {
        this.catalog = [];
        this.#retryAfter = this.now() + 30_000;
        this.connection = {ok: false, error: safeCause(error)};
        throw error;
      }
    })().finally(() => {
      this.refreshing = null;
      if (this.#notifyConnection && !this.#stopping) {
        this.#notifyConnection = false;
        this.changed();
      }
    });
    return this.refreshing;
  }
  async overview(user, reconnect = false) {
    // A remote account check can take tens of seconds. Keep local history
    // available while all tabs share the same in-flight check.
    if (reconnect || this.now() >= this.#retryAfter) {
      let timer;
      await Promise.race([
        this.refresh().catch(() => {}),
        new Promise(resolve => { timer = setTimeout(resolve, 1200); })
      ]);
      clearTimeout(timer);
    }
    const conversations = this.db.prepare(`SELECT id,title,created,updated FROM conversations
      WHERE user_id=? ORDER BY updated DESC, rowid DESC LIMIT 40`).all(user.id).map(row => this.#publicConversation(row));
    const checking = this.refreshing && (!this.connection.ok || this.client?.closed);
    if (checking) this.#notifyConnection = true;
    return {conversations, models: checking ? [] : this.catalog,
      connection: checking ? {ok:false, checking:true} : this.connection, quota: this.quota(user)};
  }
  history(user, id) {
    if (!validId(id)) throw new RequestError(404, '对话不存在。');
    const conversation = this.db.prepare('SELECT id,title,created,updated FROM conversations WHERE id=? AND user_id=?').get(id, user.id);
    check(conversation, '对话不存在。', 404);
    const total = this.db.prepare('SELECT count(*) AS n FROM messages WHERE conversation_id=? AND user_id=?').get(id, user.id).n;
    const messages = this.db.prepare(`SELECT id,conversation_id,status,text,reply,model,effort,error,created,ended
      FROM messages WHERE conversation_id=? AND user_id=? ORDER BY rowid DESC LIMIT 200`).all(id, user.id)
      .reverse().map(row => this.#publicMessage(row));
    return {conversation: this.#publicConversation(conversation), messages, truncated: total > messages.length, quota: this.quota(user)};
  }
  create(user) {
    const id = randomUUID(), now = this.now();
    this.db.prepare('INSERT INTO conversations(id,user_id,title,created,updated,tokens,spent) VALUES(?,?,?,?,?,0,0)')
      .run(id, user.id, '新对话', now, now);
    this.changed(user.id);
    return this.#publicConversation(this.db.prepare('SELECT id,title,created,updated FROM conversations WHERE id=?').get(id));
  }
  async send(user, {id, conversationId, text, model, effort}) {
    check(validId(id) && validId(conversationId), '记录编号无效。');
    check(typeof text === 'string' && text.trim() && text.length <= 12000, '请输入 1 至 12000 字的消息。');
    check(typeof model === 'string' && model.length <= 100 && typeof effort === 'string' && effort.length <= 40, '请选择模型和推理强度。');
    try { await this.refresh(); }
    catch (error) { throw new RequestError(503, safeCause(error)); }
    check(this.connection.ok, this.connection.error || 'Codex 尚未连接。', 503);
    const selected = this.catalog.find(item => item.id === model);
    check(selected?.efforts.includes(effort), '模型不支持所选推理强度。');
    const message = this.#transaction(() => {
      const conversation = this.db.prepare('SELECT id,title FROM conversations WHERE id=? AND user_id=?').get(conversationId, user.id);
      check(conversation, '对话不存在。', 404);
      const previous = this.db.prepare('SELECT * FROM messages WHERE user_id=? AND client_id=?').get(user.id, id);
      if (previous) {
        check(previous.conversation_id === conversationId && previous.text === text &&
          previous.model === model && previous.effort === effort, '此编号已用于另一条消息。', 409);
        return previous;
      }
      const quota = this.quota(user);
      check(quota.today < quota.daily, '今日对话额度已用完。', 429);
      check(quota.pending < quota.queue, '还有未完成的对话，请等待回复后再发送。', 429);
      const now = this.now();
      const prior = this.db.prepare('SELECT count(*) AS n FROM messages WHERE conversation_id=?').get(conversationId).n;
      this.db.prepare(`INSERT INTO messages(id,user_id,conversation_id,client_id,status,text,model,effort,created)
        VALUES(?,?,?,?,'queued',?,?,?,?)`).run(randomUUID(), user.id, conversationId, id, text, model, effort, now);
      this.db.prepare('UPDATE conversations SET title=?, updated=? WHERE id=?')
        .run(!prior && conversation.title === '新对话' ? titleFrom(text) : conversation.title, now, conversationId);
      return this.db.prepare('SELECT * FROM messages WHERE user_id=? AND client_id=?').get(user.id, id);
    });
    this.changed(user.id);
    this.wake();
    return this.#publicMessage(message);
  }
  cancel(userId, id) {
    const row = this.db.prepare('SELECT status FROM messages WHERE user_id=? AND id=?').get(userId, id);
    check(row, '消息不存在。', 404);
    if (row.status === 'queued') {
      this.#finish(id, 'cancelled', '已取消。');
      this.changed(userId);
      return;
    }
    check(row.status === 'running', '这条消息已经结束。', 409);
    this.#stopActive(id);
  }
  disable(userId) {
    this.db.prepare(`UPDATE messages SET status='cancelled', ended=?, error='账号已停用。' WHERE user_id=? AND status='queued'`).run(this.now(), userId);
    if (this.#active?.userId === userId) this.#stopActive(this.#active.id);
    this.changed(userId);
  }
  async #execute(row) {
    const user = this.accounts.users().find(item => item.id === row.user_id);
    if (!user || user.disabled) return this.disable(row.user_id);
    if (!this.db.prepare(`UPDATE messages SET status='running', started=?, error='' WHERE id=? AND status='queued'`).run(this.now(), row.id).changes) return;
    this.changed(row.user_id);
    let partial = '', lastWrite = 0, conversation;
    try {
      conversation = this.db.prepare('SELECT * FROM conversations WHERE id=? AND user_id=?').get(row.conversation_id, row.user_id);
      if (this.#stopping) throw new Error('服务正在关闭。');
      await this.refresh();
      const cwd = this.#directory(row.user_id, row.conversation_id);
      let remoteId = conversation.remote_id;
      if (remoteId) {
        try {
          const existing = await this.client.read(remoteId);
          if (!['notLoaded', 'idle'].includes(existing.status?.type)) {
            this.#dropThread(conversation.id);
            remoteId = null;
          }
        } catch {
          this.#dropThread(conversation.id);
          remoteId = null;
        }
      }
      if (this.db.prepare('SELECT status FROM messages WHERE id=?').get(row.id).status !== 'running') return;
      const thread = await this.client.thread({cwd, model: row.model, writable: true, ...(remoteId && {threadId: remoteId})});
      if (!thread?.cwd || !samePath(realpathSync(thread.cwd), cwd)) throw new Error('对话目录不匹配。');
      if (!remoteId) this.db.prepare('UPDATE conversations SET remote_id=? WHERE id=?').run(thread.id, conversation.id);
      this.#active = {id: row.id, userId: row.user_id, threadId: thread.id, turnId: ''};
      const result = await this.client.run({
        threadId: thread.id, text: memberPrompt(row.text), model: row.model, effort: row.effort,
        onStart: turnId => {
          if (this.#active?.id === row.id) this.#active.turnId = turnId;
          this.db.prepare('UPDATE messages SET turn_id=? WHERE id=?').run(turnId, row.id);
        },
        onUsage: total => {
          if (Number.isSafeInteger(total) && total >= 0) {
            this.db.prepare('UPDATE conversations SET tokens=? WHERE id=? AND tokens<?').run(total, conversation.id, total);
          }
        },
        onDelta: delta => {
          if (typeof delta !== 'string') return;
          partial = clip(partial + delta);
          if (Date.now() - lastWrite < 500) return;
          lastWrite = Date.now();
          this.db.prepare(`UPDATE messages SET reply=? WHERE id=? AND status='running'`).run(partial, row.id);
          this.changed(row.user_id);
        }
      });
      if (this.db.prepare('SELECT status FROM messages WHERE id=?').get(row.id).status !== 'running') return;
      const cancelled = this.#cancelRequested.has(row.id) || this.#stopping;
      const status = cancelled ? 'interrupted' : result.status === 'completed' ? 'completed' :
        result.status === 'interrupted' ? 'interrupted' : 'failed';
      const reply = status === 'failed' ? '' : clip(result.reply || partial);
      const error = status === 'completed' ? '' : status === 'interrupted' ? '已停止。' : (result.error || '对话没有完成，请稍后再试。');
      this.#finish(row.id, status, error, reply);
    } catch (error) {
      const status = this.db.prepare('SELECT status FROM messages WHERE id=?').get(row.id)?.status;
      if (status === 'running' || status === 'queued') {
        const cancelled = this.#stopping || this.#cancelRequested.has(row.id);
        this.#finish(row.id, cancelled ? 'interrupted' : 'failed', cancelled ? '已停止。' : safeCause(error), cancelled ? partial : '');
      }
      if (this.client?.closed) {
        this.catalog = [];
        this.connection = {ok: false, error: safeCause(error)};
      }
    } finally {
      this.#cancelRequested.delete(row.id);
      if (this.#active?.id === row.id) this.#active = null;
      this.changed(row.user_id);
    }
  }
  wake() {
    if (this.#stopping) return;
    if (this.#worker) {
      this.#wakePending = true;
      return;
    }
    this.#worker = this.#drain().catch(error => {
      this.connection = {ok: false, error: safeCause(error)};
    }).finally(() => {
      this.#worker = null;
      if (this.#wakePending) {
        this.#wakePending = false;
        this.wake();
      }
    });
  }
  async #drain() {
    while (!this.#stopping) {
      const row = this.db.prepare(`SELECT * FROM messages WHERE status='queued' ORDER BY rowid LIMIT 1`).get();
      if (!row) return;
      await this.#execute(row);
    }
  }
  async idle() { while (this.#worker) await this.#worker; }
  async close() {
    this.#stopping = true;
    try { await this.client?.close(); } catch { /* 连接已经结束。 */ }
    await this.idle();
    this.db.close();
    this.lock.close();
  }
}
