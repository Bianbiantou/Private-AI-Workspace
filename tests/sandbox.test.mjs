import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {containerArgs, image, DockerRunner, supported, isolated, IsolationError} from '../sandbox.mjs';

const measurements = {
  uid:65532,gid:65532,groups:[65532],net:['lo'],caps:0,seccomp:2,noNewPrivileges:1,
  rootReadonly:true,temporary:true,nofile:[96,96],limits:['75000 100000','402653184','0','48']
};

test('每个容器均需报告完全符合限制的身份、网络、文件系统与资源配置', () => {
  assert.equal(isolated(measurements),true);
  for (const key of Object.keys(measurements)) assert.equal(isolated({...measurements,[key]:undefined}),false);
  for (const change of [{uid:0},{gid:0},{groups:[65532,0]},{net:['lo','eth0']},{caps:1},{seccomp:0},
    {noNewPrivileges:0},{rootReadonly:false},{temporary:false},{nofile:[96,100]},
    ...measurements.limits.map((_,i) => ({limits:measurements.limits.with(i,'max')}))]) {
    assert.equal(isolated({...measurements,...change}),false);
  }
  assert.equal(isolated(null),false);
});

test('隔离检查通过前管道内没有任务或文件字节，分段报告通过后才能开始发送', {timeout:12000}, async t => {
  const dir = mkdtempSync(join(tmpdir(),'paw-measure-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const runner = new DockerRunner();
  runner.bin = process.execPath;
  runner.options = {cwd:dir,windowsHide:true};
  runner.program = 'unused';
  runner.packages = [];
  const input = Buffer.from('test input');
  const start = info => {
    // A local process simulates the Docker CLI's two streams, without a real container.
    writeFileSync(join(dir,'run'), `
      const fs = require('node:fs');
      const line = JSON.stringify(${JSON.stringify(info)}) + '\\n';
      let permitted = false;
      process.stdin.on('data', data => fs.appendFileSync(permitted ? 'accepted' : 'early', data));
      process.stdin.on('end', () => {
        if (permitted) console.log(JSON.stringify({summary:'ok',files:[{name:'checksum.txt',base64:'b2s='}]}));
      });
      process.stdout.write(line.slice(0,5));
      setTimeout(() => {
        permitted = ${isolated(info)};
        process.stdout.write(line.slice(5));
      },100);
    `);
    writeFileSync(join(dir,'rm'), '');
    runner.status = {ready:true};
    return runner.run({kind:'checksum',ext:'',bytes:input});
  };
  await assert.rejects(start({...measurements,temporary:false}),IsolationError);
  assert.equal(runner.status.ready,false);
  assert.equal(existsSync(join(dir,'early')),false);
  assert.equal(existsSync(join(dir,'accepted')),false);
  assert.equal((await start(measurements)).summary,'ok');
  assert.equal(existsSync(join(dir,'early')),false);
  assert.deepEqual(readFileSync(join(dir,'accepted')).subarray(-input.length),input);
});

test('离线任务不启用网络和主机挂载，容器降权、限额并固定镜像摘要', () => {
  const args = containerArgs('paw-task-test','trusted-program');
  assert.match(image,/^python@sha256:[a-f0-9]{64}$/);
  for (const flag of ['--rm','--pull=never','--security-opt=no-new-privileges','--cap-drop=ALL','--network=none',
    '--log-driver=none','--read-only','--user=65532:65532','--pids-limit=48','--memory=384m','--cpus=0.75']) {
    assert.ok(args.includes(flag),flag);
  }
  assert.deepEqual(args.slice(-6),[image,'python','-I','-B','-c','trusted-program']);
  assert.doesNotMatch(args.join(' '),/--privileged|--volume|--mount|--env|--publish|docker\.sock|\.ssh|\.codex/);
});

test('容器未通过探测前拒绝执行，不接受任意脚本或命令', async () => {
  const runner = new DockerRunner();
  assert.ok(supported('summary','xlsx'));
  assert.ok(supported('extract','docx'));
  assert.ok(supported('checksum',''));
  assert.ok(!supported('convert','pdf'));
  assert.ok(!supported('constructor','csv'));
  assert.ok(!supported('shell','py'));
  await assert.rejects(runner.run({kind:'checksum',ext:'txt',bytes:Buffer.from('test')}), /未就绪/);
});
