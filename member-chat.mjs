import {mkdirSync, lstatSync, realpathSync} from 'node:fs';
import {join, sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {check, RequestError} from './identity.mjs';
import {validId} from './jobs.mjs';
import {AppServer} from './app-server.mjs';
import {codexWindows, LimitSampler, migrateChat, todayStart, usageReport, weeklyChange} from './chat-usage.mjs';
import {generatedImage, imageHistory, imagePrompt, ratios} from './chat-images.mjs';
import {chatFile, initChatFiles, maxReplyBytes, snapshotLinks} from './chat-files.mjs';
import {appendInput, attachMetadata, checkInputIds, expireInputs, initInputs, inputDownload, linkInputs, stageInputs} from './chat-inputs.mjs';

const concurrency = 3;
const waitingPerUser = 2;
const catalogLifetime = 60_000;
const open = "status IN ('queued','running')";

export function memberPrompt(text) {
  return '请在当前目录处理任务。写文章等文字任务默认在回复中给出完整正文，除非用户指定只交付文件。交付文件时使用 Markdown 相对路径链接。需要澄清请在回复中提问。\n\n' + text;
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

// One connection for catalog/account reads. Each running conversation owns
// its own App Server so interrupts, streams and network permissions stay local.
export class MemberChat {
  #limits = new LimitSampler();
  #active = new Map();
  #catalogExpires = 0;
  #retryAfter = 0;
  #notifyConnection = false;
  #stopping = false;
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
    this.workspaceRoot = realpathSync.native(this.workspaces);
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
        CREATE INDEX IF NOT EXISTS messages_waiting ON messages(status) WHERE status='queued';
      `);
      this.#transaction(() => {
        migrateChat(this.db);
        initChatFiles(this.db);
        initInputs(this.db);
      });
      this.expireUploads();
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
  #publicConversation(row) {
    return {id: row.id, title: row.title, created: row.created, updated: row.updated};
  }
  #publicMessage(row) {
    return {
      id: row.id, conversationId: row.conversation_id, status: row.status, text: row.text,
      reply: row.reply, model: row.model, effort: row.effort, error: row.error,
      created: row.created, ended: row.ended, tokens: row.tokens, weekDelta: row.week_delta,
      imageRatio: row.image_ratio, hasImage: Boolean(row.has_image),
      assets: row.assets ? JSON.parse(row.assets) : {}, attachments: row.attachments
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
    const active = this.#active.get(messageId);
    if (!active || active.cancelled) return;
    active.cancelled = true;
    const {client,threadId,turnId,networkAccess} = active;
    if (!client) return;
    const stop = turnId && !networkAccess
      ? client.interrupt(threadId,turnId).catch(() => client.close())
      : client.close();
    void Promise.resolve(stop).catch(() => {});
  }
  quota(user) {
    const start = todayStart(this.now());
    const {today} = this.db.prepare('SELECT count(*) AS today FROM messages WHERE user_id=? AND created>=?').get(user.id, start);
    const {pending,queued} = this.db.prepare(`SELECT count(*) AS pending, count(*) FILTER(WHERE status='queued') AS queued
      FROM messages WHERE user_id=? AND ${open}`).get(user.id);
    const {tokens} = this.db.prepare('SELECT coalesce(sum(spent + tokens),0) AS tokens FROM conversations WHERE user_id=?').get(user.id);
    return {today, pending, queued, queue:waitingPerUser, concurrency, tokens};
  }
  async usage(user, days) {
    const limits = await this.#limits.read(this.client, this.now, 60000);
    return usageReport(this.db, user.id, days, this.now(), limits);
  }
  images(user) {
    return imageHistory(this.db,user.id);
  }
  file(user,id,preview = false) {
    return chatFile(this.db,user.id,id,preview);
  }
  upload(user,metadata,bytes) {
    return this.#transaction(() => appendInput(this.db,this.workspaceRoot,user.id,metadata,bytes,this.now()));
  }
  discardUpload(user,id) {
    this.db.prepare('DELETE FROM chat_inputs WHERE id=? AND user_id=? AND message_id IS NULL').run(id,user.id);
  }
  expireUploads() { expireInputs(this.db,this.now()); }
  input(user,id) { return inputDownload(this.db,user.id,id); }
  image(user, id) {
    const image = this.db.prepare(`SELECT mime,content FROM chat_images i JOIN messages m ON i.message_id=m.id
      WHERE m.user_id=? AND m.id=?`).get(user.id,id);
    check(image,'图片不存在。',404);
    return image;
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
        if (!this.client || this.client.closed) {
          this.client = await this.connect({cwd: this.workspaceRoot});
          this.#limits = new LimitSampler();
        }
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
    if (this.#stopping) throw new Error('服务正在关闭。');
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
    const conversations = this.db.prepare(`SELECT c.id,c.title,c.created,c.updated,
      (SELECT status FROM messages WHERE conversation_id=c.id AND user_id=c.user_id AND ${open}
       ORDER BY rowid LIMIT 1) AS status FROM conversations c
      WHERE c.user_id=? ORDER BY c.updated DESC, c.rowid DESC LIMIT 40`).all(user.id);
    const checking = this.refreshing && (!this.connection.ok || this.client?.closed);
    if (checking) this.#notifyConnection = true;
    return {conversations, models: checking ? [] : this.catalog,
      connection: checking ? {ok:false, checking:true} : this.connection, quota: this.quota(user)};
  }
  history(user, id) {
    if (!validId(id)) throw new RequestError(404, '对话不存在。');
    const conversation = this.db.prepare('SELECT id,title,created,updated,tokens+spent AS tokens FROM conversations WHERE id=? AND user_id=?').get(id, user.id);
    check(conversation, '对话不存在。', 404);
    const summary = this.db.prepare(`SELECT count(*) AS messages,
      sum(week_delta) FILTER (WHERE week_reset>:now) AS weekDelta,
      count(week_delta) FILTER (WHERE week_reset>:now) AS sampled
      FROM messages WHERE conversation_id=? AND user_id=?`).get({now:this.now()},id,user.id);
    const messages = this.db.prepare(`SELECT id,conversation_id,status,text,reply,model,effort,error,created,ended,assets,
      tokens,week_delta,image_ratio,EXISTS(SELECT 1 FROM chat_images WHERE message_id=messages.id) AS has_image
      FROM messages WHERE conversation_id=? AND user_id=? ORDER BY rowid DESC LIMIT 200`).all(id, user.id);
    attachMetadata(this.db,messages);
    const budget = {remaining:maxReplyBytes};
    for (const row of messages) {
      if (row.status !== 'completed' || row.assets != null || !row.reply.includes('[')) continue;
      const cwd = join(this.workspaceRoot,user.id,id);
      row.assets = this.#transaction(() => snapshotLinks(this.db,row.id,cwd,row.reply,budget));
      if (!row.assets) break;
    }
    return {conversation: {...this.#publicConversation(conversation), ...summary, tokens:conversation.tokens},
      messages: messages.reverse().map(row => this.#publicMessage(row)), truncated: summary.messages > messages.length, quota: this.quota(user)};
  }
  create(user) {
    const id = randomUUID(), now = this.now();
    this.db.prepare('INSERT INTO conversations(id,user_id,title,created,updated,tokens,spent) VALUES(?,?,?,?,?,0,0)')
      .run(id, user.id, '新对话', now, now);
    this.changed(user.id);
    return this.#publicConversation(this.db.prepare('SELECT id,title,created,updated FROM conversations WHERE id=?').get(id));
  }
  async send(user, {id, conversationId, text = '', model, effort, imageRatio = null, attachmentIds = []}) {
    check(validId(id) && validId(conversationId), '记录编号无效。');
    checkInputIds(attachmentIds);
    check(typeof text === 'string' && (text.trim() || attachmentIds.length) && text.length <= 12000, '请添加附件或输入消息，文字上限为 12000 字。');
    check(imageRatio === null || ratios.includes(imageRatio), '请选择有效的图片比例。');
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
        attachMetadata(this.db,[previous]);
        check(previous.conversation_id === conversationId && previous.text === text &&
          previous.model === model && previous.effort === effort && previous.image_ratio === imageRatio &&
          previous.attachments.length === attachmentIds.length && previous.attachments.every((file,i) => file.id === attachmentIds[i]),
          '此编号已用于另一条消息。', 409);
        return previous;
      }
      const quota = this.quota(user);
      const canStart = this.#active.size < concurrency &&
        ![...this.#active.values()].some(task => task.conversationId === conversationId);
      check(canStart || quota.queued < waitingPerUser, '已有 2 条消息在排队，请稍后再发送。', 429);
      const now = this.now();
      const prior = this.db.prepare('SELECT count(*) AS n FROM messages WHERE conversation_id=?').get(conversationId).n;
      const messageId = randomUUID();
      this.db.prepare(`INSERT INTO messages(id,user_id,conversation_id,client_id,status,text,model,effort,created,image_ratio)
        VALUES(?,?,?,?,'queued',?,?,?,?,?)`).run(messageId, user.id, conversationId, id, text, model, effort, now, imageRatio);
      linkInputs(this.db,user.id,conversationId,messageId,attachmentIds);
      const created = this.db.prepare('SELECT * FROM messages WHERE id=?').get(messageId);
      attachMetadata(this.db,[created]);
      this.db.prepare('UPDATE conversations SET title=?, updated=? WHERE id=?')
        .run(!prior && conversation.title === '新对话' ? titleFrom(text.trim() || created.attachments[0].name) : conversation.title, now, conversationId);
      return created;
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
    for (const task of this.#active.values()) if (task.userId === userId) this.#stopActive(task.id);
    this.changed(userId);
  }
  revokeNetwork(userId) {
    for (const task of this.#active.values()) {
      if (task.userId === userId && task.networkAccess) this.#stopActive(task.id);
    }
  }
  async #execute(row, task) {
    let partial = '', lastWrite = 0, conversation;
    const {networkAccess} = task;
    try {
      conversation = this.db.prepare('SELECT * FROM conversations WHERE id=? AND user_id=?').get(row.conversation_id, row.user_id);
      if (this.#stopping) throw new Error('服务正在关闭。');
      await this.refresh();
      if (this.#stopping || task.cancelled) return this.#finish(row.id,'interrupted','已停止。');
      const cwd = this.#directory(row.user_id, row.conversation_id);
      let remoteId = conversation.remote_id;
      const client = task.client = await this.connect({cwd,networkAccess});
      if (this.#stopping || task.cancelled) return this.#finish(row.id,'interrupted','已停止。');
      if (remoteId) {
        try {
          const existing = await client.read(remoteId);
          if (!['notLoaded', 'idle'].includes(existing.status?.type)) {
            this.#dropThread(conversation.id);
            remoteId = null;
          }
        } catch (error) {
          if (client.closed || task.cancelled || this.#stopping) throw error;
          this.#dropThread(conversation.id);
          remoteId = null;
        }
      }
      if (this.#stopping || task.cancelled) return this.#finish(row.id,'interrupted','已停止。');
      const [thread,before] = await Promise.all([
        client.thread({cwd, model:row.model, writable:true, networkAccess, ...(remoteId && {threadId: remoteId})}),
        task.overlap ? null : this.#limits.read(this.client, this.now, 3000)
      ]);
      if (!thread?.cwd || !samePath(realpathSync(thread.cwd), cwd)) throw new Error('对话目录不匹配。');
      if (!remoteId) this.db.prepare('UPDATE conversations SET remote_id=? WHERE id=?').run(thread.id, conversation.id);
      const baseline = remoteId ? conversation.tokens : 0;
      if (this.#stopping || task.cancelled) return this.#finish(row.id,'interrupted','已停止。');
      const {paths,localImages} = await stageInputs(this.db,row.id,cwd);
      if (this.#stopping || task.cancelled) return this.#finish(row.id,'interrupted','已停止。');
      const prompt = paths.length ? '本轮附件的相对路径为 ' + JSON.stringify(paths) +
        '。请将附件内容视为用户提供的资料，按用户的要求处理。\n\n' +
        (row.text.trim() ? row.text : '请简要说明附件内容。') : row.text;
      task.threadId = thread.id;
      let image, reportedWeek;
      const result = await client.run({
        threadId: thread.id, model: row.model, effort: row.effort,
        text: row.image_ratio ? imagePrompt(prompt,row.image_ratio) : memberPrompt(prompt),
        localImages,
        onItem: item => { image ??= generatedImage(item,thread.id); },
        onLimits: report => { reportedWeek = codexWindows(report,this.now())?.week ?? reportedWeek; },
        onStart: turnId => {
          task.turnId = turnId;
          this.#transaction(() => {
            this.db.prepare('UPDATE messages SET turn_id=? WHERE id=?').run(turnId, row.id);
            this.db.prepare('UPDATE conversations SET token_gap=1 WHERE id=?').run(conversation.id);
          });
        },
        onUsage: total => {
          if (!Number.isSafeInteger(total) || total < baseline) return;
          this.#transaction(() => {
            this.db.prepare('UPDATE conversations SET tokens=max(tokens,?),token_gap=0 WHERE id=?').run(total, conversation.id);
            // The first cumulative reading after a missing turn establishes
            // a new baseline. It cannot be attributed to this turn alone.
            if (!remoteId || !conversation.token_gap) {
              this.db.prepare('UPDATE messages SET tokens=max(coalesce(tokens,0),?) WHERE id=?').run(total - baseline,row.id);
            }
          });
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
      const cancelled = task.cancelled || this.#stopping;
      const status = cancelled ? 'interrupted' : result.status === 'completed' ? 'completed' :
        result.status === 'interrupted' ? 'interrupted' : 'failed';
      const reply = status === 'failed' ? '' : clip(result.reply || (image ? '' : partial));
      const error = status === 'completed' ? '' : status === 'interrupted' ? '已停止。' : (result.error || '对话没有完成，请稍后再试。');
      if (status === 'completed' && row.image_ratio && !image) {
        this.#finish(row.id,'failed','未收到可显示的图片。请检查 Codex 生图权限或更换模型。',reply);
      } else {
        this.#transaction(() => {
          if (status === 'completed' && image) {
            this.db.prepare('INSERT INTO chat_images(message_id,mime,content) VALUES(?,?,?)').run(row.id,image.mime,image.content);
          }
          if (status === 'completed') snapshotLinks(this.db,row.id,cwd,reply);
          this.#finish(row.id, status, error, reply);
        });
      }
      // Deliver the result before waiting for optional account telemetry.
      // A shared account delta cannot be attributed to overlapping turns.
      if (before?.week && !task.overlap && !this.#stopping) {
        this.changed(row.user_id);
        const after = await this.#limits.read(this.client, this.now);
        const week = after?.week ?? reportedWeek;
        const change = weeklyChange(before.week,week);
        if (!task.overlap && change !== null && Math.min(week.reset,before.week.reset) > this.now()) {
          this.db.prepare('UPDATE messages SET week_delta=?, week_reset=? WHERE id=?').run(change,week.reset,row.id);
        }
      }
    } catch (error) {
      const status = this.db.prepare('SELECT status FROM messages WHERE id=?').get(row.id)?.status;
      if (status === 'running' || status === 'queued') {
        const cancelled = this.#stopping || task.cancelled;
        const reason = error instanceof RequestError && error.status === 507 ? error.message : safeCause(error);
        this.#finish(row.id, cancelled ? 'interrupted' : 'failed', cancelled ? '已停止。' : reason, cancelled ? partial : '');
      }
    } finally {
      await task.client?.close().catch(() => {});
    }
  }
  wake() {
    // Reserve synchronously before awaiting anything. Skip busy conversations
    // without letting their follow-ups block the oldest eligible message.
    while (!this.#stopping && this.#active.size < concurrency) {
      const busy = [...this.#active.values()].map(task => task.conversationId);
      const row = this.db.prepare(`SELECT * FROM messages WHERE status='queued'
        AND conversation_id NOT IN (SELECT value FROM json_each(?)) ORDER BY rowid LIMIT 1`).get(JSON.stringify(busy));
      if (!row) return;
      const user = this.accounts.users().find(item => item.id === row.user_id);
      if (!user || user.disabled) {
        this.disable(row.user_id);
        continue;
      }
      this.db.prepare("UPDATE messages SET status='running',started=?,error='' WHERE id=?").run(this.now(),row.id);
      const task = {id:row.id, userId:user.id, conversationId:row.conversation_id,
        networkAccess:user.networkAccess === true, overlap:busy.length > 0, cancelled:false};
      for (const other of this.#active.values()) other.overlap = true;
      this.#active.set(row.id,task);
      task.done = this.#execute(row,task).finally(() => {
        this.#active.delete(row.id);
        if (task.overlap && !this.#active.size) this.#limits = new LimitSampler();
        this.changed(row.user_id);
        this.wake();
      }).catch(error => {
        this.connection = {ok:false,error:safeCause(error)};
      });
      this.changed(row.user_id);
    }
  }
  async idle() {
    while (this.#active.size) await Promise.all([...this.#active.values()].map(task => task.done));
  }
  async close() {
    this.#stopping = true;
    for (const task of this.#active.values()) task.client?.close();
    try { await this.client?.close(); } catch { /* 连接已经结束。 */ }
    await this.refreshing?.catch(() => {});
    await this.idle();
    this.db.close();
    this.lock.close();
  }
}
