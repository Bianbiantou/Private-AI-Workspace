// Render only in the current document. Clear the codes before navigating or entering the back/forward cache.
export function showRecovery(container, codes, finish, next = '我已安全保存') {
  const list = document.createElement('div');
  list.id = 'backup-codes';
  for (const value of codes) {
    const code = document.createElement('code');
    code.textContent = value;
    list.append(code);
  }
  const copy = document.createElement('button');
  copy.id = 'copy-codes';
  copy.type = 'button';
  copy.className = 'outline wide';
  copy.textContent = '复制恢复码';
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText([...list.children].map(node => node.textContent).join('\n'));
      copy.textContent = '已复制，请妥善保管';
    } catch { copy.textContent = '无法复制，请手动保存'; }
  };
  const done = document.createElement('button');
  done.type = 'button';
  done.id = 'continue';
  done.className = 'primary wide';
  done.textContent = next;
  const warn = event => {
    event.preventDefault();
    event.returnValue = true;
  };
  const clear = () => {
    list.replaceChildren();
    window.removeEventListener('beforeunload',warn);
    window.removeEventListener('pagehide',clear);
  };
  done.onclick = () => { clear(); finish(); };
  container.append(list,copy,done);
  window.addEventListener('beforeunload',warn);
  window.addEventListener('pagehide',clear);
  return clear;
}
