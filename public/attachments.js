// Keep all draft bytes in the current tab. Only a submitted message uploads files.
const $ = id => document.getElementById(id);
const element = (tag, className, textContent = '') => Object.assign(document.createElement(tag),{className,textContent});
const canPreview = file => file.size <= 20 * 1024 ** 2 && /^image\/(?:png|jpeg|gif|webp)$/.test(file.mime || file.type);
const total = files => files.reduce((sum,file) => sum + file.size,0);
function sizeLabel(size) {
  if (size < 1024) return size + ' B';
  return size < 1024 ** 2 ? Math.ceil(size / 1024) + ' KiB' : (size / 1024 ** 2).toFixed(1) + ' MiB';
}
function validate(files) {
  if (files.length > 12) return '每条消息最多添加 12 个附件。';
  if (total(files) > 600 * 1024 ** 2) return '每条消息的附件合计不能超过 600 MiB。';
  for (const file of files) {
    if (!file.size) return '请添加非空文件，文件夹请先打包。';
    if (!file.name.trim() || file.name === '.' || file.name === '..' || new Blob([file.name]).size > 240 ||
        /[\\/:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(file.name)) {
      return '文件名过长或包含无效字符，请重命名后添加。';
    }
  }
}

function fileCard(file, src, download) {
  const card = element('div','input-file');
  card.title = file.name;
  const type = file.name.match(/\.([a-z0-9]{1,5})$/i)?.[1].toUpperCase();
  const badge = element('span','input-badge',type || '文件');
  if (src) {
    const button = element('button','input-preview');
    button.type = 'button';
    button.setAttribute('aria-label','预览 ' + file.name);
    const image = Object.assign(document.createElement('img'),{alt:'',decoding:'async',loading:'lazy'});
    image.onerror = () => button.replaceWith(badge);
    image.src = src;
    button.append(image);
    button.onclick = () => {
      const preview = $('preview');
      Object.assign(preview.querySelector('img'),{src,alt:file.name});
      const link = preview.querySelector('a');
      link.href = download || src;
      link.download = file.name;
      preview.addEventListener('close',() => { link.download = ''; link.removeAttribute('href'); },{once:true});
      preview.showModal();
    };
    card.append(button);
  } else card.append(badge);
  const label = element(download ? 'a' : 'span','input-description');
  if (download) {
    label.href = download;
    label.download = file.name;
  }
  label.append(element('bdi','input-name',file.name),element('small','input-size',sizeLabel(file.size) + (download ? ' · 下载' : '')));
  card.append(label);
  return card;
}

export function inputFiles(files) {
  const row = element('div','input-history');
  for (const file of files) {
    const href = '/api/files/input/' + encodeURIComponent(file.id);
    row.append(fileCard(file,canPreview(file) ? href + '?preview=1' : '',href));
  }
  return row;
}

export function setupAttachments(changed) {
  const root = $('chat'), input = $('chat-input'), row = $('chat-attachments'), error = $('chat-error');
  const toggle = $('chat-add-file'), menu = $('chat-attach-menu'), overlay = $('chat-drop');
  const status = $('chat-upload-status'), bar = $('chat-upload-progress');
  const previews = new Map();
  let files = [], busy = false;
  function progress(percent) {
    if (!files.length || !busy) return;
    if (!status.hidden && bar.value === percent) return;
    status.hidden = false;
    bar.value = percent;
    $('chat-upload-cancel').hidden = percent === 100;
    status.querySelector('small').textContent = percent === 100 ? '上传完成，正在发送…'
      : '正在上传 ' + files.length + ' 个附件 · ' + sizeLabel(total(files)) + ' · ' + percent + '%';
  }
  function showMenu(show) {
    menu.hidden = !show;
    toggle.setAttribute('aria-expanded',String(show));
  }
  function restore(next = []) {
    showMenu(false);
    files = next;
    status.hidden = true;
    for (const [file,url] of previews) {
      if (files.includes(file)) continue;
      window.URL.revokeObjectURL(url);
      previews.delete(file);
    }
    row.hidden = !files.length;
    row.replaceChildren(...files.map((file,i) => {
      if (canPreview(file) && !previews.has(file) && window.URL.createObjectURL) {
        previews.set(file,window.URL.createObjectURL(file));
      }
      const card = fileCard(file,previews.get(file));
      const remove = element('button','input-remove','×');
      remove.type = 'button';
      remove.setAttribute('aria-label','移除 ' + file.name);
      remove.onclick = () => {
        if (busy) return;
        restore(files.filter((_,index) => index !== i));
        error.textContent = '';
        changed(file);
        (row.children[Math.min(i,files.length - 1)]?.querySelector('.input-remove') || input).focus();
      };
      card.append(remove);
      return card;
    }));
  }
  function add(incoming) {
    if (busy || !incoming.length) return;
    const next = [...new Set([...files,...incoming])];
    error.textContent = validate(next) || '';
    if (error.textContent) return;
    restore(next);
    changed();
    row.scrollLeft = row.scrollWidth;
    if (!window.matchMedia?.('(pointer:coarse)').matches) input.focus();
  }
  toggle.onclick = () => showMenu(menu.hidden);
  document.addEventListener('click',event => {
    if (!toggle.parentElement.contains(event.target)) showMenu(false);
  });
  document.addEventListener('focusin',event => {
    if (!toggle.parentElement.contains(event.target)) showMenu(false);
  });
  document.addEventListener('keydown',event => {
    if (event.key !== 'Escape') return;
    overlay.hidden = true;
    if (!menu.hidden) {
      showMenu(false);
      toggle.focus();
    }
  });
  for (const kind of ['files','images']) {
    const picker = $('chat-' + kind);
    $('chat-pick-' + kind).onclick = () => {
      showMenu(false);
      picker.click();
    };
    picker.onchange = () => {
      const incoming = [...picker.files];
      picker.value = '';
      add(incoming);
    };
  }
  function canAttach() {
    return !busy && !root.hidden && !root.classList.contains('sidebar-open') && !document.querySelector('dialog[open]');
  }
  document.addEventListener('paste',event => {
    if (!canAttach()) return;
    if (event.target !== input && event.target.closest?.('input,textarea,[contenteditable=true]')) return;
    const data = event.clipboardData;
    const incoming = data?.files?.length ? data.files
      : [...(data?.items || [])].filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
    if (!incoming.length) return;
    event.preventDefault();
    add(incoming);
  });
  document.addEventListener('dragover',event => {
    if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
    event.preventDefault();
    overlay.hidden = !canAttach() || !root.contains(event.target);
    event.dataTransfer.dropEffect = overlay.hidden ? 'none' : 'copy';
  });
  document.addEventListener('dragleave',event => { if (!event.relatedTarget) overlay.hidden = true; });
  window.addEventListener('blur',() => { overlay.hidden = true; });
  document.addEventListener('drop',event => {
    overlay.hidden = true;
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    if (!canAttach() || !root.contains(event.target)) return;
    if ([...(event.dataTransfer.items || [])].some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
      error.textContent = '文件夹请先打包后再添加。';
      return;
    }
    add(event.dataTransfer.files);
  });
  return {
    get files() { return files; },
    restore, progress,
    set busy(value) {
      if (value === busy) return;
      busy = value;
      if (busy) showMenu(false);
      toggle.disabled = busy;
      for (const button of row.querySelectorAll('button')) button.disabled = busy;
      if (busy) progress(0);
      else status.hidden = true;
    }
  };
}
