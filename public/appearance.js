// Runs before the stylesheets. No preference is written until the user chooses it.
(() => {
  const root = document.documentElement;
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const quiet = matchMedia('(prefers-reduced-motion: reduce)');
  const colors = {default:'默认',blue:'海蓝',green:'松绿',violet:'紫藤',rose:'蔷薇',orange:'橘子'};
  let scheme = 'system', auto = true, color = 'default';
  try {
    const value = localStorage.getItem('paw.appearance');
    if (value === 'light' || value === 'dark') scheme = value;
    auto = localStorage.getItem('paw.launch') !== 'off';
    const saved = localStorage.getItem('paw.accent');
    if (Object.hasOwn(colors,saved)) color = saved;
  } catch { /* Private browsing may block preferences. */ }
  function apply() {
    root.dataset.scheme = scheme;
    root.dataset.accent = color;
    root.dataset.theme = scheme === 'system' ? (dark.matches ? 'dark' : 'light') : scheme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = root.dataset.theme==='dark' ? '#121218' : '#f7f7fa';
  }
  apply();
  dark.addEventListener?.('change', apply);
  const entering = location.search === '?enter';
  if (entering) {
    history.replaceState(history.state,'',location.pathname);
    if (!quiet.matches) {
      root.dataset.arrival = 'signed-in';
      setTimeout(()=>delete root.dataset.arrival,1250);
    }
  }
  const nav = performance.getEntriesByType?.('navigation')?.[0];
  if (auto && !entering && !quiet.matches && !document.hidden &&
      (!nav || nav.type === 'navigate') && typeof Path2D === 'function') {
    root.dataset.launch = 'pending';
    // Never make the application depend on the graphics module arriving.
    setTimeout(() => {
      if (root.dataset.launch === 'pending') delete root.dataset.launch;
    }, 800);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const settings = document.createElement('dialog');
    settings.className = 'appearance';
    settings.setAttribute('aria-labelledby','appearance-title');
    settings.innerHTML = `
      <div class="look-head"><h2 id="appearance-title">外观</h2>
        <button type="button" class="icon-btn" aria-label="关闭外观设置">×</button></div>
      <fieldset class="schemes"><legend>主题</legend>
        <label><input type="radio" name="scheme" value="system"><span><i></i>跟随系统</span></label>
        <label><input type="radio" name="scheme" value="light"><span><i></i>浅色</span></label>
        <label><input type="radio" name="scheme" value="dark"><span><i></i>深色</span></label>
      </fieldset>
      <fieldset class="colors"><legend>主题色</legend></fieldset>
      <label class="auto-play">打开时播放启动动画<input type="checkbox" role="switch"></label>
      <p class="motion-note" hidden>系统已开启减少动态效果，启动动画已暂停。</p>
      <p role="status" class="pref-warning" hidden>浏览器限制了存储，偏好只在当前页面生效。</p>
      <button type="button" class="replay" data-replay><img src="/mark.svg" width="19" height="19" alt="">重播启动动画</button>`;
    document.body.append(settings);
    const box = settings.querySelector('[role=switch]');
    const replay = settings.querySelector('[data-replay]');
    const radios = settings.querySelectorAll('[name=scheme]');
    for (const [value,name] of Object.entries(colors)) {
      const label = document.createElement('label');
      label.dataset.accent = value;
      const input = Object.assign(document.createElement('input'),{type:'radio',name:'accent',value,checked:value === color});
      input.onchange = () => {
        color = value;
        apply();
        save('paw.accent',color === 'default' ? null : color);
      };
      label.append(input, name);
      settings.querySelector('.colors').append(label);
    }
    const open = () => { if (!settings.open) settings.showModal(); };
    const updateMotion = () => {
      const unavailable = typeof Path2D !== 'function' || !root.hasAttribute('data-fold');
      box.disabled = replay.disabled = quiet.matches || unavailable;
      const watch = document.querySelector('.watch[data-replay]');
      if (watch) watch.hidden = replay.disabled;
      box.checked = auto && !box.disabled;
      settings.querySelector('.motion-note').hidden = !quiet.matches;
      for (const button of document.querySelectorAll('.brand[data-replay],.emblem[data-replay]')) {
        button.title = replay.disabled ? '外观设置' : '重播启动动画';
        button.setAttribute('aria-label',(button.matches('.brand') ? 'PAW · ' : '')+button.title);
      }
    };
    function save(key,value) {
      try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key,value);
      } catch { settings.querySelector('.pref-warning').hidden=false; }
    }
    for (const radio of radios) {
      radio.checked = radio.value === scheme;
      radio.onchange = () => {
        scheme = radio.value;
        apply();
        save('paw.appearance',scheme==='system' ? null : scheme);
      };
    }
    box.onchange = () => {
      auto = box.checked;
      save('paw.launch',auto ? null : 'off');
    };
    settings.querySelector('.icon-btn').onclick = () => settings.close();
    settings.addEventListener('click', event => {
      if (event.target !== settings) return;
      const rect = settings.getBoundingClientRect();
      if (event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom) settings.close();
    });
    quiet.addEventListener?.('change',updateMotion);
    updateMotion();
    document.addEventListener('click',event => {
      if (event.target.closest('[data-appearance]')) return open();
      if (!event.target.closest('[data-replay]')) return;
      if (replay.disabled) return open();
      if (settings.open) settings.close();
      document.dispatchEvent(new Event('paw-replay'));
    });
  });
})();
