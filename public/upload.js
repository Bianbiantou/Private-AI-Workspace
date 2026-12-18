// A draft owns its File objects. Keep the last confirmed offset across a retry
// without persisting file data or upload credentials in browser storage.
const pending = new WeakMap();
const chunkSize = /^(slow-)?[23]g$/.test(navigator.connection?.effectiveType) ? 512 * 1024 : 4 * 1024 * 1024;

export function discardUpload(api,file) {
  const upload = pending.get(file);
  if (!upload) return;
  pending.delete(file);
  // The server also expires abandoned drafts if this tab is offline.
  void api('chats/uploads/discard',{id:upload.id}).catch(() => {});
}

export async function sendWithFiles(api, message, files, onProgress, signal) {
  const {conversationId} = message;
  const total = files.reduce((sum, file) => sum + file.size, 0);
  const attachmentIds = [];
  let sent = 0;
  const report = () => onProgress?.(Math.floor(sent * 100 / total));
  for (const file of files) {
    let upload = pending.get(file);
    if (!upload || upload.conversationId !== conversationId || attachmentIds.includes(upload.id)) {
      upload = {id:crypto.randomUUID(), conversationId, offset:0};
      pending.set(file,upload);
    }
    sent += upload.offset;
    report();
    while (upload.offset < file.size) {
      signal?.throwIfAborted();
      const part = file.slice(upload.offset, upload.offset + chunkSize);
      let ack;
      try {
        ack = await api('chats/uploads',part,{
          'X-Conversation-Id':conversationId, 'X-Upload-Id':upload.id,
          'X-File-Name':encodeURIComponent(file.name),
          'X-Upload-Size':String(file.size), 'X-Upload-Offset':String(upload.offset)
        },signal);
      } catch (error) {
        if (error.status === 409 || error.status === 404) pending.delete(file);
        throw error;
      }
      if (ack.id !== upload.id || ack.offset !== upload.offset + part.size) {
        pending.delete(file);
        throw new Error('服务器确认的文件进度不匹配，请重新发送。');
      }
      upload.offset = ack.offset;
      sent += part.size;
      report();
    }
    attachmentIds.push(upload.id);
  }
  signal?.throwIfAborted();
  // Once queued, retry the exact same request if the response was lost.
  try {
    const result = await api('chats/send',{...message,attachmentIds});
    for (const file of files) pending.delete(file);
    return result;
  } catch (error) {
    if (error.status === 404 || error.status === 409) for (const file of files) pending.delete(file);
    throw error;
  }
}
