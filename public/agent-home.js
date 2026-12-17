export const agentHomeView = (view) => !view || view === 'agent' || view === 'alinko';

export const starters = {
  text: '帮我润色下面这段文字，保留原意，让表达更简洁自然。',
  code: '请解释下面这段代码的用途、执行过程和可能的问题。',
  action: '写动作专家',
};

// 会话只驻留本标签页，切换账号或模型服务时一起释放，不向服务器同步。
export function conversations() {
  const rows = [];
  let active = null;
  function touch(title) {
    if (!title) return;
    if (active) rows.splice(rows.indexOf(active), 1);
    else active = {};
    active.title = title.replace(/\s+/g, ' ').trim().slice(0, 100);
    rows.unshift(active);
  }
  return {
    rows, touch,
    current: () => active,
    switchTo(next, snapshot) {
      if (active === next || (next && !rows.includes(next))) return;
      if (active) active.snapshot = snapshot;
      active = next;
      const saved = active?.snapshot;
      if (active) delete active.snapshot;
      return saved;
    },
    remove(row) {
      const index = rows.indexOf(row);
      if (index < 0) return;
      delete row.snapshot;
      rows.splice(index, 1);
      if (active === row) active = null;
    },
    clear() {
      for (const row of rows) delete row.snapshot;
      active = null;
      rows.length = 0;
    },
  };
}
