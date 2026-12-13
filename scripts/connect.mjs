import {spawn} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';
import {sshClient,sshTarget} from './ssh-target.mjs';
import {probeHttps,validateOrigin} from './private-https.mjs';

const directory = resolve(import.meta.dirname,'../runtime');
const config = join(directory,'tailnet-url.txt');

export async function privateUrl(value,probe = probeHttps) {
  const origin = validateOrigin(value.trim().replace(/\/$/,''));
  if (!await probe(origin)) throw new Error('无法确认账号版私网入口。');
  return origin + '/';
}

async function connect(arg) {
  const setup = arg === '--setup';
  if (setup || (!arg && existsSync(config))) {
    let url;
    try {
      let value;
      if (setup) {
        console.log('先连接 Tailscale。验证成功后会将网址保存到 runtime/tailnet-url.txt，替换原设置。');
        const input = createInterface({input:process.stdin,output:process.stdout});
        try { value = await input.question('粘贴「账号安全 → 私网访问」里的 HTTPS 网址，留空取消\n> '); }
        finally { input.close(); }
        if (!value.trim()) return;
      } else value = readFileSync(config,'utf8');
      url = await privateUrl(value);
    } catch {
      if (setup) throw new Error('验证失败，请检查 Tailscale 连接、私网网址和账号服务。原设置未变。');
      console.log('私网直连暂不可用，将尝试 SSH 转发。请检查 Tailscale 和已保存的网址。');
    }
    if (url) {
      if (setup) {
        mkdirSync(directory,{recursive:true});
        writeFileSync(config,url+'\n',{mode:0o600});
      }
      console.log('私网直连，无需保留此窗口。浏览器请打开 '+url);
      if (process.platform === 'win32') {
        const browser = spawn(join(process.env.SystemRoot,'explorer.exe'),[url],{stdio:'ignore',windowsHide:true});
        browser.on('error',()=>{ console.error('请手动打开 '+url); process.exitCode=1; });
        browser.unref();
      }
      return;
    }
  }
  const target = await sshTarget(arg === '--ssh' ? undefined : arg);
  const ssh = sshClient('ssh');
  console.log('本机访问使用 SSH 转发，密码仅在 SSH 提示时输入。私网网址可在已连接 Tailscale 的设备上直接打开。');
  const child = spawn(ssh,['-t','-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=30',
    '-o','ServerAliveCountMax=3','-L','127.0.0.1:14311:127.0.0.1:14311',target,
    'bash ~/projects/private-ai-workspace/scripts/open-private.sh'],{stdio:'inherit',shell:false});
  child.on('error',() => { console.error('无法启动系统 OpenSSH 客户端。'); process.exitCode=1; });
  child.on('exit',code => { process.exitCode=code ?? 1; });
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  await connect(process.argv[2]).catch(e=>{ console.error(e.message); process.exitCode=1; });
}
