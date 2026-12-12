import {resolve} from 'node:path';
import {Accounts, RequestError} from '../identity.mjs';

if (process.getuid?.() === 0 || !process.stdout.isTTY || !process.stdin.isTTY) {
  console.error('请用运行工作台的普通用户在交互式终端完成初始化。');
  process.exitCode = 1;
} else {
  process.umask(0o077);
  const accounts = new Accounts(resolve(import.meta.dirname, '../data/private'));
  try {
    if (process.argv.includes('--if-needed') && accounts.hasOwner()) {
      console.log('管理员已初始化，请直接登录。');
    } else {
      const {code} = accounts.setup();
      console.log('请在 15 分钟内将下方一次性初始化码粘贴到本机工作台注册页。');
      console.log('重新生成会立即作废之前的初始化码。请勿截屏、转发或保存到日志。');
      console.log(code);
    }
  } catch (error) {
    if (!(error instanceof RequestError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  } finally { accounts.close(); }
}
