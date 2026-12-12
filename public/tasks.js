const $ = selector => document.querySelector(selector);
const format = new Intl.NumberFormat('zh-CN');
const date = new Intl.DateTimeFormat('zh-CN', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
const active = new Set(['pending', 'sending', 'sent']);
const filters = {
  all: () => true,
  active: row => active.has(row.status),
  attention: row => ['failed', 'uncertain'].includes(row.status),
  finished: row => row.status === 'completed'
};

function duration(row) {
  if (!row.started || row.status === 'uncertain') return '';
  const end = active.has(row.status) ? Date.now() : Date.parse(row.updated);
  const seconds = Math.max(0, Math.round((end - Date.parse(row.started)) / 1000));
  return seconds < 60 ? seconds + ' 秒' : Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒';
}

export function taskPanel({api, labels, el, jump, refresh}) {
  const dialog = $('#tasks'), list = $('#task-list'), filter = $('#task-filter');
  const feedback = $('#task-feedback');
  let overview, revision = 0;
  const busy = new Set();

  function render() {
    if (!overview) return;
    const {counts,usage,rows} = overview;
    $('#tasks-total').textContent = format.format(counts.total);
    $('#tasks-completed').textContent = format.format(counts.completed);
    $('#tasks-usage').textContent = usage.tokens == null ? '—' : format.format(usage.tokens);
    $('#usage-note').textContent = usage.tokens == null ? '尚未收到 Codex 用量报告。' :
      '按 ' + usage.conversations + ' 个对话的最新累计值汇总，未上报的对话不计入。';
    $('#queue-note').textContent = counts.running + ' 执行中 · ' + counts.queued + ' 排队' +
      (counts.uncertain ? ' · ' + counts.uncertain + ' 待核对' : '');
    const focused = document.activeElement?.dataset.taskAction;
    list.replaceChildren();
    let position = 0;
    for (const row of rows.filter(filters[filter.value])) {
      const entry = el('div', undefined, 'task-entry');
      const open = el('button', undefined, 'task-open');
      open.dataset.taskAction = 'open-' + row.id;
      open.title = '定位到对话中的这条消息';
      const meta = [date.format(new Date(row.created)), row.model, duration(row)].filter(Boolean);
      open.append(el('span', row.title, 'task-title'), el('small', meta.join(' · ')));
      open.onclick = async () => {
        try { await jump(row); dialog.close(); }
        catch (e) { feedback.textContent = e.message; }
      };
      const text = row.status === 'pending' ? '排队 ' + (++position) : labels[row.status] ?? row.status;
      const badge = el('span', text, 'task-state');
      badge.dataset.status = row.status;
      entry.append(open, badge);
      if (['pending','sent','uncertain'].includes(row.status)) {
        const reconcile = row.status === 'uncertain';
        const button = el('button', reconcile ? '核对' : row.status === 'sent' ? '中断' : '取消', 'task-action');
        button.dataset.taskAction = 'action-' + row.id;
        button.disabled = busy.has(row.id);
        button.onclick = async () => {
          busy.add(row.id);
          button.disabled = true;
          try {
            const result = await api(reconcile ? '/api/reconcile' : '/api/cancel', {id:row.id});
            feedback.textContent = reconcile && result.status === 'uncertain' ?
              '尚未查到确定结果，系统不会重发。' : '';
            await refresh();
          } catch (e) { feedback.textContent = e.message; }
          finally { busy.delete(row.id); render(); }
        };
        entry.append(button);
      }
      list.append(entry);
    }
    if (!list.childElementCount) list.append(el('p', '当前没有符合条件的任务。', 'tasks-empty'));
    if (counts.total > rows.length) list.append(el('small', '仅显示未结束的任务和最近 30 条已结束的任务。', 'tasks-limit'));
    if (focused) [...list.querySelectorAll('button')].find(b => b.dataset.taskAction === focused)?.focus({preventScroll:true});
  }

  async function update() {
    if (!dialog.open) return;
    const id = ++revision;
    try {
      const data = await api('/api/tasks');
      if (id !== revision || !dialog.open) return;
      overview = data;
      render();
    } catch (e) { feedback.textContent = e.message; }
  }

  $('#open-tasks').onclick = () => {
    feedback.textContent = '';
    dialog.showModal();
    void update();
  };
  filter.onchange = render;
  return update;
}
