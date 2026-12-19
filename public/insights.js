const $ = id => document.getElementById(id);
const number = new Intl.NumberFormat('zh-CN');
const format = n => n == null ? '—' : number.format(n);
const resetTime = new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Taipei',month:'numeric',day:'numeric',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const day = 86400000;
const note = text => el('p',text,'usage-note');
const el = (tag,text = '',cls = '') => Object.assign(document.createElement(tag),{textContent:text,className:cls});
const button = (text,run,cls) => Object.assign(el('button',text,cls),{type:'button',onclick:run});
const dateLabel = at => {
  const date = new Date(at + day / 3);
  return (date.getUTCMonth()+1) + '/' + date.getUTCDate();
};
export const deltaLabel = delta => delta == null ? '未上报' : delta === 0 ? '未见变化' : '约 ' + delta + '%';

function quotaPanel(limits) {
  const area = el('div','','limits');
  for (const [title,window] of [['Codex 周额度',limits?.week],['5 小时额度',limits?.fiveHours]]) {
    if (!window && title.startsWith('5')) continue;
    const box = el('div');
    const head = el('div','','between');
    head.append(el('span',title),el('strong',window ? '已用 ' + window.used + '%' : '未上报'));
    box.append(head);
    if (window) {
      const bar = Object.assign(el('progress'),{max:100,value:window.used});
      bar.setAttribute('aria-label',title);
      box.append(bar,note(window.reset ? resetTime.format(window.reset) + ' 重置' : '暂无重置时间'));
    }
    area.append(box);
  }
  return area;
}

const metrics = [['conversations','活跃对话'],['messages','发送消息'],['tokens','Token'],['images','生成图片'],['weekDelta','周额度']];
const compact = new Intl.NumberFormat('zh-CN',{notation:'compact',maximumFractionDigits:1});
function metricValue(key,value) {
  if (value == null) return '—';
  if (key === 'weekDelta') return value ? '≈' + value + '%' : '不变';
  return value >= 10000 ? compact.format(value) : format(value);
}
function trends(data, metric, select) {
  const {start,days,activity,total} = data;
  const panel = el('section','','trends');
  const keys = el('div','','metric-keys');
  for (const [key,name] of metrics) {
    const tab = button('',() => select(key));
    tab.append(el('span',name),el('strong',metricValue(key,total[key])));
    tab.title = key === 'weekDelta' ? '按所选日期累计估算' : format(total[key]);
    tab.setAttribute('aria-pressed',String(key === metric));
    keys.append(tab);
  }
  const slots = new Map(activity.map(row => [row.slot,row]));
  const chart = el('div','','day-bars');
  const peak = Math.max(1,...activity.map(row => row[metric] ?? 0));
  const readout = el('div','','chart-focus');
  const name = metrics.find(([key]) => key === metric)[1];
  let current;
  for (let slot=0; slot<days; slot++) {
    const row = slots.get(slot);
    const value = row ? row[metric] : 0;
    const date = dateLabel(start + day*slot);
    const measure = metric === 'weekDelta' ? (row ? deltaLabel(value) : '无消息') : value == null ? '未上报' : format(value);
    const label = date + ' · ' + name + ' ' + measure;
    const dayButton = button('',activate);
    function activate() {
      current?.removeAttribute('aria-current');
      current = dayButton;
      dayButton.setAttribute('aria-current','true');
      readout.textContent = label;
    }
    dayButton.onfocus = dayButton.onpointerenter = activate;
    dayButton.setAttribute('aria-label',label);
    const bar = el('i');
    bar.style.height = Math.max(2, (value ?? 0) / peak * 100) + '%';
    if (!value) bar.className = 'empty';
    dayButton.append(bar);
    if (days === 7 || slot === days-1 || slot % 6 === 0) dayButton.append(el('span',date));
    chart.append(dayButton);
    if (slot === days-1) activate();
  }
  panel.append(keys,readout,chart,
    note('已完成 ' + total.completed + '　待回复 ' + total.pending + '　失败 ' + total.failed + '　已停止 ' + total.stopped));
  return panel;
}

function breakdown(data,mode,choose,select) {
  const panel = el('section','','breakdown');
  const tabs = el('div','','breakdown-tabs');
  for (const [key,title] of [['models','模型'],['conversations','对话']]) {
    const tab = button(title + ' (' + data[key].length + ')',() => select(key));
    tab.setAttribute('aria-pressed',String(key === mode));
    tabs.append(tab);
  }
  panel.append(tabs);
  const models = mode === 'models';
  if (!data[mode].length) {
    panel.append(note('这段时间还没有发送消息。'));
    return panel;
  }
  const header = el('div','','usage-line columns');
  for (const name of [models ? '模型 / 活跃对话' : '对话 / 模型','消息','Token','周额度估算']) header.append(el('span',name));
  panel.append(header);
  const rows = data[mode];
  let count = 0;
  const more = button('显示更多对话',appendPage,'link');
  function appendPage() {
    more.remove();
    for (const row of rows.slice(count,count+30)) {
      const line = models ? el('div','','usage-line') : button('',() => choose(row),'usage-line');
      const detail = el('div');
      const title = models ? row.model : row.title;
      detail.append(el('strong',title),el('small',models ? row.conversations + ' 个对话' : row.models.split(',').join(' · ')));
      line.title = title + ' · 已采样 ' + row.sampled + '/' + row.messages + ' 条';
      const usage = el('span',deltaLabel(row.weekDelta));
      if (row.sampled && row.sampled < row.messages) usage.append(el('small',row.sampled + '/' + row.messages + ' 条'));
      line.append(detail,el('span',format(row.messages)),el('span',format(row.tokens)),usage);
      panel.append(line);
    }
    count += 30;
    if (count < rows.length) panel.append(more);
  }
  appendPage();
  return panel;
}

export function imageButton(message) {
  const src = '/api/images/' + message.id;
  const image = Object.assign(el('img'),{src,alt:message.caption || message.text.slice(0,100),loading:'lazy',decoding:'async'});
  const open = button('',() => {
    const preview = $('preview');
    preview.querySelector('img').src = src;
    preview.querySelector('img').alt = image.alt;
    preview.querySelector('a').href = src + '?download';
    preview.showModal();
  },'image-thumb');
  open.setAttribute('aria-label','预览图片 · ' + image.alt);
  open.append(image);
  image.onerror = () => { open.textContent = '图片加载失败'; open.disabled = true; };
  return open;
}

export function setupInsights({api,choose,create,closeDrawer,current}) {
  const dialog = $('explore'), body = $('explore-body');
  let days = 7, metric = 'messages', mode = 'models', request = 0;
  const close = () => { request++; dialog.close(); };
  const visit = row => { close(); return choose(row); };
  function render(data) {
    const {total,limits} = data;
    const active = current();
    const shared = el('section','','shared-quota');
    shared.append(quotaPanel(limits),note('共享账号当前用量 · UTC+8' +
      (limits ? ' · 更新于 ' + resetTime.format(limits.at) : ' · 暂时无法获取额度')));
    if (active?.messages) {
      const line = el('div','','active-summary');
      line.append(el('strong','当前对话 · ' + active.title),el('span','累计 ' + active.messages + ' 条 · ' +
        (active.tokens ? format(active.tokens) + ' Token · ' : '') + '本周期 ' + deltaLabel(active.weekDelta)));
      shared.append(line);
    }
    const section = el('section','','personal-usage');
    const title = el('div','','between');
    title.append(el('h3','我的用量'),note(dateLabel(data.start) + ' – ' + dateLabel(data.start + (days-1)*day)));
    const swapMetric = key => {
      metric = key;
      section.querySelector('.trends').replaceWith(trends(data,metric,swapMetric));
      section.querySelector('.metric-keys [aria-pressed=true]').focus({preventScroll:true});
    };
    const swapMode = key => {
      mode = key;
      section.querySelector('.breakdown').replaceWith(breakdown(data,mode,visit,swapMode));
      section.querySelector('.breakdown-tabs [aria-pressed=true]').focus({preventScroll:true});
    };
    const help = note('按发送日统计。' + total.measured + '/' + total.messages + ' 条有 Token 记录，' +
      total.sampled + '/' + total.messages + ' 条有周额度采样。周额度按所选日期累计，可能跨多个周期。每轮按账号百分比变化估算，受取整和其他设备影响。并发、跨重置或缺少数据的轮次不计入。');
    section.append(title,trends(data,metric,swapMetric),breakdown(data,mode,visit,swapMode),help);
    body.replaceChildren(shared,section);
  }
  function gallery(images) {
    const head = el('div','','gallery-head');
    head.append(note(images.length ? '最近生成的图片 · 最多 30 张' : '生成的图片会保存在这里。'),
      button('创建图片',() => { close(); create(); },'primary compact'));
    const grid = el('div','','gallery');
    for (const item of images) {
      const entry = el('div');
      entry.append(imageButton(item),button(item.title,() => visit({id:item.conversationId,title:item.title}),'image-source'));
      grid.append(entry);
    }
    if (!images.length) grid.append(el('p','也可以在对话输入框中点图片图标，选择画面比例后描述想看到的内容。','gallery-empty'));
    body.replaceChildren(head,grid);
  }
  async function open(kind) {
    const ticket = ++request;
    const usage = kind === 'usage';
    closeDrawer();
    $('explore-title').textContent = usage ? '用量分析' : '我的图片';
    $('range').hidden = !usage;
    for (const tab of $('range').children) tab.setAttribute('aria-pressed',String(Number(tab.dataset.days) === days));
    body.replaceChildren(note('正在加载…'));
    body.scrollTop = 0;
    if (!dialog.open) dialog.showModal();
    try {
      const data = await api(usage ? 'usage?days=' + days : 'images');
      if (ticket !== request || !dialog.open || !dialog.isConnected) return;
      if (usage) render(data);
      else gallery(data);
    } catch (error) {
      if (ticket === request && dialog.open) body.replaceChildren(note(error.message),button('重试',() => open(kind),'link'));
    }
  }
  $('preview-close').onclick = () => $('preview').close();
  $('preview').onclose = () => $('preview').querySelector('img').removeAttribute('src');
  $('explore-close').onclick = close;
  for (const node of [dialog,$('preview')]) {
    node.onclick = event => {
      if (event.target !== node) return;
      const r = node.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) node.close();
    };
  }
  for (const tab of $('range').children) tab.onclick = () => { days = Number(tab.dataset.days); return open('usage'); };
  $('open-usage').onclick = () => open('usage');
  $('thread-usage').onclick = () => { mode = 'conversations'; return open('usage'); };
  $('open-images').onclick = () => open('images');
}
