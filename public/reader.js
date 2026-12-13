const $ = id => document.getElementById(id);
const downloadUrl = file => '/api/files/' + file.id + '?download=1';
const size = bytes => bytes < 1024 ? bytes + ' B' : bytes < 1048576 ?
  (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';

export function setupReader(api,drawReply) {
  const reader = $('reader'), body = $('reader-body'), copy = $('reader-copy');
  let revision = 0;
  $('reader-close').onclick = () => reader.close();
  reader.onclose = () => {
    if (reader.open) return;
    revision++;
    body.replaceChildren();
    $('reader-name').textContent = '';
    $('reader-download').removeAttribute('href');
  };
  reader.onclick = event => {
    if (event.target !== reader) return;
    const r = reader.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) reader.close();
  };
  copy.onclick = async () => {
    const ticket = revision;
    try {
      await window.navigator.clipboard.writeText(body.innerText || body.textContent);
      if (ticket === revision) copy.textContent = '已复制';
    } catch {
      if (ticket === revision) copy.textContent = '请长按正文复制';
    }
  };
  async function open(file) {
    const ticket = ++revision;
    const current = () => reader.open && reader.isConnected && ticket === revision;
    $('reader-name').textContent = file.name;
    $('reader-download').href = downloadUrl(file);
    copy.textContent = '复制正文';
    copy.disabled = true;
    body.textContent = '正在读取正文…';
    reader.showModal();
    body.scrollTop = 0;
    try {
      const {text} = await api('files/' + file.id + '?preview=1');
      if (!current()) return;
      const rendered = text && file.preview === 'markdown' ? await drawReply(text,'completed') : null;
      if (!current()) return;
      if (rendered?.textContent.trim()) body.replaceChildren(rendered);
      else {
        const plain = document.createElement('pre');
        plain.className = 'plain-reply';
        plain.textContent = text || '文件内容为空。';
        body.replaceChildren(plain);
      }
      copy.disabled = !text;
    } catch (error) {
      if (current()) body.textContent = '无法预览。' + error.message;
    }
  }

  function bind(link,file) {
    link.href = downloadUrl(file);
    if (!file.preview) {
      link.download = file.name;
      return;
    }
    link.removeAttribute('download');
    link.setAttribute('aria-haspopup','dialog');
    link.onclick = event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      return open(file);
    };
  }

  return (reply,assets = {}) => {
    const files = Object.values(assets);
    const byUrl = new Map(files.map(file => [downloadUrl(file),file]));
    for (const link of reply.querySelectorAll('.markdown a[href]')) {
      const file = byUrl.get(link.getAttribute('href'));
      if (file) bind(link,file);
    }
    for (const file of files) {
      const card = $('reply-attachment').content.firstElementChild.cloneNode(true);
      const download = card.querySelector('.attachment-download');
      download.href = downloadUrl(file);
      download.setAttribute('aria-label','下载 ' + file.name);
      bind(card.querySelector('.attachment-open'),file);
      card.querySelector('strong').textContent = file.name;
      card.querySelector('small').textContent = size(file.size) + (file.preview ? ' · 阅读正文' : ' · 下载文件');
      reply.append(card);
    }
    if (reply.querySelector('.markdown a:not([href])')) {
      const hint = document.createElement('p');
      hint.className = 'subtle';
      hint.textContent = '有链接无法打开。若附件已丢失，可以请 Codex 在对话里直接贴出正文。';
      reply.append(hint);
    }
  };
}
