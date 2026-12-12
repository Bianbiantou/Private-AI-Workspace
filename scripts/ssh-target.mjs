import {readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline/promises';

export async function sshTarget(address) {
  const config = new URL('../runtime/debian-target.txt',import.meta.url);
  let target = address || (existsSync(config) && readFileSync(config,'utf8').trim());
  if (!target) {
    const input = createInterface({input:process.stdin,output:process.stdout});
    try { target = (await input.question('请输入 SSH 地址或别名，例如 server@my-debian，切勿输入密码\n> ')).trim(); }
    finally { input.close(); }
  }
  if (!/^(?:[a-zA-Z_][a-zA-Z0-9_-]{0,63}@)?[a-zA-Z0-9][a-zA-Z0-9_.-]{0,253}$/.test(target)) {
    throw new Error('SSH 地址无效。非默认端口可使用已配置的 SSH 别名。');
  }
  return target;
}
export function sshClient(name) {
  return process.platform === 'win32' ? join(process.env.SystemRoot,'System32','OpenSSH',name+'.exe') : name;
}
