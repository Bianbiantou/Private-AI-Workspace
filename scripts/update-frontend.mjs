import {spawn,spawnSync,execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {sshClient,sshTarget} from './ssh-target.mjs';

const workspace = resolve(import.meta.dirname,'..');
export const baseline = '9daf633e5b57b475cfaf0fe79dfeb3d4a805dc75';
// The member chat release includes the reviewed backend, test fixture and
// service template. Keep the old bundle prerequisite for earlier installations.
const memberRelease = 'c1c259bde2061447aec290e6ebee0fa507287cdc';
const flags = ['-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ClearAllForwardings=yes','-o','ConnectTimeout=12'];
const hash = /^[0-9a-f]{40}$/;
const filename = /^paw-ui-[0-9a-f-]{36}\.bundle$/;

// Porcelain v1 with -z keeps Chinese names intact and includes both status
// columns. Only new, unstaged documentation may be omitted from the update.
export function checkCheckout(branch,status) {
  if (branch!=='main') {
    throw new Error('请先切回本机 main 分支。未发起 SSH 连接。');
  }
  const blocked=status.split('\0').find(line=>line && !/^\?\? docs\/[^/]+\.md$/i.test(line));
  if (blocked) {
    throw new Error('本机存在未提交的改动（'+JSON.stringify(blocked.slice(3))+'）。请用 git status 检查。未发起 SSH 连接。');
  }
}

// Build from committed objects only. Local documentation is never staged.
export function prepare(repo=workspace) {
  const git = (...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8',windowsHide:true}).trimEnd();
  checkCheckout(git('branch','--show-current'),git('status','--porcelain=v1','--untracked-files=all','-z'));
  const tip=git('rev-parse','--verify','HEAD');
  if(!hash.test(tip) || tip===baseline || git('rev-parse','--verify','origin/main')!==tip) {
    throw new Error('请先确认本机版本已发布到 origin/main。');
  }
  git('merge-base','--is-ancestor',baseline,tip);
  git('merge-base','--is-ancestor',memberRelease,tip);
  // Only the pinned history includes changes to the service template. Check
  // every later commit, including changes to the Codex bridge and its fixture.
  const allowed = /^(?:public\/[\w.-]+|tests\/(?:[\w.-]+\.test|fixtures\/app-server)\.mjs|(?:private-server|identity|member-chat|chat-usage|chat-images|chat-files|chat-inputs|app-server|server|service|models|jobs|tailnet)\.mjs|scripts\/(?:(?:connect|open-personal|ssh-target|update-frontend|check-network|check-tailnet|private-https)\.mjs|(?:apply-frontend|open-private)\.sh)|(?:Update-PAW|Open-PAW|Open-Personal)\.cmd|README\.md|docs\/(?:Accounts|Debian)\.md)$/;
  const paths=git('log','--no-merges','--no-renames','--format=','--name-only','-z',memberRelease+'..'+tip).split('\0').filter(Boolean);
  const unsupported=paths.find(path=>!allowed.test(path));
  if(unsupported || git('rev-list','--merges',baseline+'..'+tip)) {
    throw new Error('升级包不支持'+(unsupported ? '文件 '+JSON.stringify(unsupported) : '合并提交')+'。未发起 SSH 连接。');
  }
  const directory=join(repo,'runtime');
  mkdirSync(directory,{recursive:true});
  const name='paw-ui-'+randomUUID()+'.bundle';
  const path=join(directory,name);
  try {
    git('bundle','create',path,'HEAD','^'+baseline);
    git('bundle','verify','--quiet',path);
    if (git('bundle','list-heads',path)!==tip+' HEAD') throw new Error('升级包校验失败。');
    return {tip,directory,name,path};
  } catch(error) {
    rmSync(path,{force:true});
    throw error;
  }
}

export function remoteCommand({name,tip},wait = false) {
  if (!filename.test(name) || !hash.test(tip)) throw new Error('升级包参数无效。');
  // The SSH command contains only ASCII constants, a random filename and commit IDs.
  return [
    'set -eu','cd "$HOME/projects/private-ai-workspace"',
    'bundle=.git/'+name, 'helper="$bundle.sh"',
    'trap \'rm -f -- "$bundle" "$helper"\' EXIT',
    'git bundle verify "$bundle" >/dev/null',
    'test "$(git bundle list-heads "$bundle")" = "'+tip+' HEAD"',
    'git bundle unbundle "$bundle" >/dev/null',
    'git show '+tip+':scripts/apply-frontend.sh > "$helper"',
    (wait ? 'PAW_WAIT_IDLE=1 ' : '')+'bash "$helper" '+tip+' '+baseline+' '+memberRelease
  ].join('; ');
}

function run(tool,args,cwd) {
  const result=spawnSync(sshClient(tool),[...flags,...args],{cwd,stdio:'inherit',shell:false});
  if(result.error)throw result.error;
  if(result.status!==0) throw new Error('未能完成同步。请检查上方提示，确认主机指纹、连接和服务器任务状态后重试。');
}
// Keep password prompts on the local console. Only fixed deployment markers,
// never SSH output, addresses or credentials, go into the local receipt.
async function applyRemote(target,pkg,wait) {
  const receipt=join(pkg.directory,'update-result.json');
  const status={version:pkg.tip,checks:[],state:'running'};
  const save=()=>writeFileSync(receipt,JSON.stringify(status)+'\n',{mode:0o600});
  save();
  const ssh=spawn(sshClient('ssh'),[...flags,'-o','ServerAliveInterval=30','-t',target,remoteCommand(pkg,wait)],{
    cwd:pkg.directory,stdio:['inherit','pipe','inherit'],shell:false
  });
  const done=new Promise((resolve,reject)=>{
    ssh.once('error',reject);
    ssh.once('close',resolve);
  });
  const lines=createInterface({input:ssh.stdout,crlfDelay:Infinity});
  lines.on('line',line=>{
    console.log(line);
    const match=/^PAW_(?:NETWORK|UPDATE) ([a-z0-9-]{1,48})$/.exec(line);
    if(match) { status.checks.push(match[1]); save(); }
  });
  try {
    if(await done!==0) throw new Error('服务器更新失败，请检查上方提示。');
    status.state='verified';
  } catch (error) {
    status.state='failed';
    throw error;
  } finally { save(); }
}
async function update(){
  const pkg=prepare();
  try {
    if (process.argv[2]==='--check') {
      console.log('本地升级包校验通过，版本 '+pkg.tip.slice(0,8)+'。未连接服务器。');
      return;
    }
    const wait=process.argv[2]==='--wait';
    const target=await sshTarget(process.argv[wait?3:2]);
    console.log('准备同步 PAW '+pkg.tip.slice(0,8)+' 到 '+target+'。升级时请暂停上传和对话。');
    console.log('成员对话共用服务器的 Codex 额度，允许在对话目录内写文件和执行命令。');
    console.log('传输和更新分别使用系统 OpenSSH，可能两次提示 Debian 登录密码。密码不会由 PAW 读取或保存。');
    run('scp',[pkg.name,target+':projects/private-ai-workspace/.git/'+pkg.name],pkg.directory);
    await applyRemote(target,pkg,wait);
    console.log('升级完成。请重新打开手机工作台，或在已打开的网页上刷新。点击 PAW 图标可重播动画。');
  } finally {
    rmSync(pkg.path,{force:true});
  }
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  await update().catch(e=>{console.error(e.message);process.exitCode=1;});
}
