import {strict as assert} from 'node:assert';
import test from 'node:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Jobs} from '../jobs.mjs';
import {maxInput, IsolationError} from '../sandbox.mjs';

const result = {name:'summary.csv', bytes:Buffer.from('private result'), summary:'完成', text:'private preview'};
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'paw-jobs-'));
  const alice = {id:randomUUID(),daily_limit:10,queue_limit:2};
  const bob = {...alice,id:randomUUID()};
  const accounts = {users:() => [alice,bob], sessions:() => [], invitations:() => []};
  let time = Date.parse('2026-12-13T23:59:00+08:00');
  const calls = [];
  const runner = {status:{ready:true}, run(input) {
    const job = Promise.withResolvers();
    input.signal.addEventListener('abort', () => job.reject(input.signal.reason), {once:true});
    calls.push({...input,...job});
    return job.promise;
  }};
  const open = () => new Jobs(root,{accounts,runner,now:() => time});
  const jobs = open();
  t.after(async () => {
    if (jobs.db.isOpen) await jobs.close();
    rmSync(root,{recursive:true,force:true});
  });
  const submit = (user=alice, other={}) => jobs.submit(user,{clientId:randomUUID(),kind:'summary',
    name:'private.csv',bytes:Buffer.from('values\n6\n17\n'), ...other});
  return {alice,bob,jobs,calls,runner,submit,root,open,advance:() => {time+=61000;}};
}

test('任务、附件和下载按用户隔离，管理员概览不含文件名和预览', async t => {
  const {alice,bob,jobs,calls,submit} = fixture(t);
  const request = {clientId:randomUUID()};
  const task = submit(alice, request);
  assert.equal(submit(alice, request).id,task.id);
  assert.throws(() => submit(alice,{...request,name:'other.csv'}), {status:409});
  assert.equal(calls.length,1);
  assert.equal(jobs.list(bob).rows.length,0);
  assert.throws(() => jobs.detail(bob.id,task.id), {status:404});
  assert.throws(() => jobs.cancel(bob.id,task.id), {status:404});
  assert.throws(() => jobs.list(bob,task.id), {status:404});
  calls[0].resolve(result);
  await jobs.idle();
  const detail = jobs.detail(alice.id,task.id);
  assert.equal(detail.status, 'completed');
  assert.equal(detail.files.length,2);
  for (const file of detail.files) {
    assert.throws(() => jobs.file(bob.id,file.id), {status:404});
    assert.ok(jobs.file(alice.id,file.id).content.length);
  }
  assert.throws(() => jobs.remove(bob.id,task.id), {status:404});
  assert.doesNotMatch(JSON.stringify(jobs.admin()), /private|content|\.csv|preview/);
  jobs.remove(alice.id,task.id);
  assert.equal(jobs.list(alice).rows.length,0);
  assert.throws(() => jobs.file(alice.id,detail.files[1].id), {status:404});
  assert.equal(jobs.quota(alice).storage,0);
  assert.equal(jobs.quota(alice).today,1);
});

test('所有用户串行共享单一队列，停用成员时立即取消排队并中断执行', async t => {
  const {alice,bob,jobs,calls,submit} = fixture(t);
  const first = submit(), second = submit(bob), third = submit();
  assert.equal(calls.length,1);
  assert.throws(() => submit(), {status:429});
  assert.equal(jobs.detail(alice.id,first.id).status,'running');
  assert.equal(jobs.detail(bob.id,second.id).status,'queued');
  alice.disabled = true;
  jobs.disable(alice.id);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[0].signal.aborted,true);
  assert.equal(jobs.detail(alice.id,first.id).status,'interrupted');
  assert.equal(jobs.detail(alice.id,third.id).status,'cancelled');
  assert.equal(calls.length,2);
  calls[1].resolve(result);
  await jobs.idle();
  assert.equal(jobs.detail(bob.id,second.id).status,'completed');
});

test('删除、取消或重复提交无法绕过每日额度，UTC+8 午夜重置', async t => {
  const {alice,jobs,calls,submit,advance} = fixture(t);
  alice.daily_limit=2;
  const first=submit(), second=submit();
  jobs.cancel(alice.id,second.id);
  calls[0].resolve(result);
  await jobs.idle();
  jobs.remove(alice.id,first.id);
  assert.throws(() => submit(), {status:429});
  advance();
  assert.equal(jobs.quota(alice).today,0);
  assert.equal(jobs.quota(alice).total,2);
  submit();
  calls[1].reject(new Error('private system paths'));
  await jobs.idle();
  assert.doesNotMatch(JSON.stringify(jobs.list(alice)),/private system paths/);
});

test('没有隔离环境或文件输入无效时拒绝入队，不扣额度', t => {
  const {alice,jobs,submit,runner} = fixture(t);
  for (const other of [{kind:'other'}, {name:'a.exe'}, {bytes:Buffer.alloc(0)}, {name:'../file.csv'}, {name:'X\\file.csv'},
    {bytes:Buffer.alloc(maxInput+1)}, {clientId:'arbitrary'}]) assert.throws(() => submit(alice,other));
  runner.status.ready = false;
  assert.throws(() => submit(), {status:503});
  assert.equal(jobs.quota(alice).today,0);
});

test('空队列检查刚结束时入队也会立即处理，无需等待下一次定时检查', async t => {
  const {alice,jobs,calls,submit} = fixture(t);
  jobs.wake();
  const task = submit();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length,1);
  calls[0].resolve(result);
  await jobs.idle();
  assert.equal(jobs.detail(alice.id,task.id).status,'completed');
});

test('未发送输入时隔离检查失败则保留队列，恢复后仅继续原任务且不重复扣费', async t => {
  const {alice,bob,jobs,runner,calls,submit} = fixture(t);
  const first = submit(), second = submit(bob);
  calls[0].reject(new IsolationError('暂停'));
  await jobs.idle();
  assert.equal(runner.status.ready,false);
  assert.equal(jobs.detail(alice.id,first.id).status,'queued');
  assert.equal(jobs.detail(alice.id,first.id).started,null);
  assert.equal(jobs.detail(bob.id,second.id).status,'queued');
  assert.throws(() => submit(), {status:503});
  jobs.wake();
  assert.equal(calls.length,1);
  runner.status = {ready:true};
  jobs.wake();
  assert.equal(jobs.detail(alice.id,first.id).status,'running');
  assert.equal(jobs.detail(alice.id,first.id).summary,null);
  calls[1].resolve(result);
  await new Promise(resolve => setImmediate(resolve));
  calls[2].resolve(result);
  await jobs.idle();
  assert.equal(jobs.detail(alice.id,first.id).status,'completed');
  assert.equal(jobs.detail(bob.id,second.id).status,'completed');
  assert.equal(jobs.quota(alice).today,1);
  assert.equal(jobs.quota(bob).today,1);
});

test('重启后只恢复尚未派发的任务，锁阻止并行实例更改运行状态', async t => {
  const {alice,bob,jobs,calls,submit,open,root} = fixture(t);
  const running = submit(), queued = submit(bob);
  assert.throws(open, /独占/);
  assert.equal(jobs.detail(alice.id, running.id).status,'running');
  await jobs.close();
  // Reconstruct a process exit just before its running row could be finalized.
  const db = new DatabaseSync(join(root,'tasks.sqlite'));
  db.prepare("UPDATE tasks SET status='running',ended=NULL WHERE id=?").run(running.id);
  db.close();
  const restarted = open();
  try {
    restarted.wake();
    assert.equal(restarted.detail(alice.id,running.id).status,'interrupted');
    assert.equal(restarted.detail(bob.id,queued.id).status,'running');
    assert.equal(calls.length,2);
    calls[1].resolve(result);
    await restarted.idle();
  } finally { await restarted.close(); }
});

test('文件名与状态筛选跨页运行，匹配字面量，保留用户隔离和删除规则', async t => {
  const {jobs,alice,bob,calls,submit} = fixture(t);
  alice.daily_limit=100;
  for(let i=0;i<23;i++) {
    submit(alice,{name:'一月_Report%'+i+'.CSV'});
    calls.at(-1).resolve(result);
    await jobs.idle();
  }
  const pending = submit(alice,{name:'一月_处理中.csv'});
  const all = jobs.list(alice,'',{query:' 一月_RePoRt% ',filter:'completed'});
  assert.equal(all.rows.length,20);
  assert.equal(all.more,true);
  assert.equal(all.rows[0].name,'一月_Report%22.CSV');
  const cursor=all.rows.at(-1).id;
  const next=jobs.list(alice,cursor,{query:'report%',filter:'completed'});
  assert.equal(next.more,false);
  assert.deepEqual(next.rows.map(row=>row.name),['一月_Report%2.CSV','一月_Report%1.CSV','一月_Report%0.CSV']);
  assert.deepEqual(jobs.list(alice,'',{filter:'active'}).rows.map(row=>row.id),[pending.id]);
  assert.equal(jobs.list(alice,'',{query:'%'}).rows.some(row=>row.id===pending.id),false);
  assert.equal(jobs.list(alice,'',{query:'一月_%'}).rows.length,0);
  assert.equal(jobs.list(bob,'',{query:'一月'}).rows.length,0);
  assert.throws(()=>jobs.list(bob,cursor,{filter:'completed'}),{status:404});
  for(const opts of [{query:'x'.repeat(201)},{filter:'unknown'},{filter:'constructor'},{query:[]}]) {
    assert.throws(()=>jobs.list(alice,'',opts),{status:400});
  }
  jobs.remove(alice.id,next.rows[0].id);
  assert.equal(jobs.list(alice,cursor,{query:'report%'}).rows.length,2);
  jobs.cancel(alice.id,pending.id);
  await jobs.idle();
  assert.deepEqual(jobs.list(alice,'',{filter:'stopped'}).rows.map(row=>row.id),[pending.id]);
});
