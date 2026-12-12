import {spawnSync,execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {sshClient,sshTarget} from './ssh-target.mjs';

const workspace = resolve(import.meta.dirname,'..');
export const baseline = '9daf633e5b57b475cfaf0fe79dfeb3d4a805dc75';
const flags = ['-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ClearAllForwardings=yes','-o','ConnectTimeout=12'];
const hash = /^[0-9a-f]{40}$/;
const filename = /^paw-ui-[0-9a-f-]{36}\.bundle$/;

// Transfer only published Git objects reachable from the UI release. There is no
// checkout archive, node_modules, credentials or runtime directory in this file.
export function prepare(repo=workspace) {
  const git = (...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8',windowsHide:true}).trim();
  if (git('branch','--show-current')!=='main' || git('status','--porcelain')) {
    throw new Error('本机需要位于干净的 main 分支。未更改本机或服务器的文件。');
  }
  const tip=git('rev-parse','--verify','HEAD');
  if(!hash.test(tip) || tip===baseline || git('rev-parse','--verify','origin/main')!==tip) {
    throw new Error('请先确认本机版本已发布到 origin/main。');
  }
  git('merge-base','--is-ancestor',baseline,tip);
  // This updater intentionally cannot install arbitrary dependencies or services.
  const allowed = /^(?:public\/[\w.-]+|tests\/[\w.-]+\.test\.mjs|(?:private-server|server|jobs)\.mjs|scripts\/(?:connect\.mjs|open-personal\.mjs|ssh-target\.mjs|update-frontend\.mjs|apply-frontend\.sh)|Update-PAW\.cmd|Open-Personal\.cmd|README\.md|docs\/(?:Accounts|Debian)\.md)$/;
  const paths=git('log','--no-merges','--format=','--name-only',baseline+'..'+tip).split(/\r?\n/).filter(Boolean);
  if(paths.some(path=>!allowed.test(path)) || git('rev-list','--merges',baseline+'..'+tip)) {
    throw new Error('提交范围超出此界面升级包支持的文件。未发起 SSH 连接。');
  }
  const directory=join(repo,'runtime');
  mkdirSync(directory,{recursive:true});
  const name='paw-ui-'+randomUUID()+'.bundle';
  const path=join(directory,name);
  try {
    git('bundle','create',path,'HEAD','^'+baseline);
    if (git('bundle','list-heads',path)!==tip+' HEAD') throw new Error('升级包校验失败。');
    return {tip,directory,name,path};
  } catch(error) {
    rmSync(path,{force:true});
    throw error;
  }
}

export function remoteCommand({name,tip}) {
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
    'bash "$helper" '+tip+' '+baseline
  ].join('; ');
}

function run(tool,args,cwd) {
  const result=spawnSync(sshClient(tool),[...flags,...args],{cwd,stdio:'inherit',shell:false});
  if(result.error)throw result.error;
  if(result.status!==0) throw new Error('未能完成同步。请检查上方提示，确认主机指纹、连接和服务器任务状态后重试。');
}
async function update(){
  const pkg=prepare();
  try {
    const target=await sshTarget(process.argv[2]);
    console.log('准备同步 PAW 界面 '+pkg.tip.slice(0,8)+' 到 '+target+'。升级时请暂停上传。');
    console.log('传输和更新分别使用系统 OpenSSH，可能两次提示 Debian 登录密码。密码不会由 PAW 读取或保存。');
    run('scp',[pkg.name,target+':projects/private-ai-workspace/.git/'+pkg.name],pkg.directory);
    run('ssh',['-t',target,remoteCommand(pkg)],pkg.directory);
    console.log('升级完成。请重新打开手机工作台，或在已打开的网页上刷新。点击 PAW 图标可重播动画。');
  } finally {
    rmSync(pkg.path,{force:true});
  }
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  await update().catch(e=>{console.error(e.message);process.exitCode=1;});
}
