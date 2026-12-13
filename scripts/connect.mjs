import {spawn} from 'node:child_process';
import {sshClient,sshTarget} from './ssh-target.mjs';

try {
  const target = await sshTarget(process.argv[2]);
  const ssh = sshClient('ssh');
  console.log('将通过 SSH 启动账号版工作台。密码仅在 SSH 提示时输入，输入不会显示。');
  const child = spawn(ssh,['-t','-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=30',
    '-o','ServerAliveCountMax=3','-L','127.0.0.1:14311:127.0.0.1:14311',target,
    'bash ~/projects/private-ai-workspace/scripts/open-private.sh'],{stdio:'inherit',shell:false});
  child.on('error',() => { console.error('无法启动系统 OpenSSH 客户端。'); process.exitCode=1; });
  child.on('exit',code => { process.exitCode=code ?? 1; });
} catch (e) {
  console.error(e.message);
  process.exitCode=1;
}
