// Debian smoke test. No user account, model request, or real conversation.
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {AppServer, codexEnvironment, publicNetworkConfig} from '../app-server.mjs';
import {configuredProxy} from './check-tailnet.mjs';

if (process.platform !== 'linux' || process.getuid() === 0) throw new Error('请在 Debian 普通用户下运行。');
const root = mkdtempSync(join(homedir(),'.paw-network-'));
const cwd = join(root,'work');
const home = join(root,'codex');
const run = promisify(execFile);
let reached = false;
const clients = [];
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
  const proxy = configuredProxy();
  if (proxy) process.env.PAW_CODEX_PROXY = proxy;
  marker(proxy ? 'managed-upstream' : 'managed-direct');
  // Use one temporary Codex home like the shared deployment. Initialize it
  // once before starting all three workspace threads at the same time.
  const roots = [cwd,join(root,'second'),join(root,'third')];
  for (const dir of roots) {
    if (dir !== cwd) mkdirSync(dir);
    clients.push(await AppServer.connect({cwd:dir,networkAccess:true}));
  }
  const threads = await Promise.all(clients.map((client,i) =>
    client.thread({cwd:roots[i],writable:true,networkAccess:true,model:'gpt-5.4'})));
  if (new Set(threads.map(t=>t.id)).size !== 3 || threads.some((t,i)=>t.cwd !== roots[i])) {
    throw new Error('并发对话编号或工作目录异常。');
  }
  marker('concurrency-3-ok');
  await Promise.all(clients.map(c=>c.close()));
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
    npm ping --registry=https://registry.npmjs.org/ --fetch-retries=0 --fetch-timeout=15000 >/dev/null && echo npm-ok || echo npm-error-$?
    curl -fsS --max-time 15 -o /dev/null https://github.com/ && echo github-ok || echo github-error-$?
    GIT_TERMINAL_PROMPT=0 timeout 15 git ls-remote --exit-code https://github.com/octocat/Hello-World.git HEAD >/dev/null && echo git-ok || echo git-error-$?
  `;
  const {stdout} = await run('codex',['sandbox','--','/bin/sh','-c',script],{cwd,timeout:60_000,env:codexEnvironment(process.env,true)});
  if (reached) throw new Error('本机测试端口不应收到来自沙箱的请求。');
  marker('isolation-ok');
  for (const line of stdout.split('\n')) if (/^(npm|github|git)-(ok|error-\d+)$/.test(line)) marker(line);
} catch (error) {
  marker('failed-' + (error.rpcCode ?? error.code ?? 'policy'));
  console.error(error.stderr?.slice(-1000) || error.message);
  process.exitCode = 1;
} finally {
  local.close();
  await Promise.all(clients.map(c=>c.close()));
  rmSync(root,{recursive:true,force:true});
}
