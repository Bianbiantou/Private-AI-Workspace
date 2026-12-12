import {drawQR} from './qr.js';
import {showRecovery} from './recovery.js';
const $ = id => document.getElementById(id);
let initialized = false, mode, ticket, busy = false;
const forms = {
  setup:['初始化管理员','首次使用需要设置密码，并绑定身份验证器。','下一步，绑定验证器'],
  enroll:['邀请注册','设置账号和密码后，使用身份验证器完成注册。','下一步，绑定验证器'],
  recover:['更换验证器','输入密码和一份恢复码，验证成功后可绑定新的验证器。','下一步，重新绑定'],
  login:['登录工作台','请使用工作台账号和身份验证器中的动态码。','登录'],
  pair:['绑定身份验证器','用手机验证器扫描二维码。若在同一设备操作，可手动输入密钥。请勿分享二维码或密钥。'],
  backup:['保存恢复码','仅显示一次。请将这 8 份恢复码离线保存。遗失验证器时，用密码和任一恢复码重新绑定，整批旧码将失效。']
};
const error = text => { $('auth-error').textContent = text; };
function clearPair() {
  $('secret').textContent = '';
  $('qr').width = 1;
  $('manual-key').open = false;
  $('verify').value = '';
  ticket = null;
}
function show(page) {
  mode = page;
  error('');
  clearPair();
  const [title,intro,button] = forms[page];
  document.title = title + ' · Private AI Workspace';
  $('form-title').textContent = title;
  $('form-intro').textContent = intro;
  const register = page === 'setup' || page === 'enroll';
  const login = page === 'login';
  $('setup-hint').hidden = page !== 'setup';
  $('credentials').hidden = !button;
  $('credentials').reset();
  $('invite-field').hidden = !register;
  $('invite-label').textContent = page === 'setup' ? '初始化码' : '邀请码';
  $('invite').placeholder = '粘贴一次性' + $('invite-label').textContent;
  $('invite').required = register;
  $('username').placeholder = register ? '3 至 32 位英文、数字等' : '输入账号';
  $('password').placeholder = register ? '12 至 128 个字符' : '输入密码';
  $('password').autocomplete = register ? 'new-password' : 'current-password';
  $('password').minLength = register ? 12 : 1;
  $('repeat-field').hidden = !register;
  $('repeat').required = register;
  $('code-field').hidden = register;
  $('code').required = !register && !!button;
  $('code-label').textContent = login ? '动态码' : '恢复码';
  $('code').placeholder = login ? '验证器中的 6 位数字' : '输入一份恢复码';
  $('code').inputMode = login ? 'numeric' : 'text';
  $('code').maxLength = login ? 6 : 32;
  $('access-submit').textContent = button || '';
  $('pair').hidden = page !== 'pair';
  $('backup').hidden = page !== 'backup';
  $('switcher').hidden = page === 'backup' || page === 'setup';
  $('login').hidden = !['enroll','recover'].includes(page);
  $('enroll').hidden = $('recover').hidden = !login;
  $('restart').hidden = page !== 'pair';
}
for (const page of ['login','enroll','recover']) $(page).onclick = () => show(page);
$('restart').onclick = () => show(initialized ? 'login' : 'setup');

async function submit(path, body) {
  const response = await fetch('/api/' + path, {method:'POST',
    headers:{'Content-Type':'application/json','X-PAW-Auth':'1'}, body:JSON.stringify(body)});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  if (result.ticket) {
    show('pair');
    ticket = result.ticket;
    $('secret').textContent = result.secret;
    drawQR($('qr'),result.uri);
    $('verify').focus({preventScroll:true});
  } else if (result.recoveryCodes) {
    show('backup');
    showRecovery($('backup'),result.recoveryCodes,() => location.replace('/'),'我已安全保存，进入工作台');
  } else {
    if (!(await fetch('/api/me')).ok) throw new Error('浏览器没有保存登录状态，请使用支持本机安全 Cookie 的浏览器。');
    location.replace('/');
  }
}
for (const form of document.querySelectorAll('form')) form.onsubmit = async event => {
  event.preventDefault();
  if (busy) return;
  error('');
  if ((mode === 'setup' || mode === 'enroll') && $('password').value !== $('repeat').value) {
    $('repeat').focus();
    return error('两次输入的密码不一致。');
  }
  busy = true;
  document.querySelectorAll('button').forEach(b => { b.disabled = true; });
  try {
    if (form.id === 'pair') await submit('confirm',{ticket,code:$('verify').value.trim()});
    else await submit(mode === 'setup' ? 'enroll' : mode, {
      invite:$('invite').value.trim(), username:$('username').value,
      password:$('password').value, code:$('code').value.trim()
    });
  } catch (e) { error(e.message); }
  finally {
    busy = false;
    document.querySelectorAll('button').forEach(b => { b.disabled = false; });
  }
};
window.addEventListener('pagehide', () => {
  clearPair();
  $('credentials').reset();
});
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
try {
  const response = await fetch('/api/setup');
  if (!response.ok) throw new Error();
  const setup = await response.json();
  initialized = setup.initialized;
  $('access-scope').textContent = setup.tailnet ? 'Tailscale 私网' : '本机访问';
  // A cross-site navigation can withhold Strict cookies until our first same-origin request.
  if (setup.signedIn) location.replace('/');
  else show(initialized ? 'login' : 'setup');
} catch { error('暂时无法连接服务器，请刷新页面。'); }
