import {setupChat, setupModelPicker, effortLabel, resizeInput, copyReply} from './chat.js';
import {showRecovery} from './recovery.js';
import {drawQR} from './qr.js';
import {setupInsights, imageButton, deltaLabel} from './insights.js';
import {setupReader} from './reader.js';
import {setupAttachments, inputFiles} from './attachments.js';
import {discardUpload, sendWithFiles} from './upload.js';
const $ = id => document.getElementById(id);
const states = {queued:'排队中',running:'处理中',completed:'已完成',failed:'失败',cancelled:'已取消',interrupted:'已中断'};
const active = job => ['running','queued'].includes(job.status);
const dates = new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const date = ms => dates.format(new Date(ms));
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
  me:null, view:null, revision:0, events:null, expired:false,
  chatId:null, chatKey:'', chatModels:'', chatSending:false, chatRequest:null
};
let messageTimeout, refreshTimeout, clearRecovery;
function toast(message) {
  window.clearTimeout(messageTimeout);
  $('toast').textContent = message;
  $('toast').hidden = false;
  messageTimeout = window.setTimeout(() => { if (!state.expired) $('toast').hidden = true; }, 3800);
}
function leave() {
  if (state.expired) return;
  state.expired = true;
  clearTimeout(refreshTimeout);
  state.events?.close();
  discardDrafts();
  clearRecovery?.();
  document.body.replaceChildren();
  location.replace('/?enter');
}
async function api(path, data, extraHeaders = {}, signal) {
  const headers = {...extraHeaders};
  if (state.me) headers['X-PAW-Session'] = state.me.sessionId;
  const init = {headers,signal};
  if (data !== undefined) {
    init.method = 'POST';
    headers['X-PAW-CSRF'] = state.me.csrf;
    if (data instanceof window.Blob || data instanceof Blob) {
      headers['Content-Type'] = 'application/octet-stream';
      init.body = data;
    } else {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(data);
    }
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
  if (!res.ok) throw Object.assign(new Error(response.error || '请求失败。'),{status:res.status});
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
function memberSettings(user) {
  const body = dialog('管理成员');
  body.append(label(user.username,user.role === 'owner' ? '管理员' : user.disabled ? '已停用' : '普通成员'));
  body.append(el('p','累计 ' + user.chat.tokens.toLocaleString('zh-CN') + ' Token · 今日发送 ' +
    user.chat.today + ' 条 · 待回复 ' + user.chat.pending + ' 条','subtle'));
  const enabled = user.networkAccess === true;
  const toggle = action(enabled ? '已开启' : '已关闭',() => {
    const verb = enabled ? '关闭' : '开启';
    const box = dialog(verb + '联网权限');
    const message = enabled
      ? '将停止 ' + user.username + ' 正在运行的联网对话。排队中和后续消息将按关闭后的权限执行。'
      : user.username + ' 的对话命令将可以访问公网，包括下载依赖和向外部网站发送文件。仅为可信账号开启。排队中的消息也会使用新权限。';
    const controls = el('div','','actions');
    controls.append(action('返回',() => memberSettings(user),'outline'),action('确认' + verb,async () => {
      await api('admin/network',{userId:user.id,enabled:!enabled});
      close();
      toast(user.username + ' 的联网权限已' + verb);
      await refresh();
    },enabled ? 'danger' : 'primary'));
    box.append(el('p',message,'subtle'),controls);
  },'network-toggle');
  toggle.setAttribute('role','switch');
  toggle.setAttribute('aria-label',user.username + ' 的联网权限');
  toggle.setAttribute('aria-checked',String(enabled));
  toggle.disabled = !!user.disabled;
  body.append(between(label('联网权限',user.disabled ? '启用账号后可设置' : '允许对话中的命令访问公网，限制内网访问。'),toggle));
  if (user.role === 'owner') return;
  const buttons = el('div','','actions');
  const title = user.disabled ? '启用账号' : '停用账号';
  buttons.append(action(title,() => confirmAction(title,
    user.disabled ? user.username + ' 将可以重新登录。' : '将撤销 ' + user.username + ' 的登录，并停止其排队中和正在进行的对话。',title,
    () => api('admin/disable',{userId:user.id,disabled:!user.disabled})),'danger compact'));
  if (user.sessions) buttons.append(action('退出全部设备',() => confirmAction('撤销登录','让 ' + user.username + ' 的所有设备立即退出，正在进行的对话会继续。','确认退出',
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
function dashboard({users,invitations,chats}) {
  const names = new Map(users.map(u=>[u.id,u.username]));
  const sum = field => users.reduce((n,u) => n + u.chat[field],0);
  const stats = [['启用账号',users.filter(u=>!u.disabled).length],['今日消息',sum('today')],
    ['待回复',sum('pending')],['有效邀请',invitations.length]];
  $('stats').replaceChildren(...stats.map(([title,value]) => {
    const card = el('div',title,'stat');
    card.append(el('strong',value));
    return card;
  }));
  $('members').replaceChildren(...users.map(user => {
    const c = user.chat;
    const description = '今日消息 ' + c.today +
      ' · 待回复 ' + c.pending + ' · ' + user.sessions + ' 个登录 · ' + (user.networkAccess ? '联网已开启' : '联网已关闭');
    return between(label(user.username,description),
      el('span',user.disabled ? '已停用' : user.role === 'owner' ? '管理员' : '成员', 'badge ' + (user.disabled ? 'failed' : 'green')),
      action('管理',() => memberSettings(user)));
  }));
  $('invitations').replaceChildren(...invitations.map(inv => between(
    label('编号 ' + inv.id.slice(0,8),'有效至 ' + date(inv.expires)),
    action('撤销',() => confirmAction('撤销邀请','撤销后，该邀请码将立即失效。','确认撤销',
      () => api('admin/revoke-invite',{id:inv.id}))))));
  if (!invitations.length) $('invitations').append(el('p','暂无有效邀请。','subtle'));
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
$('server-check').onclick = async () => {
  if (state.me?.role !== 'owner') return;
  const body = dialog('服务器状态');
  const report = el('div','','availability');
  report.setAttribute('aria-live','polite');
  const controls = el('div','','actions');
  const retry = action('重新检查',check);
  controls.append(retry);
  if (state.me.mobileUrl) controls.append(action('私网访问',() => $('phone-guide').click(),'primary compact'));
  body.append(report,controls);
  async function check() {
    retry.disabled = true;
    report.replaceChildren(el('p','正在检查 Debian 服务和私网入口…','subtle'));
    try {
      const {ready,checks,tailnet} = await api('admin/availability');
      if (!report.isConnected) return;
      const summary = el('div','',ready ? 'ready' : 'attention');
      summary.append(el('strong',ready ? '私网入口可用，已配置常驻' : '尚未确认全部服务能独立运行'),
        el('p',tailnet ? '当前通过 Tailscale 访问，无需 Windows 转发。' :
          '当前使用本机地址。如果通过 SSH 访问，关闭转发窗口后此地址将断开。'));
      const badges = {ok:['正常','green'],warning:['请检查','queued'],unknown:['未确认',''],skip:['未配置','']};
      report.replaceChildren(summary,...checks.map(({label:title,status,note}) => {
        const [text,cls] = badges[status];
        return between(label(title,note),el('span',text,'badge '+cls));
      }),el('p','检查仅反映服务器当前配置，未测试重启、其他设备连接或实际对话。','subtle'));
    } catch {
      if (report.isConnected) report.replaceChildren(el('p','检查未完成，请确认网络连接和服务器版本后重试。','error'));
    } finally { retry.disabled = false; }
  }
  await check();
};
$('phone-guide').onclick = () => {
  const url = state.me?.mobileUrl;
  if (!url || state.me.role !== 'owner') return;
  const body = dialog('私网访问');
  body.append($('phone-template').content.cloneNode(true));
  $('phone-url').textContent = url;
  $('open-private').href = url;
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
async function drawReply(text, status, assets = {}) {
  if (!text) return el('p', status === 'queued' ? '正在排队，轮到后会自动开始。' : status === 'running' ? '正在回复…' : '没有文字回复。','subtle');
  try {
    markdown ??= import('./rich.js');
    const {renderMarkdown} = await markdown;
    return renderMarkdown(text,Object.assign(Object.create(null),assets));
  } catch { return el('pre',text,'plain-reply'); }
}
const attachFiles = setupReader(api,drawReply);
const picker = setupModelPicker($('chat-model'), $('chat-effort'), $('chat-persistent'), () => {
  state.chatRequest = null;
});
// Member drafts stay in this page, separate from personal localStorage drafts.
const chatDrafts = new Map();
const attachments = setupAttachments(removed => {
  if (removed) discardUpload(api,removed);
  state.chatRequest = null;
  updateChatInput();
});
$('chat-upload-cancel').onclick = () => state.upload?.abort();
function discardDrafts() {
  state.upload?.abort();
  chatDrafts.clear();
  attachments.restore();
}
const chatUI = setupChat({newChat:() => chooseChat(null), onSearch:listConversations});
const workspaceNav = document.querySelector('.bar-inner nav');
const identity = document.querySelector('.identity');
const starters = document.querySelector('.starters');
const chatPrompts = [...starters.children];
const imagePrompts = [
  ['胶片摄影','清晨的海边公路，一辆旧巴士驶过松林，35mm 胶片摄影，柔和的逆光和自然颗粒。'],
  ['水彩插画','画一间藏在银杏树下的深夜书店，橱窗里亮着暖灯，湿画法水彩，保留纸张纹理。'],
  ['极简海报','设计一张山野徒步海报，墨绿色山峰与一轮橙红色太阳，几何构图，大面积留白。'],
  ['微缩世界','用黏土搭一座漂浮在云海上的微型天文台，圆顶敞开，柔软的晨光，移轴摄影。']
].map(([name,prompt]) => {
  const chip = el('button',name);
  chip.type = 'button';
  chip.title = prompt;
  chip.onclick = () => {
    if (!$('chat-input').value.trim() && !state.chatSending) {
      $('chat-input').value = prompt;
      $('chat-input').oninput();
    }
    $('chat-input').focus();
  };
  return chip;
});
function imageMode(enabled,ratio = 'auto') {
  if (state.chatSending) return;
  state.creating = enabled;
  state.chatRequest = null;
  $('chat').classList.toggle('creating',enabled);
  $('image-toggle').setAttribute('aria-pressed',String(enabled));
  $('image-ratio').value = ratio;
  document.querySelector('.creation-options').hidden = !enabled;
  document.querySelector('#welcome h2').textContent = enabled ? '想创作什么图片？' : '今天想聊点什么？';
  $('chat-input').placeholder = enabled ? '描述画面、风格和细节' : '有问题，尽管问';
  starters.replaceChildren(...(enabled ? imagePrompts : chatPrompts));
  updateChatInput();
}
$('image-toggle').onclick = $('leave-image').onclick = () => {
  imageMode(!state.creating);
  $('chat-input').focus();
};
$('image-ratio').onchange = () => { state.chatRequest = null; };
setupInsights({api,choose:chooseChat,closeDrawer:chatUI.closeDrawer,current:() => state.conversation,
  create:() => {
    void chooseChat(null);
    imageMode(true);
    $('chat-input').focus();
  }});

function listConversations() {
  chatUI.renderList(state.chatCatalog?.conversations || [],state.chatId,chooseChat);
}
function updateChatInput() {
  const input = $('chat-input');
  const busy = state.chatSending;
  const filled = !!input.value.trim() || !!attachments.files.length;
  const remaining = input.maxLength - input.value.length;
  $('length-hint').hidden = remaining > 500;
  $('length-hint').textContent = remaining > 0 ? '还可输入 ' + remaining + ' 字' : '已达 12,000 字上限，请分条发送';
  $('chat-form').classList.toggle('has-content',filled);
  $('chat-form').setAttribute('aria-busy',String(busy));
  attachments.busy = busy;
  $('chat-send').disabled = busy || !filled || remaining < 0 || !state.chatCatalog?.connection?.ok || !$('chat-model').value;
  $('image-toggle').disabled = $('image-ratio').disabled = $('leave-image').disabled = busy;
  $('chat-send').title = state.creating ? '生成图片' : '发送';
  $('chat-send').setAttribute('aria-label',$('chat-send').title);
  input.readOnly = busy;
  picker.disabled = busy || !state.chatCatalog?.models?.length;
  resizeInput(input);
}
function chooseChat(item) {
  if (state.chatSending) return;
  chatUI.closeDrawer();
  const input = $('chat-input');
  const next = item?.id ?? null;
  if (!item) $('chat-search').value = '';
  if (state.chatId !== next) {
    if (input.value || attachments.files.length) chatDrafts.set(state.chatId,{
      text:input.value, files:attachments.files, request:state.chatRequest, imageRatio:state.creating ? $('image-ratio').value : null,
      ...picker.draft
    });
    else chatDrafts.delete(state.chatId);
    const draft = chatDrafts.get(next);
    chatDrafts.delete(next);
    attachments.restore(draft?.files);
    input.value = draft?.text ?? '';
    imageMode(!!draft?.imageRatio,draft?.imageRatio || 'auto');
    state.chatRequest = picker.restore(draft) ? draft.request : null;
    state.chatId = next;
    state.conversation = null;
    state.painted = [];
    $('thread-usage').hidden = true;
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
    el('p',state.me.networkAccess ? '联网权限已开启。对话中的命令可访问公网，注意保护敏感文件。' :
      '联网权限已关闭。需要下载依赖或访问公网时，请联系管理员。'),
    el('p','工作台最多同时处理 3 个对话。同一对话按发送顺序回复，每人另可排队 2 条消息。'),
    el('p','每条消息最多 12,000 字。图片使用 Codex 内置生图工具，画面比例为生成偏好。'),
    el('p','点「＋」选择图片和文件，也可以拖入文件或粘贴截图。每条消息可附 12 个文件，合计最多 600 MiB。发送时才会上传。'),
    el('p','用量分析按 UTC+8 统计。共享周额度按每轮前后的变化估算。并发时只统计各对话的 Token，不分摊共享周额度。','subtle')
  );
};
async function paintChat(overview, detail) {
  state.chatCatalog = overview;
  state.conversation = detail?.conversation;
  const meter = $('thread-usage');
  meter.hidden = !state.conversation?.messages;
  if (!meter.hidden) {
    meter.textContent = '本周期 ' + deltaLabel(state.conversation.weekDelta);
    meter.title = '当前对话 · 本周期周额度已采样 ' + state.conversation.sampled + ' 条 · 点击查看用量';
  }
  const connected = overview.connection?.ok;
  const checking = overview.connection?.checking;
  $('chat-health').textContent = connected ? 'Codex 已连接' : checking ? '正在连接…' : '未连接';
  $('chat-health').classList.toggle('online',!!connected);
  $('chat-warning').hidden = !!(connected || checking);
  $('chat-problem').textContent = connected || checking ? '' : (overview.connection?.error || 'Codex 未连接');
  const catalog = JSON.stringify(overview.models || []);
  // Preserve the user's model and effort while a disconnected catalog is empty.
  if (!connected && !state.chatModels) {
    picker.setModels([],checking ? '正在连接 Codex…' : '暂无模型');
  } else if (connected && catalog !== state.chatModels) {
    state.chatModels = catalog;
    picker.setModels(overview.models);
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
  // Submitted text and attachments are immutable. Keep their DOM nodes mounted
  // when replies stream so authenticated no-store images only load once.
  let keep = 0;
  const previous = state.painted || [];
  if (!switched && state.truncated === detail?.truncated) {
    while (previous[keep]?.id && previous[keep].id === messages[keep]?.id) keep++;
  }
  const updates = [];
  const fragment = document.createDocumentFragment();
  if (!keep && detail?.truncated) fragment.append(el('p','只显示最近 200 条消息。','subtle'));
  for (const [index,message] of messages.entries()) {
    if (index < keep) {
      const old = previous[index];
      if (!active(old) && old.weekDelta === message.weekDelta && JSON.stringify(old.assets) === JSON.stringify(message.assets)) continue;
    } else {
      const mine = el('article','','message user');
      if (message.attachments?.length) mine.append(inputFiles(message.attachments));
      if (message.text) mine.append(el('pre',message.text));
      mine.append(el('div', date(message.created) + ' · ' + message.model + ' · ' + effortLabel(message.effort), 'meta'));
      fragment.append(mine);
    }
    const reply = el('article','','message assistant');
    reply.dataset.status = message.status;
    reply.append(el('div','Codex · ' + (message.imageRatio && message.status === 'running' ? '正在生成图片…' : states[message.status]),'role'));
    if (message.hasImage) reply.append(imageButton(message));
    if (message.reply || (!message.hasImage && !message.error && !message.imageRatio)) {
      reply.append(await drawReply(message.reply, message.status, message.assets));
      if (message.status === 'completed') attachFiles(reply,message.assets);
    }
    if (message.error) reply.append(el('p',message.error,'meta'));
    const usage = [];
    if (message.tokens != null) usage.push(message.tokens.toLocaleString('zh-CN') + ' Token');
    if (message.weekDelta != null) usage.push('周额度 ' + deltaLabel(message.weekDelta));
    if (usage.length) reply.append(el('div',usage.join(' · '),'meta'));
    if (message.reply) reply.append(copyReply(message.reply,toast));
    if (index < keep) updates.push([index,reply]);
    else fragment.append(reply);
  }
  if (state.expired || state.chatKey !== key) return;
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  if (messages.length) log.dataset.conversation = state.chatId;
  else delete log.dataset.conversation;
  const keptNodes = keep * 2 + (keep && detail?.truncated ? 1 : 0);
  while (log.childElementCount > keptNodes) log.lastElementChild.remove();
  for (const [index,reply] of updates) log.children[index * 2 + (detail.truncated ? 2 : 1)].replaceWith(reply);
  log.append(fragment);
  state.painted = messages;
  state.truncated = detail?.truncated;
  if (switched || nearBottom) log.scrollTop = log.scrollHeight;
  chatUI.syncLatest();
}
async function showChat(rev, reconnect) {
  const overview = await api(reconnect ? 'chats?reconnect=1' : 'chats');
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
  $('connection-warning').hidden = available;
}
$('reconnect').onclick = () => perform($('reconnect'),refresh);
$('chat-reconnect').onclick = () => perform($('chat-reconnect'),async () => {
  $('chat-reconnect').textContent = '连接中…';
  try { await refresh(true); }
  finally { if (!state.expired) $('chat-reconnect').textContent = '重新连接'; }
});
window.addEventListener('offline',() => connection(false));
window.addEventListener('online',() => { if (!state.expired) void refresh(); });
async function refresh(reconnect = false) {
  if (state.expired) return;
  const rev = ++state.revision;
  try {
    const me = await api('me');
    if (state.expired || rev !== state.revision) return;
    if (state.me && me.sessionId !== state.me.sessionId) return leave();
    state.me = me;
    $('admin-tab').hidden = me.role !== 'owner';
    $('server-check').hidden = me.role !== 'owner';
    $('phone-guide').hidden = me.role !== 'owner' || !me.mobileUrl;
    $('account-name').textContent = me.username;
    $('avatar').textContent = me.username[0].toUpperCase();
    const view = state.view;
    if (view === 'chat') await showChat(rev,reconnect);
    else {
      const data = await api(view === 'security' ? 'sessions' : 'admin/dashboard');
      if (state.expired || rev !== state.revision) return;
      if (view === 'security') sessions(data);
      else dashboard(data);
    }
    if (state.expired || rev !== state.revision) return;
    connection(true);
    $('page-error').textContent = '';
  } catch (error) {
    if (!state.expired && rev === state.revision) {
      if (error instanceof TypeError) connection(false);
      else $('page-error').textContent = error.message;
    }
  }
}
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
  const files = attachments.files;
  if ((!text.trim() && !files.length) || state.chatSending || $('chat-send').disabled) return;
  $('chat-error').textContent = '';
  state.chatSending = true;
  if (files.length) state.upload = new AbortController();
  updateChatInput();
  try {
    if (!state.chatId) {
      const created = await api('chats',{});
      state.chatId = created.id;
      chatDrafts.delete(null);
    }
    // An interrupted HTTP response can leave a successfully queued message.
    state.chatRequest ??= crypto.randomUUID();
    const message = {id:state.chatRequest, conversationId:state.chatId, text,
      ...(state.creating && {imageRatio:$('image-ratio').value}),
      ...picker.selection};
    if (files.length) await sendWithFiles(api,message,files,attachments.progress,state.upload.signal);
    else await api('chats/send',message);
    if (state.expired) return;
    $('chat-input').value = '';
    attachments.restore();
    chatDrafts.delete(state.chatId);
    state.chatRequest = null;
    state.chatKey = '';
    await refresh();
    if (state.view === 'chat' && !state.expired) $('chat-log').scrollTop = $('chat-log').scrollHeight;
  } catch (error) {
    if (!state.expired) $('chat-error').textContent = error.name === 'AbortError'
      ? '上传已中断，草稿已保留。可再次点击发送。' : error.message;
  } finally {
    state.upload = null;
    state.chatSending = false;
    if (!state.expired) updateChatInput();
  }
};
updateChatInput();
await navigate('chat');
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
  clearTimeout(refreshTimeout);
  state.events?.close();
  discardDrafts();
  document.body.replaceChildren();
});
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
document.addEventListener('visibilitychange',() => { if (!document.hidden && !state.expired) void refresh(); });
async function poll() {
  if (state.expired) return;
  if (!document.hidden) await refresh();
  const waitingForCodex = state.view === 'chat' && state.chatCatalog?.connection?.checking;
  if (!state.expired) window.setTimeout(poll,!waitingForCodex && state.events?.readyState === 1 ? 30000 : 5000);
}
window.setTimeout(poll,5000);
