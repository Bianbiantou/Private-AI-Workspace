import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {check} from './identity.mjs';
import {supported, maxInput, maxOutput, TaskError, IsolationError} from './sandbox.mjs';

const day = 86400000;
const storageLimit = 256 * 1024 * 1024;
const active = "status IN ('queued','running')";
const listed = 'id,kind,status,created,started,ended,name,bytes,summary';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const validId = value => typeof value === 'string' && uuid.test(value);

export class Jobs {
  #worker;
  #wakePending = false;
  #active;
  #stopping = false;
  constructor(root, {accounts, runner, changed = () => {}, now = Date.now}) {
    this.accounts = accounts;
    this.runner = runner;
    this.changed = changed;
    this.now = now;
    this.lock = new DatabaseSync(join(root, 'worker.sqlite'));
    try {
      this.lock.exec('BEGIN EXCLUSIVE');
      this.db = new DatabaseSync(join(root, 'tasks.sqlite'));
      this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS tasks (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL, client_id TEXT NOT NULL, fingerprint TEXT,
          kind TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, started INTEGER, ended INTEGER,
          name TEXT, bytes INTEGER NOT NULL, summary TEXT, result TEXT, removed INTEGER NOT NULL DEFAULT 0,
          UNIQUE(user_id,client_id), UNIQUE(id,user_id)
        );
        CREATE TABLE IF NOT EXISTS files (
          id TEXT PRIMARY KEY, task_id TEXT NOT NULL, user_id TEXT NOT NULL, source INTEGER NOT NULL,
          name TEXT NOT NULL, size INTEGER NOT NULL, content BLOB NOT NULL,
          FOREIGN KEY(task_id,user_id) REFERENCES tasks(id,user_id),
          UNIQUE(task_id,source)
        );
        CREATE INDEX IF NOT EXISTS tasks_user ON tasks(user_id,created);
        CREATE INDEX IF NOT EXISTS tasks_state ON tasks(status,created);
        CREATE INDEX IF NOT EXISTS files_user ON files(user_id);
      `);
      // A job interrupted by a crash is not silently re-submitted.
      this.db.prepare("UPDATE tasks SET status='interrupted',ended=?,summary='服务已中断，请检查后重新提交。' WHERE status='running'").run(now());
    } catch (error) {
      this.db?.close();
      this.lock.close();
      throw new Error('无法独占任务数据库，请检查目录和运行中的实例。', {cause:error});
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
  quota(user) {
    const start = Math.floor((this.now() + day / 3) / day) * day - day / 3; // UTC+8
    const counts = this.db.prepare(`SELECT count(*) AS total, count(*) FILTER (WHERE created>=?) AS today,
      count(*) FILTER (WHERE ${active}) AS pending, count(*) FILTER (WHERE status='completed') AS completed,
      coalesce(sum(ended-started),0) AS elapsed FROM tasks WHERE user_id=?`).get(start,user.id);
    const {storage} = this.db.prepare('SELECT coalesce(sum(size),0) AS storage FROM files WHERE user_id=?').get(user.id);
    return {...counts, daily:user.daily_limit, queue:user.queue_limit, reset:start + day, storage, storageLimit};
  }
  list(user, before = '', {query='',filter='all'} = {}) {
    const groups = new Map([
      ['all','1'], ['active',active], ['completed',"status='completed'"],
      ['stopped',"status IN ('failed','interrupted','cancelled')"]
    ]);
    check(typeof query === 'string' && query.length<=200 && groups.has(filter),'无效的搜索条件。');
    check(before == null || before === '' || validId(before),'记录编号无效。');
    const limit = 20;
    let cursor = Number.MAX_SAFE_INTEGER;
    if (before) {
      cursor = this.db.prepare('SELECT rowid FROM tasks WHERE id=? AND user_id=?').get(before,user.id)?.rowid;
      check(cursor, '任务不存在。', 404);
    }
    const rows = this.db.prepare(`SELECT ${listed} FROM tasks WHERE user_id=? AND removed=0
      AND rowid<? AND (${groups.get(filter)}) AND instr(lower(name), lower(?))>0
      ORDER BY rowid DESC LIMIT ?`).all(user.id, cursor, query.trim(), limit + 1);
    return {rows:rows.slice(0,limit), more:rows.length > limit, quota:this.quota(user)};
  }
  detail(userId, id) {
    const row = this.db.prepare(`SELECT ${listed},result FROM tasks WHERE id=? AND user_id=? AND removed=0`).get(id,userId);
    check(row, '任务不存在。', 404);
    const files = this.db.prepare('SELECT id,source,name,size FROM files WHERE task_id=? AND user_id=? ORDER BY source DESC').all(id,userId);
    return {...row, result:JSON.parse(row.result || '{}'), files};
  }
  file(userId, id) {
    const row = this.db.prepare('SELECT name,size,content FROM files WHERE id=? AND user_id=?').get(id,userId);
    check(row, '文件不存在。', 404);
    return row;
  }
  admin() {
    const users = this.accounts.users().map(user => ({...user, sessions:this.accounts.sessions(user.id).length, quota:this.quota(user)}));
    // The owner can manage jobs without reading file names, previews or contents.
    const tasks = this.db.prepare(`SELECT id,user_id,kind,status,bytes,created,started,ended FROM tasks
      WHERE removed=0 ORDER BY CASE WHEN ${active} THEN 0 ELSE 1 END, rowid DESC
      LIMIT 30 + (SELECT count(*) FROM tasks WHERE ${active})`).all();
    return {users, tasks, invitations:this.accounts.invitations()};
  }
  submit(user, {clientId, kind, name, bytes}) {
    check(validId(clientId), '任务编号无效。');
    check(typeof name === 'string' && name.length <= 150 && name.trim() && !/[\\/<>:"|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name)
      && name !== '.' && name !== '..', '文件名无效，请重命名后上传。');
    const ext = name.includes('.') ? name.split('.').at(-1).toLowerCase() : '';
    check(supported(kind, ext), '所选工具不支持这种文件。');
    check(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= maxInput, '文件需在 1 字节至 16 MB 之间。', 413);
    const fingerprint = createHash('sha256').update(JSON.stringify([kind,name])).update(bytes).digest('hex');
    const old = this.db.prepare('SELECT id,fingerprint FROM tasks WHERE client_id=? AND user_id=?').get(clientId,user.id);
    if (old) {
      check(old.fingerprint === fingerprint, '此编号已用于另一项任务。', 409);
      return this.detail(user.id,old.id);
    }
    check(!this.#stopping && this.runner.status.ready, '文件工具暂不可用。', 503);
    const q = this.quota(user);
    check(q.today < q.daily, '今日任务额度已用完。', 429);
    check(q.pending < q.queue, '队列已满，请在其他任务完成后重试。', 429);
    check(q.storage + bytes.length + (q.pending + 1) * maxOutput <= q.storageLimit,
      '文件空间不足，请删除不再需要的已结束任务。', 409);
    const id = randomUUID();
    this.#transaction(() => {
      this.db.prepare(`INSERT INTO tasks (id,user_id,client_id,fingerprint,kind,status,created,name,bytes)
        VALUES(?,?,?,?,?,'queued',?,?,?)`).run(id,user.id,clientId,fingerprint,kind,this.now(),name,bytes.length);
      this.db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?)').run(randomUUID(),id,user.id,1,name,bytes.length,bytes);
    });
    this.changed(user.id);
    const detail = this.detail(user.id,id);
    this.wake();
    return detail;
  }
  remove(userId, id) {
    this.#transaction(() => {
      const result = this.db.prepare(`UPDATE tasks SET removed=1, name=NULL,summary=NULL,result=NULL,fingerprint=NULL
        WHERE id=? AND user_id=? AND removed=0 AND NOT (${active})`).run(id,userId);
      check(result.changes, '未找到已结束的任务。', 404);
      this.db.prepare('DELETE FROM files WHERE user_id=? AND task_id=?').run(userId,id);
    });
    this.changed(userId);
  }
  cancel(userId, id) {
    const row = this.db.prepare('SELECT status FROM tasks WHERE user_id=? AND id=? AND removed=0').get(userId,id);
    check(row, '任务不存在。', 404);
    if (row.status === 'running' && this.#active?.id === id) this.#active.control.abort();
    else {
      check(row.status === 'queued', '任务已经结束。', 409);
      this.#finish(id,'cancelled','已取消排队。');
      this.changed(userId);
    }
  }
  disable(userId) {
    this.db.prepare("UPDATE tasks SET status='cancelled',ended=?,summary='账号已停用。' WHERE user_id=? AND status='queued'").run(this.now(),userId);
    if (this.#active?.userId === userId) this.#active.control.abort();
    this.changed(userId);
  }
  #finish(id, status, summary, result = {}) {
    this.db.prepare('UPDATE tasks SET status=?,ended=?,summary=?,result=? WHERE id=?').run(status,this.now(),summary,JSON.stringify(result),id);
  }
  async #execute(row) {
    const {id, user_id:userId, kind} = row;
    const user = this.accounts.users().find(user => user.id === userId);
    if (!user || user.disabled) return this.disable(userId);
    const control = new AbortController();
    this.#active = {id,userId,control};
    this.db.prepare("UPDATE tasks SET status='running',started=?,summary=NULL WHERE id=?").run(this.now(),id);
    this.changed(userId);
    try {
      const input = this.db.prepare('SELECT content FROM files WHERE user_id=? AND task_id=? AND source=1').get(userId,id);
      const ext = row.name.split('.').at(-1).toLowerCase();
      const output = await this.runner.run({kind, ext, bytes:Buffer.from(input.content), signal:control.signal});
      control.signal.throwIfAborted();
      this.#transaction(() => {
        this.db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?)')
          .run(randomUUID(),id,userId,0,output.name,output.bytes.length,output.bytes);
        this.#finish(id,'completed',output.summary,{text:output.text,preview:output.preview});
      });
    } catch (error) {
      if (control.signal.aborted) this.#finish(id,'interrupted','任务已中断。');
      else if (error instanceof IsolationError) {
        this.runner.status = {ready:false,message:error.message};
        this.db.prepare("UPDATE tasks SET status='queued',started=NULL,summary=? WHERE id=?")
          .run('尚未发送文件，等待管理员检查离线容器。',id);
      }
      else this.#finish(id,'failed',error instanceof TaskError ? error.message : '文件处理失败，请联系管理员。');
    } finally {
      this.#active = null;
      this.changed(this.runner.status.ready ? userId : null);
    }
  }
  wake() {
    if (this.#stopping || !this.runner.status.ready) return;
    if (this.#worker) {
      this.#wakePending = true;
      return;
    }
    this.#worker = this.#drain().catch(() => {
      this.runner.status = {ready:false, message:'任务队列异常，已暂停执行。'};
    }).finally(() => {
      this.#worker = null;
      if (this.#wakePending) {
        this.#wakePending = false;
        this.wake();
      }
    });
  }
  async #drain() {
    while (!this.#stopping && this.runner.status.ready) {
      const row = this.db.prepare("SELECT * FROM tasks WHERE status='queued' ORDER BY rowid LIMIT 1").get();
      if (!row) return;
      await this.#execute(row);
    }
  }
  async idle() { while (this.#worker) await this.#worker; }
  async close() {
    this.#stopping = true;
    this.#active?.control.abort();
    await this.idle();
    this.db.close();
    this.lock.close();
  }
}
