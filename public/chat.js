// Shared by the personal and signed-in chat pages. Neither messages nor account
// identifiers are stored by the view.
const prompts = [
  ['整理资料','请帮我把下面的材料整理成一份简明摘要，列出结论和待办事项。','M6 3h8l5 5v11q0 2-2 2H6q-2 0-2-2V5q0-2 2-2Zm7 0v6h6M8 13h7m-7 4h5'],
  ['制定计划','我想完成下面的目标，请帮我拆成可执行的步骤，并标出先后顺序。','M10 6h11M10 12h11M10 18h11M3 6l1.7 1.7L7 4.5M3 12l1.7 1.7L7 10.5M3 18l1.7 1.7L7 16.5'],
  ['编写代码','请帮我实现以下功能，给出可运行的代码并解释关键步骤。','M7 6l-5 6 5 6m10-12 5 6-5 6m-3-15-4 18'],
  ['寻找灵感','围绕下面的主题，帮我想出三个方向不同的创意，各举一个具体例子。','M10 3q0 8-8 9 8 1 8 9 1-8 8-9-7-1-8-9Zm9-1v6m-3-3h6m-3 11v5m-2.5-2.5h5']
];

function icon(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('class','line-icon');
  svg.setAttribute('aria-hidden','true');
  const line = document.createElementNS(svg.namespaceURI,'path');
  line.setAttribute('d',path);
  svg.append(line);
  return svg;
}

export function copyReply(text, toast) {
  const copy = document.createElement('button');
  copy.className = 'copy-reply';
  copy.type = 'button';
  copy.title = '复制回复';
  copy.setAttribute('aria-label',copy.title);
  copy.append(icon('M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2ZM4 16q-1-1-1-2V5q0-2 2-2h9q1 0 2 1'));
  copy.onclick = async () => {
    try {
      await window.navigator.clipboard.writeText(text);
      toast('已复制回复。');
    } catch { toast('复制失败，请选择文字复制。'); }
  };
  return copy;
}

export function resizeInput(input) {
  // CSS supplies the minimum for an empty textarea in each layout.
  input.style.height = 'auto';
  if (input.value) input.style.height = input.scrollHeight + 'px';
}

const effortLabels = {low:'低',medium:'中',high:'高',xhigh:'很高',max:'Max',ultra:'Ultra',persistent:'Persistent'};
export const effortLabel = value => effortLabels[value] || value;

// Codex accepts one effort per turn. Keep the ordinary choice in the draft
// while Persistent overrides it, so switching back never loses the selection.
export function setupModelPicker(model, effort, toggle, onChange) {
  let models = [], pending;
  const persistent = () => toggle.getAttribute('aria-checked') === 'true';
  function syncDisabled() {
    toggle.disabled = model.disabled || !effort.options.length;
    effort.disabled = model.disabled || persistent();
  }
  function setPersistent(enabled) {
    toggle.setAttribute('aria-checked', String(!toggle.hidden && enabled));
    syncDisabled();
  }
  function fill(select, options, value) {
    select.replaceChildren(...options.map(([value,textContent]) =>
      Object.assign(document.createElement('option'), {value,textContent})));
    if (options.some(([id]) => id === value)) select.value = value;
  }
  function showEfforts(preferred, enabled) {
    const selected = models.find(item => item.id === model.value);
    const levels = selected?.efforts || [];
    const normal = levels.filter(value => value !== 'persistent');
    fill(effort, normal.map(value => [value,effortLabel(value)]),
      normal.includes(preferred) ? preferred : selected?.defaultEffort);
    toggle.hidden = !levels.includes('persistent');
    setPersistent(enabled || !normal.length);
  }
  model.onchange = () => { showEfforts(effort.value, false); onChange(); };
  effort.onchange = onChange;
  toggle.onclick = () => { setPersistent(!persistent()); onChange(); };
  return {
    setModels(catalog, placeholder = '暂无模型') {
      const previous = this.draft;
      models = catalog;
      fill(model, models.length ? models.map(item => [item.id,item.name]) : [['',placeholder]],
        models.find(item => item.isDefault)?.id);
      this.restore(previous);
    },
    set disabled(value) {
      model.disabled = value;
      syncDisabled();
    },
    get selection() {
      return {model:model.value, effort:persistent() ? 'persistent' : effort.value};
    },
    get draft() {
      return pending || {...this.selection, ...(persistent() && {baseEffort:effort.value})};
    },
    restore({model:id, effort:level, baseEffort} = {}) {
      // The initial catalog can arrive after the personal draft is loaded.
      pending = !models.length && id ? {model:id,effort:level,baseEffort} : null;
      const selected = models.find(item => item.id === id);
      if (selected) model.value = selected.id;
      showEfforts(baseEffort || level || effort.value, !!selected && level === 'persistent');
      return !!pending || (!!selected && this.selection.effort === level);
    }
  };
}

export function setupChat({newChat, onSearch}) {
  const root = document.querySelector('.chat-layout');
  const $ = selector => root.querySelector(selector);
  const log = $('.transcript'), input = $('.composer textarea'), search = $('.search input');
  const list = $('.thread-list'), jump = $('#jump-latest');
  const phone = window.matchMedia?.('(max-width: 760px)') || {matches:false};
  let collapsed = false, atEnd = true;

  function sidebar(show, focus=false) {
    if (!phone.matches) collapsed = !show;
    root.classList.toggle('sidebar-open',phone.matches && show);
    root.classList.toggle('sidebar-closed',!phone.matches && !show);
    $('#menu').setAttribute('aria-expanded',String(show));
    $('.chat-shell').inert = phone.matches && show;
    if (focus) $(show ? '#close-sidebar' : '#menu').focus();
  }
  function closeDrawer() {
    if (phone.matches) sidebar(false);
  }
  function syncLatest() {
    const remaining = log.scrollHeight - log.clientHeight - log.scrollTop;
    atEnd = remaining < 4;
    jump.hidden = !log.dataset.conversation || remaining < 110;
  }
  function syncLayout() {
    sidebar(!phone.matches && !collapsed);
    resizeInput(input);
    syncLatest();
  }
  function syncViewport() {
    const viewport = window.visualViewport;
    if (root.hidden || !viewport || viewport.scale !== 1) return;
    root.style.setProperty('--chat-height',viewport.height + 'px');
    root.classList.toggle('short-chat',viewport.height < 490);
  }
  window.visualViewport?.addEventListener('resize',syncViewport);
  phone.addEventListener?.('change',syncLayout);
  if (window.ResizeObserver) {
    new window.ResizeObserver(() => {
      // Opening the keyboard should keep the last message in view unless
      // the reader has scrolled up to an earlier turn.
      if (atEnd && log.clientHeight) log.scrollTop = log.scrollHeight;
      syncLatest();
    }).observe(log);
    new window.ResizeObserver(() => resizeInput(input)).observe($('.compose-toolbar'));
  }
  log.addEventListener('scroll',syncLatest,{passive:true});
  jump.onclick = () => log.scrollTo({
    top:log.scrollHeight,
    behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
  });

  $('#menu').onclick = () => sidebar(true,true);
  $('#close-sidebar').onclick = $('#sidebar-backdrop').onclick = () => sidebar(false,true);
  $('#new-chat').onclick = $('#quick-new').onclick = newChat;
  $('#new-chat').setAttribute('aria-keyshortcuts','Control+Shift+O Meta+Shift+O');
  if (/Mac|iPhone|iPad/.test(window.navigator.platform)) {
    for (const key of root.querySelectorAll('kbd')) key.textContent = key.textContent.replace('Ctrl','⌘');
  }
  for (const [name, prompt, path] of prompts) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.prompt = prompt;
    button.title = prompt;
    button.append(icon(path),name);
    button.onclick = () => {
      if (input.readOnly || input.disabled || log.dataset.conversation) return;
      if (!input.value.trim()) {
        input.value = prompt + '\n';
        input.dispatchEvent(new window.Event('input',{bubbles:true}));
      }
      input.focus();
    };
    $('.starters').append(button);
  }

  search.oninput = onSearch;
  search.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      list.querySelector('.conversation')?.click();
    }
  };
  document.addEventListener('keydown',event => {
    if (root.hidden || event.isComposing || document.querySelector('dialog[open]')) return;
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      sidebar(true);
      search.focus();
      search.select();
    } else if (modifier && event.shiftKey && event.key.toLowerCase() === 'o') {
      event.preventDefault();
      newChat();
    } else if (event.key === 'Escape') {
      if (document.activeElement === search && search.value) {
        event.preventDefault();
        search.value = '';
        onSearch();
      } else if (root.classList.contains('sidebar-open')) sidebar(false,true);
      else if (document.activeElement === search) input.focus();
    }
  });

  // Avoid rebuilding the list when only the answers have changed.
  let signature;
  function renderList(rows, selected, choose) {
    const query = search.value.trim().toLowerCase();
    const visible = rows.filter(row => row.title.toLowerCase().includes(query));
    const key = JSON.stringify([selected,!!query,visible]);
    if (signature === key) return;
    signature = key;
    if ($('#count')) $('#count').textContent = visible.length || '';
    const nodes = visible.map(row => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'conversation';
      item.setAttribute('aria-current',selected === row.id ? 'page' : 'false');
      const title = document.createElement('span');
      title.textContent = item.title = row.title;
      item.append(title);
      if (row.status === 'running' || row.status === 'queued') {
        const flag = document.createElement('small');
        flag.dataset.status = row.status;
        flag.textContent = row.status === 'running' ? '处理中' : '排队中';
        item.append(flag);
      } else if (row.archived || ('remote_id' in row && !row.remote_id)) {
        const flag = document.createElement('small');
        flag.textContent = row.archived ? '已归档' : '待创建';
        item.append(flag);
      }
      item.onclick = () => choose(row);
      return item;
    });
    if (!nodes.length) {
      const empty = document.createElement('p');
      empty.textContent = query ? '没有匹配的对话' : '暂无对话记录';
      nodes.push(empty);
    }
    list.replaceChildren(...nodes);
  }
  syncLayout();
  syncViewport();
  return {closeDrawer, syncLatest, syncViewport, renderList};
}
