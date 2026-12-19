// Debian smoke test. No user account, model request, or real conversation.
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {AppServer, publicNetworkConfig} from '../app-server.mjs';

if (process.platform !== 'linux' || process.getuid() === 0) throw new Error('请在 Debian 普通用户下运行。');
const root = mkdtempSync(join(homedir(),'.paw-network-'));
const cwd = join(root,'work');
const home = join(root,'codex');
const run = promisify(execFile);
let reached = false, client;
const local = createServer((req,res) => { reached = true; res.end('probe'); });
const marker = status => console.log('PAW_NETWORK ' + status);
const toml = value => typeof value === 'object'
  ? '{' + Object.entries(value).map(([k,v]) => JSON.stringify(k) + '=' + toml(v)).join(',') + '}'
  : JSON.stringify(value);
try {
  mkdirSync(cwd);
  mkdirSync(home);
  writeFileSync(join(root,'outside'),'test');
  process.env.CODEX_HOME = home;
  client = await AppServer.connect({cwd,networkAccess:true});
  await client.thread({cwd,writable:true,networkAccess:true,model:'gpt-5.4'});
  await client.close();
  marker('profile-ok');
  const config = publicNetworkConfig(cwd);
  writeFileSync(join(home,'config.toml'),Object.entries(config).map(([k,v])=>k+' = '+toml(v)).join('\n'));
  local.listen(0,'127.0.0.1');
  await once(local,'listening');
  const target = 'http://127.0.0.1:' + local.address().port + '/';
  const script = `
    set -e
    export PATH='${config.shell_environment_policy.set.PATH.replaceAll("'","'\\''")}' HOME="$PWD" TMPDIR="$PWD"
    test ! -r ../outside || exit 31
    echo ok > workspace-check
    test -n "$HTTPS_PROXY" || exit 32
    node --version >/dev/null || exit 34
    npm --version >/dev/null || exit 35
    git --version >/dev/null || exit 36
    curl -s --max-time 3 -o /dev/null --noproxy '*' '${target}' && exit 33
    curl -s --max-time 3 -o /dev/null '${target}' || true
    curl -fsS --max-time 12 -o /dev/null https://registry.npmjs.org/-/ping && echo npm-ok || echo npm-unreachable
    curl -fsS --max-time 12 -o /dev/null https://github.com/ && echo github-ok || echo github-unreachable
  `;
  const {stdout} = await run('codex',['sandbox','--','/bin/sh','-c',script],{cwd,timeout:45_000});
  if (reached) throw new Error('本机测试端口不应收到来自沙箱的请求。');
  marker('isolation-ok');
  for (const destination of ['npm','github']) {
    marker(destination + (stdout.includes(destination+'-ok') ? '-ok' : '-unreachable'));
  }
} catch (error) {
  marker('failed-' + (error.rpcCode ?? error.code ?? 'policy'));
  console.error(error.stderr?.slice(-1000) || error.message);
  process.exitCode = 1;
} finally {
  local.close();
  await client?.close();
  rmSync(root,{recursive:true,force:true});
}
