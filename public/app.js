import {drafts} from './drafts.js';
import {taskPanel} from './tasks.js';
import {renderQuestions} from './questions.js';
import {renderMarkdown, imagePreview} from './rich.js';
const $=s=>document.querySelector(s),state={data:null,ready:false,current:null,history:[],files:[],busy:false,used:false,requestId:null,scope:drafts.getItem('scope')||'projectless'};
const mobile = window.matchMedia('(max-width: 760px)');
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
function sidebar(show,focus=false) {
  document.body.classList.toggle('sidebar-open',show && mobile.matches);
  document.body.classList.toggle('sidebar-closed',!show && !mobile.matches);
  $('#menu').setAttribute('aria-expanded',String(show));
  $('main').inert=mobile.matches && show;
  if(focus) $(show ? '#close-sidebar' : '#menu').focus();
}
function syncLayout() {
  sidebar(!mobile.matches);
  resizeInput();
  syncLatest();
}
function syncLatest(){
  const box=$('#messages');
  $('#jump-latest').hidden=!box.dataset.conversation || box.scrollHeight-box.clientHeight-box.scrollTop<130;
}
function updateSend(){
  const hasInput=!!$('#message').value.trim()||state.files.length>0;
  $('#send').disabled=!hasInput||state.busy||!state.ready||!!state.current?.archived;
  $('#composer').classList.toggle('has-content',hasInput);
  $('#composer').setAttribute('aria-busy',String(state.busy));
  $('#add-file').disabled=state.busy||!state.ready;
  $('#message').readOnly=!state.ready||state.busy;
  for(const node of document.querySelectorAll('#model,#effort,#email,#notify,.starters button'))node.disabled=state.busy||!state.ready;
  for(const button of document.querySelectorAll('.attachment button'))button.disabled=state.busy;
}
function setBusy(value){
  state.busy=value;
  updateSend();
}
function selectPrompt(event){
  const source=event.target.closest('[data-prompt]');
  if(!source || state.busy || !state.data || state.current) return;
  const text=$('#message');
  if (text.value.trim()) return text.focus();
  text.value=source.dataset.prompt+'\n';
  text.dispatchEvent(new window.Event('input',{bubbles:true}));
  text.focus();
}
$('.starters').addEventListener('click',selectPrompt);
$('#messages').addEventListener('scroll',syncLatest,{passive:true});
$('#jump-latest').onclick=()=>{
  const box=$('#messages');
  box.scrollTo({top:box.scrollHeight,behavior:reduced.matches?'instant':'smooth'});
};
mobile.addEventListener?.('change',syncLayout);
window.addEventListener('resize',syncLatest);
syncLayout();
const labels={pending:'等待 Dot 接收',approved:'Dot 已接收，等待客户端空闲',sending:'正在转交',sent:'处理中',completed:'已完成',failed:'处理失败',interrupted:'已中断',uncertain:'结果待核对',cancelled:'已取消'};
const efforts={low:'低',medium:'中',high:'高',xhigh:'很高',max:'最高',ultra:'极高'};
const mails={skipped:'',none:'',sending:'通知邮件发送中',accepted:'通知邮件：服务器已接收',unknown:'通知邮件：发送结果未确认'};
function el(tag,text,cls){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;}
function toast(text){$('#toast').textContent=text;$('#toast').classList.add('show');window.clearTimeout(state.toastTimer);state.toastTimer=window.setTimeout(()=>$('#toast').classList.remove('show'),6500);}
window.addEventListener('paw-temporary-draft',()=>toast('浏览器限制了存储，当前草稿只能保留到关闭或刷新此页。'));
function disconnected() {
  $('#notice').textContent='和工作台的连接暂时中断，正在重连。未发送的内容会保留在输入框中。';
  $('#notice').classList.add('visible');
  $('#dot-status').textContent='正在重连';
  $('#dot-status').classList.remove('online');
  $('#desktop-dot').classList.remove('online');
  $('#desktop-status').textContent='未连接';
}
async function api(url,data,options={}){
  const response=await fetch(url,{...options,...(data!==undefined?{method:'POST',headers:{'Content-Type':'application/json','X-Dialog-CSRF':state.data.csrf},body:JSON.stringify(data)}:{})});
  const result=await response.json();if(!response.ok)throw new Error(result.error||'请求失败。');return result;
}
function selectOptions(node,items,current){node.replaceChildren(...items.map(([value,label])=>{const o=el('option',label);o.value=value;return o;}));if(items.some(i=>i[0]===current))node.value=current;}
function refreshEfforts(){if(!state.data)return;const m=state.data.models.find(m=>m.id===$('#model').value);selectOptions($('#effort'),(m?.efforts||[]).map(x=>[x,efforts[x]||x]),$('#effort').value||m?.defaultEffort);}
function renderList(){
  if(!state.data)return;
  const query=$('#search').value.trim().toLowerCase();const rows=state.data.conversations.filter(c=>c.scope===state.scope&&(!c.archived||$('#show-archived').checked)&&c.title.toLowerCase().includes(query)&&(!state.used||c.has_records));
  $('#count').textContent=rows.length;const list=$('#conversation-list');
  const signature=JSON.stringify([state.current?.id,rows]);if(list.dataset.signature===signature)return;list.dataset.signature=signature;list.replaceChildren();
  for(const c of rows){const b=el('button',undefined,'conversation'+(state.current?.id===c.id?' active':''));b.append(el('span',c.title,'title'));b.setAttribute('aria-current',state.current?.id===c.id?'page':'false');if(c.archived)b.append(el('small','已归档'));else if(!c.remote_id)b.append(el('small','待创建'));b.title=c.title;b.onclick=()=>choose(c);list.append(b);}
  if(!rows.length)list.append(el('p',query?'没有匹配的对话':'还没有对话，发送第一条消息后会显示在这里。','muted'));
}
async function choose(c,save=true){
  if(state.busy)return;
  if(save)saveDraft();
  state.current=c;
  drafts.setItem('current',c.id);
  state.files=[];
  state.requestId=null;
  loadDraft();
  $('#chat-title').textContent=c.title;
  $('#export').disabled=false;
  if(mobile.matches)sidebar(false);
  const box=$('#messages');
  if(box.dataset.conversation!==c.id){
    box.dataset.conversation='loading';
    box.replaceChildren(el('div','正在读取对话…','empty'));
    syncLatest();
  }
  renderList();
  try {await history();}
  catch {
    if(state.current?.id!==c.id)return;
    box.replaceChildren(el('div','暂时无法读取对话，请检查连接。','empty'));
    disconnected();
  }
}
function saveDraft(){if(!state.ready)return;drafts.setItem('draft:'+(state.current?.id||'new:'+state.scope),JSON.stringify({text:$('#message').value,model:$('#model').value,effort:$('#effort').value,files:state.files,requestId:state.requestId}));}
function loadDraft(){let d={};try{d=JSON.parse(drafts.getItem('draft:'+(state.current?.id||'new:'+state.scope))||'{}');}catch{}$('#message').value=d.text||'';if(state.data.models.some(m=>m.id===d.model))$('#model').value=d.model;refreshEfforts();if([...$('#effort').options].some(o=>o.value===d.effort))$('#effort').value=d.effort;state.files=d.files||[];state.requestId=d.requestId||null;renderFiles();resizeInput();}
function renderFiles(){$('#attachments').replaceChildren(...state.files.map(f=>{const chip=el('span',f.name,'attachment'),remove=el('button','×');remove.type='button';remove.setAttribute('aria-label','移除 '+f.name);remove.onclick=()=>{state.requestId=null;state.files=state.files.filter(x=>x.id!==f.id);renderFiles();saveDraft();};if(f.mime)chip.prepend(imagePreview('/api/files/'+f.id,f.name,true));chip.append(remove);return chip;}));updateSend();}
let historyRevision=0;
async function history(){if(!state.current)return;const selected=state.current.id,revision=++historyRevision;const result=await api('/api/history?id='+encodeURIComponent(selected));if(state.current?.id!==selected||revision!==historyRevision)return;const stable=rows=>JSON.stringify(rows.map(({updated,...row})=>row));const changed=stable(state.history)!==stable(result);state.history=result;if(changed||$('#messages').dataset.conversation!==selected)renderHistory();}
function renderHistory(){const box=$('#messages'),nearBottom=box.scrollHeight-box.scrollTop-box.clientHeight<100;const switched=box.dataset.conversation!==state.current.id;box.dataset.conversation=state.current.id;box.replaceChildren();
  if(!state.history.length){const d=el('div',undefined,'empty');d.append(el('p','在下方输入消息，继续这个对话。'),el('small','这里只显示通过本程序发送的消息和回复。'));box.append(d);}
  for(const r of state.history){const user=el('article',undefined,'message user');user.id='request-'+r.id;user.append(el('pre',r.payload.text||'（附件消息）'));for(const f of r.payload.files){const a=el('a','▤ '+f.name,'file-link');a.href='/api/files/'+f.id+'?download=1';if(f.mime)user.append(imagePreview('/api/files/'+f.id,f.name));a.download=f.name;user.append(a);}const meta=el('div',`${new Date(r.created).toLocaleString('zh-CN')} · ${r.payload.model} · ${efforts[r.payload.effort]||r.payload.effort}`,'meta');user.append(meta);box.append(user);
    const answer=el('article',undefined,'message assistant');
    answer.dataset.status=r.status;
    const waiting=(r.questions||[]).some(q=>q.status==='pending');
    const role=r.reply?(state.data.direct?'Codex · ':'Dot · '):'';
    answer.append(el('div',role+(waiting?'等待你的回答':(labels[r.status]||r.status)),'role'));
    if(r.reply){
      answer.append(renderMarkdown(r.reply,r.assets));
      for(const f of Object.values(r.assets||{})){
        const a=el('a','下载 '+f.name,'file-link');
        a.href='/api/files/'+f.id+'?download=1';
        a.download=f.name;
        answer.append(a);
      }
      const copy=el('button','复制回复','copy-reply');
      copy.onclick=async()=>{
        try {await window.navigator.clipboard.writeText(r.reply);toast('已复制回复。');}
        catch {toast('复制失败，请选择文字复制。');}
      };
      answer.append(copy);
    }else{
      const queued=state.data.direct?'已加入本机队列。':'消息和附件已保存在本机，等待 Dot 接收。';
      const note=r.status==='pending'?queued:r.status==='cancelled'?'本次请求已取消。':'处理状态会自动更新。';
      answer.append(el('div',note,'meta'));
    }
    const status=el('div',undefined,'meta');status.title='请求编号：'+r.id;if(mails[r.mail_status])status.append(el('span',mails[r.mail_status],'badge'));if(r.error)status.append(el('div',r.error));if(r.status==='pending'||(state.data.direct&&r.status==='sent')){const b=el('button',r.status==='sent'?'中断任务':'取消排队');b.onclick=async()=>{try{await api('/api/cancel',{id:r.id});await history();}catch(e){toast(e.message);}};status.append(b);}if(r.status==='uncertain'||(!state.data.direct&&r.status==='sent')){const b=el('button','核对客户端结果');b.onclick=async()=>{b.disabled=true;try{await api('/api/reconcile',{id:r.id});await history();}catch(e){toast(e.message);}finally{b.disabled=false;}};status.append(b);}answer.append(renderQuestions(r,api,history,toast));answer.append(status);box.append(answer);
  }if(switched||nearBottom)box.scrollTop=box.scrollHeight;
  syncLatest();
}
const updateTasks=taskPanel({
  api, labels, el, refresh,
  async jump(row) {
    if (state.busy) throw new Error('正在处理文件或消息，请稍后再试。');
    const conversation=state.data.conversations.find(c=>c.id===row.conversation_id);
    if (!conversation) throw new Error('对话列表已变化，请刷新。');
    await choose(conversation);
    const target=document.getElementById('request-'+row.id);
    target?.scrollIntoView({block:'center'});
    if(!reduced.matches)target?.animate([{boxShadow:'0 0 0 3px var(--stroke)'},{boxShadow:'0 0 0 3px transparent'}],{duration:1200});
  }
});
let refreshRevision=0, updates;
async function refresh(){
  const revision=++refreshRevision;
  let d;
  try {d=await api('/api/state',undefined,{signal:AbortSignal.timeout?.(15000)});}
  catch(error){if(revision===refreshRevision)disconnected();throw error;}
  if (revision!==refreshRevision) return;
  state.data=d;
  const project=$('#scope option[value="workbench-project"]');project.hidden=!d.project;
  project.textContent=d.project||'选定项目';
  if(!d.project&&state.scope!=='projectless'){state.scope='projectless';$('#scope').value=state.scope;}
  $('#desktop-status').textContent=d.connection.ok?'客户端已连接':'客户端连接异常';$('#desktop-dot').classList.toggle('online',d.connection.ok);
  const dotStatus=$('#dot-status');
  if (d.direct) {
    document.title='Private AI Workspace';
    document.body.classList.add('direct');
    labels.pending='等待执行';
    $('#open-tasks').hidden=false;
    $('#task-count').hidden=!d.pending;
    $('#task-count').textContent=d.pending;
    if (!updates && typeof EventSource!=='undefined') {
      updates=new EventSource('/api/updates');
      updates.onmessage=()=>refresh().catch(()=>{});
    }
    dotStatus.textContent='Codex 直连';
    dotStatus.classList.toggle('online',d.connection.ok);
    $('#desktop-status').textContent=d.connection.ok?'已连接':'未连接';
    $('#notice').textContent=d.connection.error||'';
    $('#notice').classList.toggle('visible',!d.connection.ok);
  } else {
    dotStatus.textContent=d.dot.connected?'Dot 已连接':d.dot.expires?'Dot 订阅已到期':'Dot 待连接';
    dotStatus.title=d.dot.lifetime==='persistent'?'事件订阅长期有效':d.dot.expires?'订阅有效期至 '+new Date(d.dot.expires).toLocaleString('zh-CN'):'';
    dotStatus.classList.toggle('online',d.dot.connected);
    $('#notice').textContent=!d.connection.ok?(d.connection.error||'正在连接客户端…'):!d.dot.connected?`${dotStatus.textContent}，发送后将暂存在本机。`:'';$('#notice').classList.toggle('visible',!d.connection.ok||!d.dot.connected);
  }
  const catalog=JSON.stringify(d.models);
  if(state.catalog!==catalog){
    state.catalog=catalog;
    selectOptions($('#model'),d.models.map(m=>[m.id,m.name]),$('#model').value);
    refreshEfforts();
  }
  if(!state.notificationDirty&&!state.notificationSaving&&d.notification.version>=(state.notificationVersion??0)){$('#email').value=d.notification.email;$('#notify').checked=d.notification.enabled;state.notificationVersion=d.notification.version;}
  $('#email-options').replaceChildren(...d.emails.map(email=>{const o=el('option');o.value=email;return o;}));
  if(state.current)state.current=d.conversations.find(c=>c.id===state.current.id)||state.current;
  if(!state.ready) {
    state.ready=true;
    const previous=d.conversations.find(c=>c.id===drafts.getItem('current')&&c.scope===state.scope);
    if(previous)return choose(previous,false);
    loadDraft();
  }
  renderList();
  updateSend();
  await Promise.all([history(),updateTasks()]);
}
async function addFiles(files){
  if(state.busy||!state.ready||!files.length)return; if(state.files.length+files.length>12)return toast('最多添加 12 个附件。');setBusy(true);
  try{for(const f of files){if(f.size>50*1024*1024)throw new Error(f.name+' 超过 50 MB。');const r=await fetch('/api/upload',{method:'POST',headers:{'X-Dialog-CSRF':state.data.csrf,'X-File-Name':encodeURIComponent(f.name)},body:f});const p=await r.json();if(!r.ok)throw new Error(p.error);state.requestId=null;state.files.push(p);renderFiles();}saveDraft();}catch(e){toast(e.message);}finally{setBusy(false);$('#file-input').value='';}
}
// 新对话先作为草稿，首次发送时自动命名并创建，避免反复弹窗。
function resizeInput(){
  const input=$('#message');
  input.style.height='auto';
  input.style.height=Math.min(input.scrollHeight,180)+'px';
  updateSend();
}
function newChat(){
  if(state.busy||!state.data)return;
  drafts.removeItem('current');
  saveDraft();
  state.current=null;
  state.history=[];
  $('#chat-title').textContent=state.scope==='projectless'?'新对话':`新对话 · ${state.data.project}`;
  $('#export').disabled=true;
  $('#messages').replaceChildren();
  delete $('#messages').dataset.conversation;
  loadDraft();
  if(mobile.matches)sidebar(false);
  renderList();
  syncLatest();
  $('#message').focus();
}
$('#composer').onsubmit=async e=>{
  e.preventDefault();if(state.busy||!state.data)return;
  const text=$('#message').value;if(!text.trim()&&!state.files.length)return toast('请输入消息或添加文件。');
  if(state.current?.archived)return toast('已归档对话暂不支持发送。');
  if(!state.data.models.length)return toast('尚无模型可用，请先打开并登录本机 Codex。');
  if($('#notify').checked&&(!$('#email').value.trim()||!$('#email').checkValidity()))return toast('请输入有效的通知邮箱。');
  setBusy(true);
  try{
    await saveNotification();
    if(!state.current){
      const title=(text.trim().split('\n')[0]||state.files[0]?.name||'新对话').slice(0,40);
      state.current=await api('/api/conversations',{title,scope:state.scope});drafts.setItem('current',state.current.id);
      $('#chat-title').textContent=state.current.title;$('#export').disabled=false;
      saveDraft();drafts.removeItem('draft:new:'+state.scope);
    }
    const payload={id:state.requestId||crypto.randomUUID(),conversationId:state.current.id,text,model:$('#model').value,effort:$('#effort').value,notify:$('#notify').checked,email:$('#notify').checked?$('#email').value.trim():'',attachmentIds:state.files.map(f=>f.id)};
    state.requestId=payload.id;saveDraft();await api('/api/requests',payload);
    $('#message').value='';state.files=[];state.requestId=null;renderFiles();resizeInput();saveDraft();
    await refresh();$('#messages').scrollTop=$('#messages').scrollHeight;
  }catch(error){toast(error.message);}finally{setBusy(false);$('#message').focus();}
};
$('#message').addEventListener('input',()=>{state.requestId=null;resizeInput();saveDraft();});$('#model').onchange=()=>{state.requestId=null;refreshEfforts();saveDraft();};$('#effort').onchange=()=>{state.requestId=null;saveDraft();};
$('#message').onkeydown=e=>{
  if(e.key!=='Enter'||e.shiftKey||e.isComposing||e.keyCode===229)return;
  if(window.matchMedia('(pointer:coarse)').matches && !e.metaKey && !e.ctrlKey)return;
  e.preventDefault();
  if(!$('#send').disabled)$('#composer').requestSubmit();
};
$('#new-chat').onclick=$('#quick-new').onclick=newChat;
$('#scope').value=state.scope;$('#scope').onchange=()=>{if(state.busy||!state.data){$('#scope').value=state.scope;return;}saveDraft();state.scope=$('#scope').value;state.current=null;drafts.setItem('scope',state.scope);loadDraft();newChat();};
$('#message').addEventListener('paste',e=>{const files=[...e.clipboardData.files];if(files.length){e.preventDefault();addFiles(files);}});
$('#search').oninput=renderList;
$('#search').onkeydown=event=>{
  if(event.key==='Enter'&&!event.isComposing&&event.keyCode!==229){
    event.preventDefault();
    $('#conversation-list .conversation')?.click();
  }
};
$('#show-archived').onchange=renderList;
$('#show-used').onchange=()=>{state.used=$('#show-used').checked;renderList();};
$('#refresh').onclick=$('#retry-chat').onclick=async()=>{
  $('#refresh').disabled=$('#retry-chat').disabled=true;
  try {
    if (state.data) await api('/api/refresh',{});
    await refresh();
    if(state.data?.connection.ok)toast('对话列表已刷新。');
  } catch(error) {
    if(error instanceof TypeError)disconnected();
    else toast(error.message);
  } finally {$('#refresh').disabled=$('#retry-chat').disabled=false;}
};
$('#add-file').onclick=()=>$('#file-input').click();$('#file-input').onchange=()=>addFiles([...$('#file-input').files]);
$('#export').onclick=()=>{if(state.current)location.href='/api/export?id='+encodeURIComponent(state.current.id);};
$('#connection').onclick=()=>{
  if(!state.data)return toast('正在连接，请稍后打开设置。');
  const badge=$('#dot-status');
  $('#connection-details').replaceChildren(el('p','客户端：'+(state.data.connection.ok?'已连接':state.data.connection.error)),el('p',badge.textContent+(badge.title?' · '+badge.title:'')));
  if (state.data.direct) $('#connection-details').append(el('p','仅供本人使用。任务依次执行，文件保存在服务器的独立对话目录中。此模式未启用邮件、Dot 和 MCP。'));
  $('#connection-dialog').showModal();
};$('#close-connection').onclick=()=>$('#connection-dialog').close();
$('#menu').onclick=()=>sidebar(true,true);
async function saveNotification(){
  clearTimeout(state.notificationTimer);
  if(state.notificationSaving){await state.notificationSaving;if(state.notificationDirty)return saveNotification();return;}
  if(!state.notificationDirty)return;
  const value={email:$('#email').value.trim(),enabled:$('#notify').checked,version:state.notificationVersion};
  if(value.email&&!$('#email').checkValidity())throw new Error('请输入有效邮箱；设置尚未保存。');
  state.notificationDirty=false;
  state.notificationSaving=api('/api/notification-settings',value).then(result=>{state.notificationVersion=result.version;state.data.notification=result;$('#email-save-status').textContent='已同步到各端';}).catch(async error=>{state.notificationDirty=true;try{state.notificationVersion=(await api('/api/state')).notification.version;}catch{}$('#email-save-status').textContent='未保存：'+error.message;throw error;}).finally(()=>{state.notificationSaving=null;});
  return state.notificationSaving;
}
function notificationChanged(){state.requestId=null;state.notificationDirty=true;$('#email-save-status').textContent='正在保存…';clearTimeout(state.notificationTimer);state.notificationTimer=setTimeout(()=>saveNotification().catch(e=>toast(e.message)),600);}
$('#notify').onchange=()=>{if(!$('#notify').checked&&!$('#email').checkValidity()){$('#email').value=state.data.notification.email;toast('邮箱输入尚未完成，先保留已保存的地址并关闭通知。');}notificationChanged();saveNotification().catch(e=>toast(e.message));};
$('#email').addEventListener('input',notificationChanged);
$('#email').addEventListener('change',()=>saveNotification().catch(e=>toast(e.message)));

document.addEventListener('keydown',e=>{
  if(document.querySelector('dialog[open]')||e.isComposing)return;
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){
    e.preventDefault();
    sidebar(true);
    $('#search').focus();
    $('#search').select();
  }else if(e.key==='Escape' && document.body.classList.contains('sidebar-open')){
    if(document.activeElement===$('#search') && $('#search').value)return;
    sidebar(false,true);
  }
});
document.addEventListener('dragover',e=>{e.preventDefault();if(e.dataTransfer?.types.includes('Files'))document.body.classList.add('dragging');});document.addEventListener('dragleave',e=>{if(!e.relatedTarget)document.body.classList.remove('dragging');});document.addEventListener('drop',e=>{e.preventDefault();document.body.classList.remove('dragging');addFiles([...e.dataTransfer.files]);});
window.addEventListener('beforeunload',saveDraft);
$('#notify').checked=false;$('#email').disabled=false;
window.addEventListener('offline',disconnected);
window.addEventListener('online',()=>refresh().catch(()=>{}));
await refresh().catch(()=>{});
async function poll(){
  try { await refresh(); } catch {}
  window.setTimeout(poll, updates?.readyState===1 ? (state.data.pending ? 3000 : 10000) : state.data?.direct && state.data.pending ? 1200 : 5000);
}
window.setTimeout(poll, 2000);

$('#tunnel-form').onsubmit=async e=>{
  e.preventDefault();const button=e.submitter;button.disabled=true;
  try{await api('/api/tunnel/connect',{key:$('#tunnel-key').value});$('#tunnel-key').value='';$('#tunnel-result').textContent='凭据已加密保存，隧道正在连接。';await refresh();}
  catch(error){$('#tunnel-result').textContent=error.message;}finally{button.disabled=false;}
};

$('#close-sidebar').onclick=$('#sidebar-backdrop').onclick=()=>sidebar(false,true);
