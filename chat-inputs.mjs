import {createWriteStream, mkdtempSync, realpathSync, statfsSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {join, relative} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {check, RequestError} from './identity.mjs';
import {validId} from './jobs.mjs';
import {imageType} from './chat-images.mjs';

export const chunkBytes = 4 * 1024 * 1024;
export const maxInputBytes = 600 * 1024 * 1024;
const maxFiles = 12;
const draftLifetime = 24 * 60 * 60 * 1000;
const binary = 'application/octet-stream';
const inlineImageBytes = 20 * 1024 * 1024;

function checkSpace(root,needed) {
  const {bavail,bsize} = statfsSync(root);
  check(bavail * bsize >= needed + 64 * 1024 * 1024,'服务器磁盘空间不足，请联系管理员清理空间。',507);
}

// Each acknowledgement is committed with its bytes. A disconnected browser
// can repeat its last part without double-writing or losing the earlier parts.
export function initInputs(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_inputs (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL REFERENCES conversations(id),
      message_id TEXT REFERENCES messages(id), position INTEGER, name TEXT NOT NULL,
      size INTEGER NOT NULL, received INTEGER NOT NULL DEFAULT 0,
      mime TEXT NOT NULL DEFAULT 'application/octet-stream', touched INTEGER NOT NULL,
      UNIQUE(message_id, position)
    );
    CREATE INDEX IF NOT EXISTS pending_inputs ON chat_inputs(user_id,touched) WHERE message_id IS NULL;
    CREATE TABLE IF NOT EXISTS chat_input_chunks (
      input_id TEXT NOT NULL REFERENCES chat_inputs(id) ON DELETE CASCADE,
      offset INTEGER NOT NULL, content BLOB NOT NULL, PRIMARY KEY(input_id,offset)
    );
  `);
}

export function expireInputs(db,now) {
  db.prepare('DELETE FROM chat_inputs WHERE message_id IS NULL AND touched < ?').run(now - draftLifetime);
}

function detectType(db,id) {
  const parts = db.prepare('SELECT substr(content,1,24) AS prefix FROM chat_input_chunks WHERE input_id=? AND offset<24 ORDER BY offset').all(id);
  const prefix = Buffer.concat(parts.map(row => row.prefix));
  if (/^GIF8[79]a/.test(prefix.toString('latin1',0,6))) return 'image/gif';
  return imageType(prefix) || binary;
}

export function appendInput(db,root,userId,{id,conversationId,name,offset,size},bytes,now) {
  check(validId(id) && validId(conversationId),'附件编号无效。');
  check(typeof name === 'string' && name.trim() && name !== '.' && name !== '..' && Buffer.byteLength(name) <= 240 &&
    !/[\\/:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name),'文件名无效，请重命名后上传。');
  check(Number.isSafeInteger(size) && size > 0 && Number.isSafeInteger(offset) && offset >= 0,'文件大小或上传位置无效。');
  check(size <= maxInputBytes && bytes.length <= chunkBytes,'每条消息的附件合计不能超过 600 MiB。',413);
  check(bytes.length > 0 && offset + bytes.length <= size,'文件内容与声明大小不一致。');
  const current = db.prepare('SELECT * FROM chat_inputs WHERE id=?').get(id);
  if (current) {
    check(current.user_id === userId && current.conversation_id === conversationId,'附件不存在。',404);
    check(!current.message_id && current.name === name && current.size === size,'附件已发送或内容发生变化。',409);
    if (offset < current.received) {
      const part = db.prepare('SELECT content FROM chat_input_chunks WHERE input_id=? AND offset=?').get(id,offset);
      check(part && bytes.equals(part.content),'上传内容发生变化，请重新发送。',409);
      return {id,offset:offset + bytes.length};
    }
    check(offset === current.received,'上传位置不匹配，请重新发送。',409);
  } else {
    check(db.prepare('SELECT 1 FROM conversations WHERE user_id=? AND id=?').get(userId,conversationId),'对话不存在。',404);
    check(offset === 0,'上传已过期，请重新发送。',409);
    db.prepare('INSERT INTO chat_inputs(id,user_id,conversation_id,name,size,touched) VALUES(?,?,?,?,?,?)')
      .run(id,userId,conversationId,name,size,now);
  }
  // Count actual bytes, so aborting a large upload early does not reserve its full size.
  const pending = db.prepare('SELECT count(*) AS n, coalesce(sum(received),0) AS bytes FROM chat_inputs WHERE user_id=? AND message_id IS NULL').get(userId);
  check(pending.n <= 96 && pending.bytes + bytes.length <= 2 * maxInputBytes,'未发送的附件过多，请先发送或移除草稿中的附件。',429);
  checkSpace(root,2 * size - offset);
  db.prepare('INSERT INTO chat_input_chunks(input_id,offset,content) VALUES(?,?,?)').run(id,offset,bytes);
  const end = offset + bytes.length;
  db.prepare('UPDATE chat_inputs SET received=?,touched=?,mime=? WHERE id=?')
    .run(end,now,end === size ? detectType(db,id) : binary,id);
  return {id,offset:end};
}

export function checkInputIds(ids) {
  check(Array.isArray(ids) && ids.length <= maxFiles && ids.every(validId) && new Set(ids).size === ids.length,
    '每条消息最多添加 12 个不同的附件。');
}

// Called in the same transaction as message insertion. A failed send never
// consumes a subset of the files. Only this conversation can claim its drafts.
export function linkInputs(db,userId,conversationId,messageId,ids) {
  let total = 0;
  for (const [position,id] of ids.entries()) {
    const file = db.prepare('SELECT message_id,size,received FROM chat_inputs WHERE id=? AND user_id=? AND conversation_id=?')
      .get(id,userId,conversationId);
    check(file,'附件不存在或上传已过期，请重新发送。',404);
    check(!file.message_id && file.size === file.received,'附件未上传完成或已发送。',409);
    total += file.size;
    check(total <= maxInputBytes,'每条消息的附件合计不能超过 600 MiB。',413);
    db.prepare('UPDATE chat_inputs SET message_id=?,position=? WHERE id=?').run(messageId,position,id);
  }
}

// History and idempotency checks only read metadata, never the file blobs.
export function attachMetadata(db,rows) {
  const messages = new Map(rows.map(row => [row.id,row]));
  for (const row of rows) row.attachments = [];
  const files = db.prepare(`SELECT message_id,id,name,size,mime FROM chat_inputs
    WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY message_id,position`).all(JSON.stringify([...messages.keys()]));
  for (const {message_id,...file} of files) messages.get(message_id).attachments.push(file);
}

// Fetch one part per read, without pinning a SQLite cursor across network I/O.
function* chunks(db,{id,size}) {
  const select = db.prepare('SELECT content FROM chat_input_chunks WHERE input_id=? AND offset=?');
  for (let offset = 0; offset < size;) {
    const part = select.get(id,offset)?.content;
    if (!part?.length || offset + part.length > size) throw new Error('附件不完整。');
    yield part;
    offset += part.length;
  }
}

export function inputDownload(db,userId,id) {
  const file = db.prepare('SELECT id,name,size,mime FROM chat_inputs WHERE id=? AND user_id=? AND message_id IS NOT NULL').get(id,userId);
  check(file,'附件不存在。',404);
  return {...file,content:chunks(db,file)};
}

export async function stageInputs(db,messageId,root) {
  const files = db.prepare('SELECT id,name,size,mime FROM chat_inputs WHERE message_id=? ORDER BY position').all(messageId);
  const paths = [], localImages = [];
  if (!files.length) return {paths,localImages};
  // Neither browser-provided paths nor a previous turn's workspace files
  // should determine where this turn's originals are written.
  checkSpace(root,files.reduce((total,file) => total + file.size,0));
  const dir = mkdtempSync(join(root,'input-'));
  try {
    for (const [index,file] of files.entries()) {
      if (realpathSync.native(dir) !== dir) throw new RequestError(400,'附件目录无效。');
      const name = file.name.replace(/[<>"|?*]/g,'_').replace(/[. ]+$/,'_');
      const path = join(dir,(index+1) + '-' + name);
      await pipeline(chunks(db,file),createWriteStream(path,{flags:'wx',mode:0o600}));
      paths.push(relative(root,path).replaceAll('\\','/'));
      if (file.mime.startsWith('image/') && file.size <= inlineImageBytes) localImages.push(path);
    }
  } catch (error) {
    if (realpathSync.native(dir) === dir) await rm(dir,{recursive:true,force:true});
    throw error;
  }
  return {paths,localImages};
}
