import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setImmediate as flushed} from 'node:timers/promises';
import {JSDOM} from 'jsdom';
import {taskPanel} from '../public/tasks.js';

function setup(t) {
  const {window} = new JSDOM(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'));
  globalThis.document = window.document;
  t.after(() => { window.close(); delete globalThis.document; });
  const $ = selector => document.querySelector(selector);
  const dialog = $('#tasks');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  const el = (tag, text = '', cls = '') => Object.assign(document.createElement(tag), {textContent:text, className:cls});
  const rows = ['sent','pending','uncertain','completed'].map(status => ({
    status, id:status, model:'test-model', title:'<b>标题</b>', created:new Date().toISOString()
  }));
  const data = {rows, counts:{total:4,completed:1,running:1,queued:1,uncertain:1}, usage:{tokens:null,conversations:0}};
  const calls = [];
  const update = taskPanel({
    labels:{sent:'处理中',completed:'已完成',uncertain:'结果待核对'}, el,
    api: async (route, body) => {
      if (route === '/api/tasks') return data;
      calls.push([route, body.id]);
      return {status:'uncertain'};
    },
    jump: row => calls.push(['jump', row.id]),
    refresh: () => update()
  });
  const filter = value => {
    $('#task-filter').value = value;
    $('#task-filter').dispatchEvent(new window.Event('change'));
  };
  return {$, dialog, data, filter, calls, update};
}

test('任务面板安全显示标题、筛选状态、更新用量并定位到原消息', async t => {
  const {$, dialog, data, filter, calls, update} = setup(t);
  $('#open-tasks').click();
  await flushed();
  assert.equal($('#tasks-usage').textContent, '—');
  assert.equal($('.task-title').textContent, '<b>标题</b>');
  assert.equal($('.task-title b'), null);
  assert.match($('#task-list').textContent, /排队 1/);
  data.usage = {tokens:12345, conversations:2};
  await update();
  assert.equal($('#tasks-usage').textContent, '12,345');
  filter('finished');
  assert.equal($('#task-list').childElementCount, 1);
  assert.equal($('.task-action'), null);
  $('.task-open').click();
  await flushed();
  assert.deepEqual(calls, [['jump','completed']]);
  assert.equal(dialog.open, false);
});

test('队列取消和中断使用各自的请求编号，核对不会重新派发', async t => {
  const {$, filter, calls} = setup(t);
  $('#open-tasks').click();
  await flushed();
  filter('active');
  assert.equal($('#task-list').childElementCount, 2);
  for (const id of ['sent','pending','uncertain']) {
    if (id === 'uncertain') filter('attention');
    const btn = $('[data-task-action="action-' + id + '"]');
    btn.click();
    btn.click();
    await flushed();
  }
  assert.deepEqual(calls, [
    ['/api/cancel','sent'], ['/api/cancel','pending'], ['/api/reconcile','uncertain']
  ]);
  assert.match($('#task-feedback').textContent, /不会重发/);
});
