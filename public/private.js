import {setupChat, resizeInput, copyReply} from './chat.js';
import {showRecovery} from './recovery.js';
import {drawQR} from './qr.js';
const $ = id => document.getElementById(id);
const tools = {
  summary:{name:'表格汇总',accept:'.csv,.tsv,.xlsx',hint:'以首行为列名，统计数字、空白、合计和平均值。Excel 只读取第一张工作表的已保存值。'},
  convert:{name:'格式转换',accept:'.csv,.tsv,.xlsx',hint:'CSV 或 TSV 转为文本型 Excel，保留前导零。Excel 第一张工作表转为 CSV，不执行公式。'},
  extract:{name:'正文提取',accept:'.pdf,.docx',hint:'将文本文档提取为 TXT。PDF 最多 300 页，扫描件需要先做文字识别。'},
  checksum:{name:'文件校验',accept:'',hint:'计算文件的 SHA-256 校验值，方便核对两份文件是否完全相同。'}
};
const states = {queued:'排队中',running:'处理中',completed:'已完成',failed:'失败',cancelled:'已取消',interrupted:'已中断'};
const efforts = {low:'低',medium:'中',high:'高',xhigh:'很高',max:'最高',ultra:'极高'};
const active = job => ['running','queued'].includes(job.status);
const dates = new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const date = ms => dates.format(new Date(ms));
const size = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' :
  n >= 1024 ? Math.ceil(n / 1024) + ' KB' : n + ' B';
const duration = ms => ms >= 60000 ? Math.floor(ms / 60000) + ' 分 ' + Math.round(ms % 60000 / 1000) + ' 秒' :
  Math.max(.1,ms / 1000).toFixed(1) + ' 秒';
const el = (tag, text = '', cls = '') => Object.assign(document.createElement(tag),{className:cls,textContent:text});
const action = (text, run, cls = 'outline compact') => {
  const button = el('button',text,cls);
  button.type = 'button';
  button.onclick = () => perform(button,run);
  return button;
};
const between = (...nodes) => {
  const row = el('div','','row');
  row.append(...nodes);
  return row;
};
function label(text, note) {
  const box = el('div','','grow');
  box.append(el('strong',text),el('small',note));
  return box;
}
function badge(status) { return el('span',states[status], 'badge ' + status); }
const state = {
  me:null, view:'files', file:null, sending:false, transfer:null, disconnected:false, taskId:null, quota:null, page:0,
  cursors:[''], more:null, revision:0, events:null, expired:false, detail:null,
  query:'', filter:'all', listKey:null, detailRevision:0, detailKey:null,
  chatId:null, chatKey:'', chatModels:'', chatSending:false, chatRequest:null
};
let messageTimeout, refreshTimeout, searchTimeout, clearRecovery;
function toast(message) {
  window.clearTimeout(messageTimeout);
  $('toast').textContent = message;
  $('toast').hidden = false;
  messageTimeout = window.setTimeout(() => { if (!state.expired) $('toast').hidden = true; }, 3800);
}
function leave() {
  if (state.expired) return;
  state.expired = true;
  clearTimeout(searchTimeout);
  clearTimeout(refreshTimeout);
  state.events?.close();
  state.transfer?.abort();
  clearRecovery?.();
  document.body.replaceChildren();
  location.replace('/?enter');
}
async function api(path, data) {
  const headers = {};
  if (state.me) headers['X-PAW-Session'] = state.me.sessionId;
  const init = {headers};
  if (data !== undefined) {
    init.method = 'POST';
    headers['X-PAW-CSRF'] = state.me.csrf;
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(data);
  }
  const res = await fetch('/api/' + path,init);
  if (res.status === 401) {
    leave();
    throw new Error('请重新登录。');
  }
  if (!res.headers.get('content-type')?.startsWith('application/json')) {
    throw new TypeError('无法连接工作台，请检查网络和私网连接。');
  }
  const response = await res.json();
  if (!res.ok) throw new Error(response.error || '请求失败。');
  return response;
}
async function perform(button, run) {
  button.disabled = true;
  $('modal-error').textContent = '';
  try { await run(); }
  catch (e) {
    if (state.expired) return;
    if ($('modal').open) $('modal-error').textContent = e.message;
    else toast(e.message);
  } finally { button.disabled = false; }
}
function dialog(title) {
  state.detail = null;
  state.detailKey = null;
  $('modal-title').textContent = title;
  $('modal-error').textContent = '';
  $('modal-body').replaceChildren();
  if (!$('modal').open) $('modal').showModal();
  return $('modal-body');
}
function close() { $('modal').close(); }
$('modal').oncancel = event => { if ($('close').hidden) event.preventDefault(); };
$('close').onclick = close;
$('modal').onclose = () => {
  state.detail = null;
  $('modal-body').replaceChildren();
  $('modal-error').textContent = '';
};
function confirmAction(title,message,text,callback) {
  const body = dialog(title);
  const controls = el('div','','actions');
  controls.append(action('返回',close,'outline'),action(text,async () => {
    await callback();
    close();
    await refresh();
  },'danger'));
  body.append(el('p',message,'subtle'),controls);
}
function setMeters(q) {
  state.quota = q;
  $('quota-label').textContent = q.today + ' / ' + q.daily;
  $('quota-value').max = q.daily;
  $('quota-value').value = q.today;
  $('space-label').textContent = size(q.storage) + ' / ' + size(q.storageLimit);
  $('space-value').max = q.storageLimit;
  $('space-value').value = q.storage;
  $('queue-info').textContent = '排队和处理中 ' + q.pending + ' / ' + q.queue + ' · 额度每天在北京时间零点重置';
  updateRun();
}
const chosen = () => $('job-form').elements.tool.value;
function updateRun() {
  if (state.expired) return;
  const q = state.quota;
  const unavailable = !state.me?.runner.ready;
  let reason = unavailable ? '等待容器就绪' : '';
  if (q?.pending >= q?.queue) reason = '队列已满';
  if (q?.today >= q?.daily) reason = '已达今日额度';
  if (state.disconnected) reason = '等待重新连接';
  $('run').textContent = state.sending ? '正在上传…' : reason || '开始处理';
  $('run').classList.toggle('sending',state.sending);
  $('choice').setAttribute('aria-busy',String(state.sending));
  $('run').disabled = state.sending || !!reason || !state.file;
  $('drop').disabled = $('remove-choice').disabled = state.sending;
  $('sample').hidden = !!state.file || !['summary','convert'].includes(chosen());
  $('transfer').hidden = !state.sending;
  document.querySelector('.tool-grid').disabled = state.sending;
}
function chooseFile(file) {
  if (state.sending) return;
  $('job-error').textContent = '';
  const tool = tools[chosen()];
  const ext = file?.name.split('.').pop().toLowerCase();
  if (file && (!file.size || file.size > 16 * 1024 * 1024)) {
    $('job-error').textContent = '单个文件需在 1 字节至 16 MB 之间。';
    file = null;
  } else if (file && tool.accept && (!file.name.includes('.') || !tool.accept.split(',').includes('.' + ext))) {
    $('job-error').textContent = '请使用 ' + tool.accept.replaceAll(',', '、') + ' 格式的文件。';
    file = null;
  }
  state.file = file || null;
  state.taskId = file ? crypto.randomUUID() : null;
  $('choice').hidden = !file;
  $('drop').hidden = !!file;
  $('pick').value = '';
  $('filename').textContent = file?.name || '';
  $('filesize').textContent = file ? size(file.size) : '';
  updateRun();
}
function chooseTool() {
  const tool = tools[chosen()];
  $('tool-help').textContent = tool.hint;
  $('pick').accept = tool.accept;
  $('pick-hint').textContent = (tool.accept ? tool.accept.replaceAll(',', ' · ') : '任意文件') + '　最多 16 MB';
  chooseFile(state.file);
}
document.querySelector('.tool-grid').onchange = chooseTool;
$('pick').onchange = () => chooseFile($('pick').files[0]);
$('sample').onclick = () => chooseFile(new File(['\ufeff商品,金额\r\n铅笔,6\r\n笔记本,17\r\n'],'PAW-sample.csv',{type:'text/csv'}));
$('drop').onclick = () => $('pick').click();
$('remove-choice').onclick = () => chooseFile(null);
for (const type of ['dragover','drop']) document.addEventListener(type,e => e.preventDefault());
$('drop').ondragover = () => $('drop').classList.add('dragging');
$('drop').ondragleave = () => $('drop').classList.remove('dragging');
$('drop').ondrop = event => {
  $('drop').classList.remove('dragging');
  const files = event.dataTransfer.files;
  if (files.length !== 1) $('job-error').textContent = '每次请选择一个文件。';
  else chooseFile(files[0]);
};
function transferProgress(sent,total) {
  if (state.expired) return;
  const done = sent >= total;
  $('transfer-value').value = Math.floor(100 * sent / total);
  $('transfer-info').textContent = done ? '上传完成，等待服务器确认…' : size(sent) + ' / ' + size(total);
  $('abort-upload').hidden = done;
}
function upload() {
  return new Promise((resolve,reject) => {
    const xhr = state.transfer = new XMLHttpRequest();
    const file = state.file;
    const uncertain = '未收到服务器确认。请先检查「我的任务」，若没有记录，可在此页保留当前文件重试。';
    xhr.open('POST','/api/jobs');
    xhr.timeout = 90000;
    xhr.responseType = 'json';
    xhr.setRequestHeader('Content-Type','application/octet-stream');
    xhr.setRequestHeader('X-PAW-CSRF',state.me.csrf);
    xhr.setRequestHeader('X-PAW-Session',state.me.sessionId);
    xhr.setRequestHeader('X-Task-Id',state.taskId);
    xhr.setRequestHeader('X-PAW-Tool',chosen());
    xhr.setRequestHeader('X-File-Name',encodeURIComponent(file.name));
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total) transferProgress(event.loaded,event.total);
    };
    xhr.upload.onload = () => transferProgress(file.size,file.size);
    xhr.onabort = () => reject(new Error('已停止上传。请在任务列表中确认服务器是否已接收。'));
    xhr.onerror = xhr.ontimeout = () => reject(new Error(uncertain));
    xhr.onload = () => {
      if (xhr.status === 401) leave();
      if (xhr.status === 201 && xhr.response?.id) resolve(xhr.response);
      else reject(new Error(xhr.response?.error || uncertain));
    };
    transferProgress(0,file.size);
    xhr.send(file);
  });
}
$('abort-upload').onclick = () => state.transfer?.abort();
$('job-form').onsubmit = async event => {
  event.preventDefault();
  if (!state.file || state.sending || $('run').disabled) return;
  let job;
  state.sending = true;
  updateRun();
  try {
    job = await upload();
  } catch(e) {
    if (!state.expired) {
      $('job-error').textContent = e.message;
      void refresh();
    }
    return;
  } finally { state.transfer = null; state.sending = false; updateRun(); }
  if (state.expired) return;
  chooseFile(null);
  resetSearch();
  toast(active(job) ? '已加入处理队列。' : '已找到提交记录，请查看任务状态。');
  await refresh();
  if (window.matchMedia?.('(max-width:800px)').matches && state.view === 'files' && !state.expired) {
    document.querySelector('.history').scrollIntoView({block:'start'});
  }
};

function filterJobs() {
  clearTimeout(searchTimeout);
  state.query = $('job-search').value.trim();
  state.filter = $('job-filter').value;
  state.page = 0;
  state.cursors = [''];
  state.more = null;
  return refresh();
}
function resetSearch() {
  clearTimeout(searchTimeout);
  state.query = $('job-search').value = '';
  state.filter = $('job-filter').value = 'all';
  state.page = 0;
  state.cursors = [''];
  state.more = null;
}
$('job-search').oninput = event => {
  clearTimeout(searchTimeout);
  if (!event.isComposing) searchTimeout = setTimeout(filterJobs,220);
};
$('job-search').oncompositionend = () => {
  clearTimeout(searchTimeout);
  searchTimeout = setTimeout(filterJobs,220);
};
$('job-search').onkeydown = event => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Enter') { event.preventDefault(); void filterJobs(); }
  else if (event.key === 'Escape') {
    event.preventDefault();
    $('job-search').value = '';
    void filterJobs();
  }
};
$('job-filter').onchange = filterJobs;
$('clear-search').onclick = () => { resetSearch(); $('job-search').focus(); return refresh(); };
document.addEventListener('keydown',event => {
  if (event.isComposing || (!event.ctrlKey && !event.metaKey) || event.key.toLowerCase() !== 'k' ||
      document.querySelector('dialog[open]')) return;
  if (state.view !== 'files' || $('files').hidden) return;
  const search = $('job-search');
  event.preventDefault();
  search.focus();
  search.select();
});
function listJobs({rows,quota,more}) {
  setMeters(quota);
  state.more = more && rows.at(-1)?.id;
  const filtered = state.query || state.filter !== 'all';
  const key = JSON.stringify([state.page,state.query,state.filter,rows,more]);
  if (key === state.listKey) return;
  state.listKey = key;
  $('empty').hidden = rows.length > 0;
  $('empty-title').textContent = filtered ? '没有匹配的任务' : '还没有任务';
  $('empty-note').textContent = filtered ? '试试其他文件名，或切换任务状态。' : '提交文件后，就能在这里查看进度和下载结果。';
  $('clear-search').hidden = !filtered;
  $('result-note').textContent = rows.length ? '本页 ' + rows.length + ' 条任务' : $('empty-title').textContent;
  const list = $('job-list');
  const previous = document.activeElement?.dataset.job;
  const oldRows = new Map([...list.children].map(node=>[node.dataset.job,node]));
  const fragment = document.createDocumentFragment();
  for (const job of rows) {
    let item = oldRows.get(job.id);
    if (!item) {
      item = action('',() => showJob(job.id),'job-row');
      item.dataset.job = job.id;
      item.title = job.name;
      const icon = document.querySelector('input[value="' + job.kind + '"] + .tool .glyph').cloneNode(true);
      item.append(icon,label(job.name,[tools[job.kind].name,date(job.created),size(job.bytes)].join(' · ')),badge(job.status));
    } else if (!item.lastElementChild.classList.contains(job.status)) {
      item.lastElementChild.replaceWith(badge(job.status));
    }
    fragment.append(item);
  }
  list.replaceChildren(fragment);
  if (previous) {
    const current = oldRows.get(previous);
    (current?.isConnected ? current : $('job-search')).focus({preventScroll:true});
  }
  $('pagination').hidden = !state.page && !more;
  $('newer').disabled = !state.page;
  $('page').textContent = '第 ' + (state.page + 1) + ' 页';
  $('older').disabled = !more;
}
$('older').onclick = () => {
  if (!state.more) return;
  state.cursors[++state.page] = state.more;
  void refresh();
};
$('newer').onclick = () => { if (state.page) state.page--; void refresh(); };

async function showJob(id) {
  const body = dialog('任务详情');
  state.detail = id;
  body.append(el('p','正在读取…','subtle'));
  await updateDetail(id);
}
async function updateDetail(id) {
  const rev = ++state.detailRevision;
  const job = await api('jobs/' + id);
  if (state.detail !== id || !$('modal').open || rev !== state.detailRevision) return;
  const key = JSON.stringify(job);
  if (state.detailKey === key) return;
  state.detailKey = key;
  const body = $('modal-body');
  $('modal-title').textContent = tools[job.kind].name;
  const time = job.started && job.ended ? ' · 耗时 ' + duration(job.ended - job.started) : '';
  body.replaceChildren(between(label(job.name,date(job.created) + time),badge(job.status)));
  const note = job.summary || (job.status === 'running' ? '容器正在处理文件，完成后这里会自动更新。' : '正在等待前面的任务完成。');
  body.append(el('p',note,job.status === 'failed' ? 'error' : 'hint'));
  if (job.result.text) {
    const copy = action(job.kind==='checksum' ? '复制校验值' : '复制预览',async () => {
      try {
        await navigator.clipboard.writeText(job.result.text);
        copy.textContent = '已复制';
      } catch { $('modal-error').textContent = '无法使用剪贴板，请选择预览内容手动复制。'; }
    },'link');
    const title = between(el('h3',job.kind==='checksum' ? 'SHA-256' : '正文预览'),copy);
    title.className='between';
    const pre = el('pre',job.result.text);
    pre.tabIndex = 0;
    body.append(title,pre);
  }
  if (job.result.preview) {
    const wrap = el('div','','table-wrap'), table = el('table');
    wrap.tabIndex = 0;
    table.setAttribute('aria-label','汇总预览');
    for (const [i,row] of job.result.preview.entries()) {
      const tr = el('tr');
      for (const value of row) tr.append(el(i ? 'td' : 'th',value));
      table.append(tr);
    }
    wrap.append(table);
    body.append(wrap,el('p','最多预览 12 列的统计值。完整结果请下载。','subtle'));
  }
  body.append(el('h3','文件'));
  for (const file of job.files) {
    const link = el('a',file.source ? '下载原件' : '下载结果', (file.source ? 'outline' : 'primary') + ' compact');
    link.href = '/api/files/' + file.id;
    link.download = file.name;
    body.append(between(label(file.name,size(file.size)),link));
  }
  const controls = el('div','','actions');
  if (active(job)) controls.append(action(job.status === 'queued' ? '取消排队' : '中断处理',async () => {
    await api('cancel',{id});
    toast('已请求停止。');
    close();
    await refresh();
  },'danger compact'));
  else {
    state.detail = null;
    controls.append(action('删除任务',() => confirmAction('删除任务','将删除该任务的原件、结果和预览。删除后无法恢复，今日使用量保持不变。','确认删除',async () => {
      await api('remove',{id});
      state.page = 0;
      state.cursors = [''];
    }),'danger compact'));
  }
  body.append(controls);
}

function memberSettings(user) {
  const body = dialog('管理成员');
  body.append(label(user.username,user.role === 'owner' ? '管理员' : user.disabled ? '已停用' : '普通成员'));
  const form = el('form');
  const field = (title, value, max) => {
    const row = el('label',title), input = el('input');
    Object.assign(input,{type:'number',min:1,max,required:true,value});
    row.append(input);
    form.append(row);
    return input;
  };
  const daily = field('每日任务上限（1 至 500）',user.daily_limit,500);
  const queue = field('未结束任务上限（1 至 10）',user.queue_limit,10);
  const chatDaily = field('每日对话上限（1 至 500）',user.chat.daily,500);
  const save = el('button','保存额度','primary');
  form.append(save);
  form.onsubmit = event => {
    event.preventDefault();
    void perform(save,async () => {
      await api('admin/limits',{userId:user.id,daily:daily.valueAsNumber,queue:queue.valueAsNumber,chat:chatDaily.valueAsNumber});
      close();
      toast('额度已更新。');
      await refresh();
    });
  };
  body.append(form);
  if (user.role === 'owner') return;
  const buttons = el('div','','actions');
  const title = user.disabled ? '启用账号' : '停用账号';
  buttons.append(action(title,() => confirmAction(title,
    user.disabled ? user.username + ' 将可以重新登录。' : '将撤销 ' + user.username + ' 的登录，取消排队并中断正在处理的文件任务和对话。',title,
    () => api('admin/disable',{userId:user.id,disabled:!user.disabled})),'danger compact'));
  if (user.sessions) buttons.append(action('退出全部设备',() => confirmAction('撤销登录','让 ' + user.username + ' 的所有设备立即退出，已提交的任务继续运行。','确认退出',
    () => api('admin/revoke',{userId:user.id}))));
  body.append(buttons);
}
$('issue').onclick = () => perform($('issue'),async () => {
  const invite = await api('admin/invite',{});
  const body = dialog('一次性邀请码');
  const code = el('code',invite.code,'invitation');
  const copy = action('复制邀请码',async () => {
    await navigator.clipboard.writeText(invite.code);
    copy.textContent = '已复制';
  },'primary wide');
  body.append(el('p','编号 ' + invite.id.slice(0,8) + ' · 有效至 ' + date(invite.expires),'subtle'),
    code,copy,el('p','关闭后无法再次查看。仅在可信环境内测试，尚未开放公网。','hint'));
  await refresh();
});
$('probe').onclick = () => perform($('probe'),async () => {
  const result = await api('admin/probe',{});
  toast(result.message);
  await refresh();
});
function dashboard({users,tasks,invitations,chats}) {
  const names = new Map(users.map(u=>[u.id,u.username]));
  const sum = field => users.reduce((n,u) => n + u.quota[field],0);
  const chatToday = users.reduce((n,u) => n + u.chat.today,0);
  const stats = [['启用账号',users.filter(u=>!u.disabled).length],['今日任务',sum('today')],
    ['今日对话',chatToday],['累计处理时间',sum('elapsed') ? duration(sum('elapsed')) : '0 秒'],['文件占用',size(sum('storage'))]];
  $('stats').replaceChildren(...stats.map(([title,value]) => {
    const card = el('div',title,'stat');
    card.append(el('strong',value));
    return card;
  }));
  $('members').replaceChildren(...users.map(user => {
    const q = user.quota, c = user.chat;
    const description = '今日任务 ' + q.today + ' / ' + q.daily + ' · 对话 ' + c.today + ' / ' + c.daily +
      ' · 待处理 ' + q.pending + ' / ' + q.queue + ' · 累计 ' + q.total + ' 项 · ' + size(q.storage) + ' · ' + user.sessions + ' 个登录';
    return between(label(user.username,description),
      el('span',user.disabled ? '已停用' : user.role === 'owner' ? '管理员' : '成员', 'badge ' + (user.disabled ? 'failed' : 'green')),
      action('管理',() => memberSettings(user)));
  }));
  $('invitations').replaceChildren(...invitations.map(inv => between(
    label('编号 ' + inv.id.slice(0,8),'有效至 ' + date(inv.expires)),
    action('撤销',() => confirmAction('撤销邀请','撤销后，该邀请码将立即失效。','确认撤销',
      () => api('admin/revoke-invite',{id:inv.id}))))));
  if (!invitations.length) $('invitations').append(el('p','暂无有效邀请。','subtle'));
  $('all-jobs').replaceChildren(...tasks.map(job => {
    const row = between(label(names.get(job.user_id) + ' · ' + tools[job.kind].name,
      date(job.created) + ' · ' + size(job.bytes)), badge(job.status));
    if (active(job)) row.append(action('停止',() => confirmAction('停止任务','确认停止该成员的文件任务？','停止',
      () => api('admin/cancel',{userId:job.user_id,id:job.id}))));
    return row;
  }));
  if (!tasks.length) $('all-jobs').append(el('p','还没有任务。','subtle'));
  $('all-chats').replaceChildren(...(chats || []).map(item => {
    const row = between(label((names.get(item.userId) || '成员') + ' · ' + item.model, date(item.created)), badge(item.status));
    if (active(item)) row.append(action('停止',() => confirmAction('停止对话','确认停止该成员正在进行的对话？','停止',
      () => api('admin/chat-cancel',{userId:item.userId,id:item.id}))));
    return row;
  }));
  if (!chats?.length) $('all-chats').append(el('p','还没有对话。','subtle'));
}
function sessions(rows) {
  $('security-info').textContent = state.me.username + ' · ' + (state.me.role === 'owner' ? '管理员' : '普通成员');
  $('sessions').replaceChildren(...rows.map(item => between(
    label(item.client,'登录于 ' + date(item.created) + ' · ' + date(item.expires) + ' 到期'),
    item.id === state.me.sessionId ? el('span','当前设备','badge green') : action('退出',() => confirmAction(
      '退出该设备','此设备需要重新登录才能使用工作台。','退出',() => api('revoke',{id:item.id})))
  )));
}
$('phone-guide').onclick = () => {
  const url = state.me?.mobileUrl;
  if (!url || state.me.role !== 'owner') return;
  const body = dialog('手机访问');
  body.append($('phone-template').content.cloneNode(true));
  $('phone-url').textContent = url;
  $('phone-device').textContent = new URL(url).hostname.split('.')[0];
  drawQR($('phone-qr'),url);
  $('copy-url').onclick = async () => {
    try {
      await navigator.clipboard.writeText(url);
      if ($('copy-url')) $('copy-url').textContent = '网址已复制';
    } catch { $('modal-error').textContent = '无法使用剪贴板，请手动复制网址。'; }
  };
};
$('replace-codes').onclick = () => {
  const body = dialog('重新生成恢复码');
  body.append($('codes-template').content.cloneNode(true));
  const form = $('codes-form');
  form.elements.password.focus();
  form.onsubmit = event => {
    event.preventDefault();
    if ($('close').hidden) return;
    $('close').hidden = true;
    return perform(form.querySelector('button'),async () => {
      try {
        const {recoveryCodes} = await api('recovery-codes',{
          password:form.elements.password.value, code:form.elements.code.value.trim()
        });
        if (state.expired) return;
        form.reset();
        $('modal-title').textContent = '保存新恢复码';
        body.replaceChildren(el('p','旧码已失效。新码仅显示一次，请将它们离线保存。','subtle'));
        clearRecovery = showRecovery(body,recoveryCodes,() => {
          clearRecovery = null;
          $('close').hidden = false;
          close();
          void refresh();
        });
        $('continue').focus({preventScroll:true});
      } finally {
        if (!state.expired && !clearRecovery) $('close').hidden = false;
      }
    });
  };
};
$('password-form').onsubmit = async event => {
  event.preventDefault();
  if ($('replacement').value !== $('repeat').value) {
    $('repeat').focus();
    $('password-error').textContent = '两次输入的新密码不一致。';
    return;
  }
  const button = $('password-form').querySelector('button');
  button.disabled = true;
  $('password-error').textContent = '';
  try {
    await api('password',{password:$('current').value,replacement:$('replacement').value,code:$('otp').value.trim()});
    leave();
  } catch (e) { if (!state.expired) $('password-error').textContent = e.message; }
  finally { button.disabled = false; }
};
$('logout').onclick = () => perform($('logout'),async () => { await api('logout',{}); leave(); });

let markdown;
async function drawReply(text, status) {
  if (!text) return el('p', status === 'queued' || status === 'running' ? '正在回复…' : '没有文字回复。','subtle');
  try {
    markdown ??= import('./rich.js');
    const {renderMarkdown} = await markdown;
    return renderMarkdown(text,{});
  } catch { return el('pre',text,'plain-reply'); }
}
function fillSelect(node, items, current) {
  node.replaceChildren(...items.map(([value,label]) => {
    const option = el('option',label);
    option.value = value;
    return option;
  }));
  node.value = items.some(([value]) => value === current) ? current : (items[0]?.[0] || '');
}
function chatEfforts() {
  const models = state.chatCatalog?.models || [];
  const model = models.find(item => item.id === $('chat-model').value);
  fillSelect($('chat-effort'), (model?.efforts || []).map(item => [item, efforts[item] || item]), $('chat-effort').value || model?.defaultEffort);
}
// Member drafts stay in this page, separate from personal localStorage drafts.
const chatDrafts = new Map();
const chatUI = setupChat({newChat:() => chooseChat(null), onSearch:listConversations});
const workspaceNav = document.querySelector('.bar-inner nav');
const identity = document.querySelector('.identity');

function listConversations() {
  chatUI.renderList(state.chatCatalog?.conversations || [],state.chatId,chooseChat);
}
function updateChatInput() {
  const input = $('chat-input');
  const busy = state.chatSending;
  const filled = !!input.value.trim();
  $('chat-form').classList.toggle('has-content',filled);
  $('chat-form').setAttribute('aria-busy',String(busy));
  $('chat-send').disabled = busy || !filled || !state.chatCatalog?.connection?.ok || !$('chat-model').value;
  input.readOnly = busy;
  $('chat-model').disabled = $('chat-effort').disabled = busy || !state.chatCatalog?.models?.length;
  resizeInput(input);
}
function chooseChat(item) {
  if (state.chatSending) return;
  chatUI.closeDrawer();
  const input = $('chat-input');
  const next = item?.id ?? null;
  if (!item) $('chat-search').value = '';
  if (state.chatId !== next) {
    if (input.value) chatDrafts.set(state.chatId,{
      text:input.value, request:state.chatRequest,
      model:$('chat-model').value, effort:$('chat-effort').value
    });
    else chatDrafts.delete(state.chatId);
    const draft = chatDrafts.get(next);
    input.value = draft?.text ?? '';
    const model = state.chatCatalog?.models?.find(row => row.id === draft?.model);
    state.chatRequest = null;
    if (model?.efforts.includes(draft.effort)) {
      $('chat-model').value = draft.model;
      chatEfforts();
      $('chat-effort').value = draft.effort;
      state.chatRequest = draft.request;
    }
    state.chatId = next;
    state.chatKey = '';
    $('chat-title').textContent = item?.title || '新对话';
    $('chat-error').textContent = '';
    $('chat-stop').hidden = true;
    const log = $('chat-log');
    log.replaceChildren();
    if (item) {
      log.dataset.conversation = 'loading';
      log.append(el('p','正在读取对话…','subtle'));
    } else delete log.dataset.conversation;
    chatUI.syncLatest();
    updateChatInput();
  }
  listConversations();
  if (!item) input.focus();
  return refresh();
}
$('chat-info').onclick = () => {
  dialog('关于成员对话').append(
    el('p','你和其他成员共用管理员的 Codex 登录和模型额度。每个对话有独立目录，Codex 可在其中读写文件和执行命令。'),
    el('p','对话只接收文字，上传和处理文件请打开侧栏中的「文件任务」。'),
    el('p','今日已用 ' + $('chat-quota').textContent + ' 条。额度在每天零点（UTC+8）重置。','subtle')
  );
};
async function paintChat(overview, detail) {
  state.chatCatalog = overview;
  const quota = detail?.quota || overview.quota;
  $('chat-quota').textContent = quota.today + ' / ' + quota.daily;
  $('chat-progress').max = quota.daily;
  $('chat-progress').value = Math.min(quota.today, quota.daily);
  const connected = overview.connection?.ok;
  $('chat-health').textContent = connected ? 'Codex 已连接' : '未连接';
  $('chat-health').classList.toggle('online',!!connected);
  $('chat-warning').textContent = connected ? '' : (overview.connection?.error || 'Codex 未连接');
  const catalog = JSON.stringify(overview.models || []);
  if (catalog !== state.chatModels) {
    state.chatModels = catalog;
    fillSelect($('chat-model'), overview.models?.length ? overview.models.map(item => [item.id, item.name]) : [['','暂无模型']], $('chat-model').value || overview.models?.find(item => item.isDefault)?.id);
    chatEfforts();
  }
  listConversations();
  $('chat-title').textContent = detail?.conversation.title || '新对话';
  const running = (detail?.messages || []).find(item => active(item));
  $('chat-stop').hidden = !running;
  $('chat-stop').onclick = running ? () => perform($('chat-stop'), async () => {
    await api('chats/cancel',{id:running.id});
    state.chatKey = '';
    await refresh();
  }) : null;
  updateChatInput();
  const log = $('chat-log');
  const messages = detail?.messages || [];
  const key = JSON.stringify([state.chatId, detail?.truncated, messages]);
  if (key === state.chatKey) return;
  state.chatKey = key;
  const switched = log.dataset.conversation !== state.chatId;
  const fragment = document.createDocumentFragment();
  if (detail?.truncated) fragment.append(el('p','只显示最近 200 条消息。','subtle'));
  for (const message of messages) {
    const mine = el('article','','message user');
    mine.append(el('pre', message.text), el('div', date(message.created) + ' · ' + message.model + ' · ' + (efforts[message.effort] || message.effort), 'meta'));
    const reply = el('article','','message assistant');
    reply.dataset.status = message.status;
    reply.append(el('div','Codex · ' + states[message.status],'role'));
    if (message.reply || !message.error) reply.append(await drawReply(message.reply, message.status));
    if (message.error) reply.append(el('p',message.error,'meta'));
    if (message.reply) reply.append(copyReply(message.reply,toast));
    fragment.append(mine, reply);
  }
  if (state.expired || state.chatKey !== key) return;
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  if (messages.length) log.dataset.conversation = state.chatId;
  else delete log.dataset.conversation;
  log.replaceChildren(fragment);
  if (switched || nearBottom) log.scrollTop = log.scrollHeight;
  chatUI.syncLatest();
}
async function showChat(rev) {
  const overview = await api('chats');
  if (state.expired || rev !== state.revision) return;
  let detail = null;
  if (state.chatId) {
    try { detail = await api('chats/' + state.chatId); }
    catch (error) {
      if (/不存在/.test(error.message)) return chooseChat(null);
      else throw error;
    }
  }
  if (state.expired || rev !== state.revision) return;
  await paintChat(overview, detail);
}
function navigate(view) {
  if (view === 'admin' && state.me?.role !== 'owner') return;
  if (state.view === view) return refresh();
  chatUI.closeDrawer();
  state.view = view;
  if (view === 'chat') {
    $('workspace-links').append(workspaceNav);
    $('account-tools').append(identity);
  } else document.querySelector('.bar-inner').append(workspaceNav,identity);
  $('password-form').reset();
  $('password-error').textContent = '';
  for (const button of document.querySelectorAll('[data-view]')) {
    const selected = button.dataset.view === view;
    $(button.dataset.view).hidden = !selected;
    if (selected) {
      button.setAttribute('aria-current','page');
      document.title = button.textContent + ' · Private AI Workspace';
    } else button.removeAttribute('aria-current');
  }
  if (view === 'chat') chatUI.syncViewport();
  if (document.documentElement.scrollTop>0) window.scrollTo(0,0);
  return refresh();
}
for (const button of document.querySelectorAll('[data-view]')) button.onclick = () => navigate(button.dataset.view);
function connection(available) {
  if (state.expired) return;
  state.disconnected = !available;
  $('connection-warning').hidden = available;
  updateRun();
}
$('reconnect').onclick = () => perform($('reconnect'),refresh);
window.addEventListener('offline',() => connection(false));
window.addEventListener('online',() => { if (!state.expired) void refresh(); });
async function refresh() {
  if (state.expired) return;
  const rev = ++state.revision;
  try {
    const me = await api('me');
    if (state.expired || rev !== state.revision) return;
    if (state.me && me.sessionId !== state.me.sessionId) return leave();
    state.me = me;
    $('loading').hidden = true;
    $('admin-tab').hidden = me.role !== 'owner';
    $('phone-guide').hidden = me.role !== 'owner' || !me.mobileUrl;
    $('account-name').textContent = me.username;
    $('avatar').textContent = me.username[0].toUpperCase();
    $('health').textContent = me.runner.message;
    $('health').className = 'badge ' + (me.runner.ready ? 'green' : 'failed');
    const view = state.view;
    $(view).hidden = false;
    const before = state.cursors[state.page];
    const search = view === 'files' && (state.query || state.filter !== 'all');
    if (view === 'chat') {
      await showChat(rev);
      if (state.expired || rev !== state.revision) return;
      connection(true);
      $('page-error').textContent = '';
      return;
    }
    const path = view === 'security' ? 'sessions' : view === 'admin' ? 'admin/dashboard' :
      search ? 'jobs/search' : 'jobs' + (before ? '?before=' + encodeURIComponent(before) : '');
    const data = await api(path,search ? {before,query:state.query,filter:state.filter} : undefined);
    if (state.expired || rev !== state.revision) return;
    connection(true);
    if (view === 'files') listJobs(data);
    else if (view === 'security') sessions(data);
    else dashboard(data);
    $('page-error').textContent = '';
    if (state.detail) await updateDetail(state.detail);
  } catch (error) {
    if (!state.expired && rev === state.revision) {
      if (error instanceof TypeError) connection(false);
      else $('page-error').textContent = error.message;
    }
  }
}
$('refresh').onclick = () => perform($('refresh'),refresh);
$('chat-model').onchange = () => { state.chatRequest = null; chatEfforts(); };
$('chat-effort').onchange = () => { state.chatRequest = null; };
$('chat-input').oninput = () => { state.chatRequest = null; updateChatInput(); };
$('chat-input').onkeydown = event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches;
  if (coarse && !event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  $('chat-form').requestSubmit();
};
$('chat-form').onsubmit = async event => {
  event.preventDefault();
  const text = $('chat-input').value;
  if (!text.trim() || state.chatSending || $('chat-send').disabled) return;
  $('chat-error').textContent = '';
  state.chatSending = true;
  updateChatInput();
  try {
    if (!state.chatId) {
      const created = await api('chats',{});
      state.chatId = created.id;
      chatDrafts.delete(null);
    }
    // An interrupted HTTP response can leave a successfully queued message.
    state.chatRequest ??= crypto.randomUUID();
    await api('chats/send',{id:state.chatRequest, conversationId:state.chatId, text,
      model:$('chat-model').value, effort:$('chat-effort').value});
    if (state.expired) return;
    $('chat-input').value = '';
    chatDrafts.delete(state.chatId);
    state.chatRequest = null;
    state.chatKey = '';
    await refresh();
    if (state.view === 'chat' && !state.expired) $('chat-log').scrollTop = $('chat-log').scrollHeight;
  } catch (error) {
    if (!state.expired) $('chat-error').textContent = error.message;
  } finally {
    state.chatSending = false;
    if (!state.expired) updateChatInput();
  }
};
chooseTool();
await refresh();
if (typeof EventSource !== 'undefined' && !state.expired) {
  const events = state.events = new EventSource('/api/events');
  events.onmessage = event => {
    if (event.data === 'expired') return leave();
    if (event.data === 'heartbeat' || state.expired) return;
    clearTimeout(refreshTimeout);
    refreshTimeout = setTimeout(refresh,160);
  };
}
window.addEventListener('pagehide', () => {
  state.expired = true;
  clearTimeout(searchTimeout);
  clearTimeout(refreshTimeout);
  state.events?.close();
  state.transfer?.abort();
  document.body.replaceChildren();
});
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
document.addEventListener('visibilitychange',() => { if (!document.hidden && !state.expired) void refresh(); });
async function poll() {
  if (state.expired) return;
  if (!document.hidden) await refresh();
  if (!state.expired) window.setTimeout(poll,state.events?.readyState === 1 ? 30000 : 5000);
}
window.setTimeout(poll,5000);
