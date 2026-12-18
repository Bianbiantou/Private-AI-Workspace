import {openSync, closeSync, constants, fstatSync, readSync, realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';

const maxBytes = 12 * 1024 * 1024;
export const ratios = ['auto','1:1','3:2','2:3','16:9','9:16'];

export function imagePrompt(text, ratio) {
  const shape = ratio === 'auto' ? '根据画面选择合适的比例' : '请尽量采用 ' + ratio + ' 的画面比例';
  return '请用 Codex 内置的图片生成工具（image_generation）生成一张图片。' + shape +
    '。不要调用外部服务、命令或代码绘图。完成后用一句话简述，不要输出路径、链接或图片数据。工具不可用时说明原因。\n\n' + text;
}

// Only the app-server image event can supply data. Never resolve paths from
// markdown or request bodies. Newer Codex versions may emit a savedPath
// alongside a fileId instead of sending base64 inline.
function savedImage(path, threadId, home) {
  if (typeof path !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(threadId)) return;
  const folder = resolve(home,'generated_images',threadId);
  if (dirname(path) !== folder || realpathSync(path) !== path) return;
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > maxBytes) return;
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd,bytes,0,stat.size,0) === stat.size) return bytes;
  } finally { closeSync(fd); }
}

export function generatedImage(item, threadId, home = process.env.CODEX_HOME || join(homedir(),'.codex')) {
  if (item?.type !== 'imageGeneration' || item.failure || item.status !== 'completed') return;
  let content;
  if (typeof item.result === 'string' && item.result) {
    if (item.result.length > maxBytes * 4 / 3 + 64) return;
    const data = item.result.replace(/^data:image\/(png|jpeg|webp);base64,/, '');
    content = Buffer.from(data,'base64');
  } else {
    try { content = savedImage(item.savedPath,threadId,home); } catch { return; }
  }
  if (!content || content.length > maxBytes) return;
  const mime = imageType(content);
  if (mime) return {mime,content};
}

// File extensions and browser-supplied content types are not reliable.
export function imageType(content) {
  if (content.length < 24) return;
  const header = content.subarray(0,12).toString('hex');
  if (header.startsWith('89504e470d0a1a0a0000000d') && content.toString('latin1',12,16) === 'IHDR') {
    return 'image/png';
  }
  if (header.startsWith('ffd8ff')) return 'image/jpeg';
  if (header.startsWith('52494646') && header.endsWith('57454250')) return 'image/webp';
}

export function imageHistory(db,userId) {
  return db.prepare(`SELECT m.id, m.conversation_id AS conversationId, c.title, m.created,
    substr(m.text,1,100) AS caption FROM messages m JOIN chat_images i ON i.message_id=m.id
    JOIN conversations c ON m.conversation_id=c.id AND m.user_id=c.user_id
    WHERE m.user_id=? ORDER BY m.created DESC, m.rowid DESC LIMIT 30`).all(userId);
}
