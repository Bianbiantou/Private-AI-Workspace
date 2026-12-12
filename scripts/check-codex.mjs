import {mkdtempSync, rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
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
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client?.close();
  try { rmdirSync(cwd); } catch { /* Keep any files created by the CLI. */ }
}
