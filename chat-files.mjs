import {closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync} from 'node:fs';
import {basename, extname, isAbsolute, relative, resolve, sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isUtf8} from 'node:buffer';
import {marked} from 'marked';
import {check} from './identity.mjs';

const maxFiles = 12;
export const maxReplyBytes = 50 * 1024 * 1024;
const maxPreview = 1024 * 1024;

export function initChatFiles(db) {
  if (!db.prepare('PRAGMA table_info(messages)').all().some(col => col.name === 'assets')) {
    // NULL distinguishes pre-upgrade replies from replies already checked.
    db.exec('ALTER TABLE messages ADD COLUMN assets TEXT');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS chat_files (
    id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id),
    name TEXT NOT NULL, content BLOB NOT NULL
  )`);
}

// A path can only come from a stored assistant link. Never accept a filename
// from an HTTP client, follow a link out of the conversation, or open a device.
function readLinkedFile(root,href,remaining,budget) {
  if (!href || href.length > 4096) return;
  const path = decodeURIComponent(href.split(/[?#]/,1)[0]).replaceAll('\\','/');
  const local = process.platform === 'win32' ? path.replace(/^\/(?=[a-z]:\/)/i,'') : path;
  if (!local || local.startsWith('//') || local.split('/').includes('..') || /[\x00-\x1f\x7f]/.test(local) ||
      /:/.test(process.platform === 'win32' ? local.replace(/^[a-z]:\//i,'') : local)) return;
  const full = resolve(root,local);
  const rel = relative(root,full);
  if (!rel || isAbsolute(rel) || rel.split(sep).some(part => part.startsWith('.'))) return;
  if (realpathSync.native(full) !== full || !lstatSync(full).isFile()) return;
  const fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > remaining) return;
    if (stat.size > budget) return null;
    // On Debian also check the open descriptor, in case an intermediate
    // directory changed between resolving and opening the file.
    if (process.platform === 'linux' && realpathSync.native('/proc/self/fd/' + fd) !== full) return;
    const content = Buffer.alloc(stat.size);
    if (readSync(fd,content,0,stat.size,0) !== stat.size) return;
    return {name:basename(full),content};
  } finally { closeSync(fd); }
}

function previewType(name,content) {
  if (content.length > maxPreview || !isUtf8(content) || content.includes(0)) return null;
  const extension = extname(name).toLowerCase();
  if (['.md','.markdown','.mdown'].includes(extension)) return 'markdown';
  if (['.txt','.text'].includes(extension)) return 'text';
  return null;
}

// Keep bytes separate from chat history so polling never transfers documents.
// The same routine runs at completion and once for a legacy reply on first view.
export function snapshotLinks(db,messageId,root,reply,budget = {remaining:maxReplyBytes}) {
  const assets = Object.create(null);
  const links = new Set();
  if (reply.includes('[')) {
    try {
      marked.walkTokens(marked.lexer(reply),token => {
        if (token.type === 'link' && links.size < maxFiles && !/^(?:[a-z][\w+.-]+:|#|\/\/)/i.test(token.href)) {
          links.add(token.href);
        }
      });
    } catch { /* A malformed link must not discard a completed answer. */ }
  }
  const pending = [];
  let used = 0;
  for (const href of links) {
    let file;
    try { file = readLinkedFile(root,href,maxReplyBytes - used,budget.remaining - used); }
    catch { continue; }
    // Defer a whole legacy reply to the next poll if earlier replies used
    // this history request's budget. Never mark a partial scan as complete.
    if (file === null) return null;
    if (!file) continue;
    pending.push({href,...file});
    used += file.content.length;
  }
  for (const {href,name,content} of pending) {
    const id = randomUUID();
    db.prepare('INSERT INTO chat_files(id,message_id,name,content) VALUES(?,?,?,?)').run(id,messageId,name,content);
    assets[href] = {id:'chat/' + id,name,size:content.length,preview:previewType(name,content)};
  }
  budget.remaining -= used;
  const json = JSON.stringify(assets);
  db.prepare('UPDATE messages SET assets=? WHERE id=?').run(json,messageId);
  return json;
}

export function chatFile(db,userId,id,preview) {
  const file = db.prepare(`SELECT f.name,f.content FROM chat_files f JOIN messages m ON m.id=f.message_id
    WHERE f.id=? AND m.user_id=? AND m.status='completed'`).get(id,userId);
  check(file,'附件不存在或已失效。',404);
  if (!preview) return file;
  check(previewType(file.name,file.content),'此文件请下载后打开。',415);
  return {text:new TextDecoder().decode(file.content)};
}
