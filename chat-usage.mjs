import {check} from './identity.mjs';

const day = 86400000;
export function todayStart(now) {
  return Math.floor((now + day / 3) / day) * day - day / 3;
}

// Only share the Codex windows. Account identifiers, credits, other buckets
// and plan information never enter the member API or the local database.
export function codexWindows(report, now) {
  const bucket = report?.rateLimitsByLimitId?.codex ?? report?.rateLimits;
  if (!bucket || (bucket.limitId && bucket.limitId !== 'codex')) return null;
  const windows = {};
  for (const window of [bucket.primary, bucket.secondary]) {
    if (!window) continue;
    const {usedPercent, windowDurationMins, resetsAt} = window;
    if (!Number.isInteger(usedPercent) || usedPercent < 0 || usedPercent > 100) continue;
    const key = windowDurationMins === 10080 ? 'week' : windowDurationMins === 300 ? 'fiveHours' : null;
    if (!key) continue;
    const reset = Number.isSafeInteger(resetsAt) && resetsAt > 0 && resetsAt < 1e11 ? resetsAt * 1000 : null;
    if (reset && reset <= now) continue;
    windows[key] = {used:usedPercent, reset};
  }
  return Object.keys(windows).length ? windows : null;
}

export function weeklyChange(before, after) {
  // Allow small rounding differences when deriving a reset from a countdown.
  if (!before?.reset || !after?.reset || Math.abs(before.reset - after.reset) > 5000 || after.used < before.used) return null;
  return after.used - before.used;
}

// Adjacent turns may share a boundary. Never use a cached snapshot as a
// turn's final reading, since the account can be in use outside PAW.
export class LimitSampler {
  #pending;
  #latest;
  #retryAfter = 0;

  async read(client, now, maxAge = 0) {
    if (!client?.rateLimits || client.closed) return null;
    if (maxAge && this.#latest && now() - this.#latest.at < maxAge &&
        ![this.#latest.week,this.#latest.fiveHours].some(w => w?.reset && w.reset <= now())) return this.#latest;
    if (now() < this.#retryAfter) return null;
    if (this.#pending) return this.#pending;
    this.#pending = Promise.resolve().then(() => client.rateLimits()).then(report => {
      const windows = codexWindows(report, now());
      this.#latest = windows && {...windows, at:now()};
      if (!windows?.week) this.#retryAfter = now() + 60000;
      return this.#latest;
    }).catch(() => {
      this.#retryAfter = now() + 60000;
      return null;
    }).finally(() => { this.#pending = null; });
    return this.#pending;
  }
}

export function migrateChat(db) {
  if (!db.prepare('PRAGMA table_info(conversations)').all().some(column => column.name === 'token_gap')) {
    db.exec('ALTER TABLE conversations ADD COLUMN token_gap INTEGER NOT NULL DEFAULT 0');
  }
  const columns = new Set(db.prepare('PRAGMA table_info(messages)').all().map(row => row.name));
  for (const [name,type] of [['tokens','INTEGER'],['week_delta','INTEGER'],['week_reset','INTEGER'],
    ['image_ratio','TEXT']]) {
    if (!columns.has(name)) db.exec('ALTER TABLE messages ADD COLUMN ' + name + ' ' + type);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS chat_activity ON messages(user_id,created);
    CREATE INDEX IF NOT EXISTS chat_pending ON messages(user_id,status) WHERE status IN ('queued','running');
    CREATE TABLE IF NOT EXISTS chat_images(
      message_id TEXT PRIMARY KEY REFERENCES messages(id), mime TEXT NOT NULL, content BLOB NOT NULL
    );`);
}

// Aggregate inside SQLite. Neither prompts nor replies are needed to chart
// activity, and older messages retain NULL usage instead of invented zeros.
export function usageReport(db, userId, days, now, limits) {
  check(days === 7 || days === 30, '请选择最近 7 天或 30 天。');
  const start = todayStart(now) - (days - 1) * day;
  const sum = `count(*) AS messages, count(DISTINCT m.conversation_id) AS conversations,
    count(*) FILTER (WHERE m.status='completed') AS completed,
    count(*) FILTER (WHERE m.status='failed') AS failed,
    count(*) FILTER (WHERE m.status IN ('queued','running')) AS pending,
    count(*) FILTER (WHERE m.status IN ('interrupted','cancelled')) AS stopped,
    count(i.message_id) AS images, count(m.tokens) AS measured, sum(m.tokens) AS tokens,
    count(m.week_delta) AS sampled, sum(m.week_delta) AS weekDelta`;
  const from = `FROM messages m JOIN conversations c ON c.id=m.conversation_id AND c.user_id=m.user_id
    LEFT JOIN chat_images i ON i.message_id=m.id WHERE m.user_id=? AND m.created BETWEEN ? AND ?`;
  const args = [userId, start, now];
  const total = db.prepare(`SELECT ${sum} ${from}`).get(...args);
  const activity = db.prepare(`SELECT CAST((m.created - ?) / ${day} AS INTEGER) AS slot, ${sum}
    ${from} GROUP BY slot ORDER BY slot`).all(start, ...args);
  const models = db.prepare(`SELECT m.model, ${sum} ${from} GROUP BY m.model ORDER BY messages DESC, m.model`).all(...args);
  const conversations = db.prepare(`SELECT c.id,c.title,max(m.created) AS last,
    group_concat(DISTINCT m.model) AS models, ${sum}
    ${from} GROUP BY c.id ORDER BY last DESC, c.id`).all(...args);
  return {days,start,limits,total,activity,models,conversations};
}
