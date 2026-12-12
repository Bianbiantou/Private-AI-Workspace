import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID, createHash} from 'node:crypto';

export class Store {
  constructor(root, {exclusive = false, changed = () => {}} = {}) {
    this.root = root; fs.mkdirSync(path.join(root, 'uploads'), {recursive:true});
    this.changed = changed;
    // A second instance on a different port must not mark running tasks as interrupted.
    if (exclusive) {
      this.lock = new DatabaseSync(path.join(root, 'instance.sqlite'));
      try { this.lock.exec('BEGIN EXCLUSIVE'); }
      catch (e) {
        this.lock.close();
        throw new Error('无法独占工作台数据目录，请检查是否已有实例运行。', {cause: e});
      }
    }
    try {
      this.db = new DatabaseSync(path.join(root, 'history.sqlite'));
      this.#initialize();
    } catch (e) {
      this.db?.close();
      this.lock?.close();
      throw e;
    }
  }
  #initialize() {
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,remote_id TEXT UNIQUE,title TEXT NOT NULL,archived INTEGER NOT NULL DEFAULT 0,updated TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id),fingerprint TEXT NOT NULL,payload TEXT NOT NULL,status TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL,turn_id TEXT,summary TEXT NOT NULL DEFAULT '',reply TEXT NOT NULL DEFAULT '',error TEXT NOT NULL DEFAULT '',mail_status TEXT NOT NULL DEFAULT 'none',event_status TEXT NOT NULL DEFAULT 'pending');
      CREATE TABLE IF NOT EXISTS uploads(id TEXT PRIMARY KEY,name TEXT NOT NULL,size INTEGER NOT NULL,sha256 TEXT NOT NULL,path TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversation_usage(
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id), total_tokens INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS requests_by_status ON requests(status,created);
      CREATE INDEX IF NOT EXISTS requests_by_conversation ON requests(conversation_id,created);
    `);
    const columns=this.db.prepare('PRAGMA table_info(requests)').all().map(c=>c.name);
    if(!columns.includes('event_attempts'))this.db.exec('ALTER TABLE requests ADD COLUMN event_attempts INTEGER NOT NULL DEFAULT 0');
    if(!columns.includes('event_next'))this.db.exec('ALTER TABLE requests ADD COLUMN event_next INTEGER NOT NULL DEFAULT 0');
    if(!columns.includes('native_questions'))this.db.exec("ALTER TABLE requests ADD COLUMN native_questions TEXT NOT NULL DEFAULT '[]'");
    if(!columns.includes('assets'))this.db.exec("ALTER TABLE requests ADD COLUMN assets TEXT NOT NULL DEFAULT '{}'");
    if(!columns.includes('started'))this.db.exec("ALTER TABLE requests ADD COLUMN started TEXT");
    if(!this.db.prepare('PRAGMA table_info(conversations)').all().some(c=>c.name==='scope'))this.db.exec("ALTER TABLE conversations ADD COLUMN scope TEXT NOT NULL DEFAULT 'workbench-project'");
    if(!this.db.prepare('PRAGMA table_info(conversations)').all().some(c=>c.name==='created_here')){
      this.db.exec('ALTER TABLE conversations ADD COLUMN created_here INTEGER NOT NULL DEFAULT 0');
      this.db.exec("UPDATE conversations SET created_here=1 WHERE id LIKE 'local-%'");
    }
    this.db.prepare("UPDATE requests SET status='uncertain',error='程序在发送期间退出，需核对客户端；不会自动重发。' WHERE status='sending'").run();
    this.db.prepare("UPDATE requests SET mail_status='unknown' WHERE mail_status='sending'").run();
    this.db.prepare("UPDATE requests SET event_status='unknown' WHERE event_status='sending'").run();
  }
  setting(key, value) {
    if (value !== undefined) this.db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
    return JSON.parse(this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value || 'null');
  }
  conversation(id) { return this.db.prepare('SELECT * FROM conversations WHERE id=?').get(id); }
  conversations() { return this.db.prepare("SELECT conversations.*,EXISTS(SELECT 1 FROM requests WHERE conversation_id=conversations.id) AS has_records FROM conversations WHERE scope='workbench-project' OR created_here=1 ORDER BY updated DESC").all(); }
  newConversation(title, scope='workbench-project') {
    if(!['workbench-project','projectless'].includes(scope))throw new Error('请选择选定项目或无项目。');
    const id = 'local-' + randomUUID();
    this.db.prepare('INSERT INTO conversations(id,title,updated,scope,created_here) VALUES (?,?,?,?,1)').run(id,title,new Date().toISOString(),scope);
    return this.conversation(id);
  }
  syncConversation(t, archived, scope='workbench-project') {
    const id = this.db.prepare('SELECT id FROM conversations WHERE remote_id=?').get(t.id)?.id || t.id;
    const updated = new Date(t.updatedAt > 1e12 ? t.updatedAt : t.updatedAt * 1000).toISOString();
    this.db.prepare('INSERT INTO conversations(id,remote_id,title,archived,updated,scope) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,archived=excluded.archived,scope=excluded.scope,updated=MAX(conversations.updated,excluded.updated)').run(id,t.id,t.title || '未命名对话',archived?1:0,updated,scope);
  }
  link(id, remoteId) { this.db.prepare('UPDATE conversations SET remote_id=? WHERE id=?').run(remoteId,id); }
  recordUsage(id, tokens) {
    if (!Number.isSafeInteger(tokens) || tokens < 0) throw new Error('无效的 Token 数量。');
    // Codex reports a thread total, including previous turns. Replace rather than sum notifications.
    this.db.prepare(`INSERT INTO conversation_usage(conversation_id,total_tokens) VALUES (?,?)
      ON CONFLICT(conversation_id) DO UPDATE SET total_tokens=excluded.total_tokens`).run(id,tokens);
    this.changed();
  }
  openTaskCount() {
    return this.db.prepare("SELECT COUNT(*) AS n FROM requests WHERE status IN ('pending','sending','sent','uncertain')").get().n;
  }
  taskOverview() {
    const counts = this.db.prepare(`SELECT COUNT(*) AS total,
      COUNT(*) FILTER (WHERE status IN ('sending','sent')) AS running,
      COUNT(*) FILTER (WHERE status='pending') AS queued,
      COUNT(*) FILTER (WHERE status='uncertain') AS uncertain,
      COUNT(*) FILTER (WHERE status='completed') AS completed FROM requests`).get();
    const usage = this.db.prepare('SELECT SUM(total_tokens) AS tokens,COUNT(*) AS conversations FROM conversation_usage').get();
    // No message, upload path, or Codex identifiers in the queue listing.
    const rows = this.db.prepare(`SELECT r.id,r.conversation_id,c.title,r.status,r.created,r.started,r.updated,
      json_extract(r.payload,'$.model') AS model
      FROM requests r JOIN conversations c ON c.id=r.conversation_id
      ORDER BY CASE WHEN r.status IN ('sending','sent') THEN 0 WHEN r.status='pending' THEN 1
        WHEN r.status='uncertain' THEN 2 ELSE 3 END,
        CASE WHEN r.status='pending' THEN r.created END ASC,
        CASE WHEN r.status='pending' THEN r.rowid END ASC,r.created DESC,r.rowid DESC
      LIMIT ?`).all(counts.queued + counts.running + counts.uncertain + 30);
    return {counts,usage,rows};
  }
  upload(name, bytes) {
    if (!bytes.length || bytes.length > 50 * 1024 * 1024) throw new Error('每个附件需要在 1 字节至 50 MB 之间。');
    const id = randomUUID(), safe = path.basename(name.replaceAll('\\','/')).replace(/[<>:"|?*\x00-\x1f]/g,'_').slice(0,150);
    if (!safe || safe === '.' || safe === '..') throw new Error('附件名称无效。');
    const dest = path.join(this.root,'uploads',id + '-' + safe);
    fs.writeFileSync(dest, bytes, {flag:'wx'});
    const sha = createHash('sha256').update(bytes).digest('hex');
    this.db.prepare('INSERT INTO uploads VALUES (?,?,?,?,?)').run(id,safe,bytes.length,sha,dest);
    return this.file(id);
  }
  file(id) { return this.db.prepare('SELECT * FROM uploads WHERE id=?').get(id); }
  request(id) {
    const r = this.db.prepare('SELECT * FROM requests WHERE id=?').get(id);
    return r ? {...r,payload:JSON.parse(r.payload),assets:JSON.parse(r.assets||'{}'),native_questions:JSON.parse(r.native_questions||'[]')} : null;
  }
  history(id) { return this.db.prepare('SELECT id FROM requests WHERE conversation_id=? ORDER BY created').all(id).map(r=>this.request(r.id)); }
  active() { return this.db.prepare("SELECT id FROM requests WHERE status IN ('pending','approved','sent','uncertain') ORDER BY created,rowid").all().map(r=>this.request(r.id)); }
  submit(id, conversationId, payload) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('无效请求编号。');
    const fingerprint = createHash('sha256').update(JSON.stringify({conversationId,payload})).digest('hex');
    const old = this.request(id);
    if (old) { if (old.fingerprint !== fingerprint) throw new Error('同一请求编号不能用于不同内容。'); return old; }
    const c = this.conversation(conversationId); if (!c || c.archived) throw new Error('请选择一个未归档的对话。');
    if (this.history(conversationId).some(r=>['pending','approved','sending','sent','uncertain'].includes(r.status))) throw new Error('此对话仍有未完成请求，请处理完成后继续发送。');
    const now = new Date().toISOString();
    this.db.prepare('INSERT INTO requests(id,conversation_id,fingerprint,payload,status,created,updated) VALUES (?,?,?,?,?,?,?)').run(id,conversationId,fingerprint,JSON.stringify(payload),'pending',now,now);
    this.db.prepare('UPDATE conversations SET updated=? WHERE id=?').run(now,conversationId);
    this.changed();
    return this.request(id);
  }
  update(id, fields) {
    const allowed = ['status','turn_id','summary','reply','error','mail_status','event_status','event_attempts','event_next','assets','native_questions','started'];
    if (Object.keys(fields).some(k=>!allowed.includes(k))) throw new Error('无效状态字段。');
    fields.updated = new Date().toISOString(); const keys = Object.keys(fields);
    this.db.prepare(`UPDATE requests SET ${keys.map(k=>k+'=?').join(',')} WHERE id=?`).run(...keys.map(k=>fields[k]),id);
    this.changed();
    return this.request(id);
  }
  close() { this.db.close(); this.lock?.close(); }
}
