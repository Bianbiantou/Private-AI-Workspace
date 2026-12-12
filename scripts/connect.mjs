import {readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline/promises';

const config = new URL('../runtime/debian-target.txt',import.meta.url);
let target = process.argv[2] || (existsSync(config) && readFileSync(config,'utf8').trim());
if (!target) {
  const input = createInterface({input:process.stdin,output:process.stdout});
  try { target = (await input.question('请输入 SSH 地址或别名，例如 server@my-debian，切勿输入密码\n> ')).trim(); }
  finally { input.close(); }
}
if (!/^(?:[a-zA-Z_][a-zA-Z0-9_-]{0,63}@)?[a-zA-Z0-9][a-zA-Z0-9_.-]{0,253}$/.test(target)) {
  console.error('SSH 地址无效。非默认端口可使用已配置的 SSH 别名。');
  process.exitCode = 1;
} else {
  const ssh = process.platform === 'win32' ? join(process.env.SystemRoot,'System32','OpenSSH','ssh.exe') : 'ssh';
  console.log('将通过 SSH 启动文件工作台。密码仅在 SSH 提示时输入，输入不会显示。');
  const child = spawn(ssh,['-t','-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=30',
    '-o','ServerAliveCountMax=3','-L','127.0.0.1:14311:127.0.0.1:14311',target,
    'bash ~/projects/private-ai-workspace/scripts/open-private.sh'],{stdio:'inherit',shell:false});
  child.on('error',() => { console.error('无法启动系统 OpenSSH 客户端。'); process.exitCode=1; });
  child.on('exit',code => { process.exitCode=code ?? 1; });
}
