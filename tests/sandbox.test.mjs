import assert from 'node:assert/strict';
import test from 'node:test';
import {containerArgs, image, DockerRunner, supported} from '../sandbox.mjs';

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
