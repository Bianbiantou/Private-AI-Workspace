import {mkdtempSync, readFileSync, rmSync, rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes, randomInt, randomUUID} from 'node:crypto';
import {AppServer} from '../app-server.mjs';

const cwd = mkdtempSync(join(tmpdir(), 'paw-check-'));
let client;
try {
  client = await AppServer.connect({cwd});
  const auth = await client.account();
  console.log('initialize OK, account:', auth ?? '未登录');
  if (!auth) throw new Error('请先在当前用户下运行 codex login。');
  const models = await client.models();
  console.log('model/list:', models.length);
  if (!models.length) throw new Error('未获取到支持推理强度的模型。');
  if (process.argv.includes('--live')) {
    const code = randomBytes(5).toString('hex');
    const model = models[0]?.id;
    let threadId;
    for (const [i, text] of [
      'Do not use tools. Reply with just this code: ' + code,
      'Do not use tools. Repeat only the code from the previous message.'
    ].entries()) {
      const thread = await client.thread({cwd, threadId, model});
      threadId = thread.id;
      let deltas = 0;
      const result = await client.run({threadId, text, model, onDelta: () => deltas++});
      console.log(i ? 'thread/resume' : 'thread/start', model, result.status, 'deltas:', deltas);
      if (result.error) throw new Error(result.error);
      if (result.status !== 'completed' || result.reply.trim() !== code) throw new Error('实际推理或上下文校验失败。');
      if (!i) {
        await client.close();
        client = await AppServer.connect({cwd});
        const metadata = await client.read(threadId);
        const page = await client.turns(metadata.id);
        if (!page.data.some(t => t.id === result.turnId && t.status === 'completed')) {
          throw new Error('无法核对已完成的轮次。');
        }
        console.log('thread/read + thread/turns/list OK');
      }
    }
    console.log('跨进程续聊校验通过。');
  }
  if (process.argv.includes('--files')) {
    await client.close();
    await checkFiles();
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client?.close();
  try { rmdirSync(cwd); } catch { /* Keep any files created by the CLI. */ }
}

// Exercise the same upload, queue, sandbox and delivery paths without polluting the user's history DB.
async function checkFiles() {
  const {Store} = await import('../store.mjs');
  const {LocalService} = await import('../local-service.mjs');
  const root = mkdtempSync(join(tmpdir(), 'paw-csv-'));
  const store = new Store(root);
  const service = new LocalService(store, {});
  try {
    await service.refresh();
    const model = service.modelList[0];
    const a = randomInt(10, 1000), b = randomInt(10, 1000);
    const file = store.upload('values.csv', Buffer.from('value\n' + a + '\n' + b + '\n'));
    const chat = store.newConversation('CSV 校验', 'projectless');
    const request = service.submit({
      id: randomUUID(), conversationId: chat.id, model: model.id, effort: model.defaultEffort,
      attachmentIds: [file.id],
      text: '用 Python 读取附件 CSV 的 value 列，求和并在当前目录写出 total.csv，仅含列名 total 和一行整数结果。最终只回复 [下载](total.csv)。'
    });
    await service.tick();
    const result = store.request(request.id);
    console.log('CSV:', result.status, 'tokens:', store.taskOverview().usage.tokens ?? '未上报');
    if (result.status !== 'completed') throw new Error(result.error || '文件任务未完成。');
    const output = Object.values(result.assets).find(asset => asset.name === 'total.csv');
    if (!output) throw new Error('没有收到可下载的 total.csv。');
    const content = readFileSync(store.file(output.id).path, 'utf8').replace(/^\uFEFF/,'').trim().replaceAll('\r','');
    if (content !== 'total\n' + (a + b)) throw new Error('CSV 内容校验失败。');
    console.log('CSV 上传、推理、文件交付与内容校验通过。');
  } finally {
    await service.close();
    store.close();
    rmSync(root, {recursive: true, force: true, maxRetries: 3});
  }
}
