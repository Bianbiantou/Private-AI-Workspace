import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {sshTarget} from '../scripts/ssh-target.mjs';
import {checkCheckout,remoteCommand} from '../scripts/update-frontend.mjs';
import {ready} from '../scripts/open-personal.mjs';

test('个人入口识别正在运行的本机服务，拒绝跳转和其他应用',async ()=>{
  const live=await ready(async(url,options)=>{
    assert.equal(url,'http://127.0.0.1:4310/api/state');
    assert.equal(options.redirect,'error');
    return Response.json({direct:true,models:[]});
  });
  assert.equal(live,true);
  assert.equal(await ready(async()=>{throw new Error('closed',{cause:{code:'ECONNREFUSED'}});}),false);
  await assert.rejects(ready(async()=>new Response('other app')),/其他服务/);
  await assert.rejects(ready(async()=>Response.json({direct:false,models:[]})),/其他服务/);
  await assert.rejects(ready(async()=>{throw new Error('timeout');}),/服务状态/);
});

test('本地升级忽略未跟踪的说明文档，保留分支、暂存区和代码改动检查',()=>{
  const report='?? docs/项目报告.md\0';
  assert.doesNotThrow(()=>checkCheckout('main',''));
  assert.doesNotThrow(()=>checkCheckout('main',report+'?? docs/本地 记录.md\0'));
  for(const branch of ['','other']) assert.throws(()=>checkCheckout(branch,report),/切回本机 main/);
  for (const status of [' M docs/Accounts.md','A  docs/项目报告.md','M  public/app.js',
    ' D public/chat.css','?? docs/config.json','?? README.md','?? public/new.js','R  docs/新.md\0docs/旧.md']) {
    assert.throws(()=>checkCheckout('main',report+status+'\0'),/未提交的改动/);
  }
  assert.throws(()=>checkCheckout('main',' M public/app.js\0'+report),/public\/app\.js/);
});

test('启动与升级只接受 SSH 地址，升级验证文件名和提交号',async ()=>{
  for(const valid of ['server@debian','my_server','paw@192.0.2.15']) assert.equal(await sshTarget(valid),valid);
  for(const invalid of ['-p 1234','user:p@server','local && whoami','user@host:~/files','http://localhost']) {
    await assert.rejects(sshTarget(invalid),/地址无效/);
  }
  const pkg={name:'paw-ui-'+randomUUID()+'.bundle',tip:'f'.repeat(40)};
  const command=remoteCommand(pkg);
  assert.doesNotMatch(command,/PAW_WAIT_IDLE/);
  assert.ok(remoteCommand(pkg,true).includes('PAW_WAIT_IDLE=1 bash "$helper"'));
  assert.ok(command.includes(pkg.tip));
  assert.ok(command.includes(pkg.name));
  assert.match(command,/bash "\$helper" [a-f0-9]{40} [a-f0-9]{40} [a-f0-9]{40}$/);
  assert.ok(command.indexOf('git bundle verify')<command.indexOf('git bundle unbundle'));
  assert.throws(()=>remoteCommand({...pkg,name:'../package'}),/参数无效/);
  assert.throws(()=>remoteCommand({...pkg,tip:'other'}),/参数无效/);
});
