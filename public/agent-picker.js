import { quickMatches } from './explorer.js';
import { t } from './i18n.js';
import { openDocument } from './studio-model.js';

export function candidate(entry) {
  if (entry.type === 2) return true;
  if (entry.type !== 1) return false;
  // 示例已有正文。云端目录不包含正文，选中后才由工作台打开并检查实际类型。
  if (!(entry.sample || entry.session?.sample)) return true;
  const content = entry.content ?? entry.session?.content;
  if (!content) return true;
  try { return openDocument(content, entry, {}).composite; }
  catch { return false; }
}

// 选择状态只属于本次弹窗。关闭后，迟到的读取结果不能重开窗口或抢焦点。
export function createPicker({ entries, open, close, focus }) {
  const available = entries.filter(candidate);
  let composing = false, closed = false;
  let state = { results: [], index: -1 };
  const listeners = new Set();
  function update(fields) {
    state = { ...state, ...fields };
    for (const listener of listeners) listener();
  }
  function search(query) {
    if (state.busy || composing || closed) return;
    const results = quickMatches(available, query);
    update({ results, index: results.length ? 0 : -1, limit: 60, query, scroll: false, error: '', busy: false });
  }
  function highlight(index, scroll = false) {
    if (!state.busy && state.results[index]) update({ index, scroll, limit: Math.max(state.limit, index + 1) });
  }
  function dismiss() {
    if (closed) return;
    closed = true;
    close();
  }
  async function choose(index) {
    const entry = state.results[index];
    if (state.busy || !entry || closed) return;
    update({ busy: true, index, error: '' });
    try {
      await open(entry);
      dismiss();
    } catch (reason) {
      if (closed) return;
      update({ busy: false, error: reason?.message || t('无法打开所选条目，请重试。') });
      focus();
    }
  }
  function keydown(event) {
    const { results, index, busy } = state;
    if (busy || composing || event.isComposing || !results.length) return;
    if (event.key === 'ArrowDown') highlight(Math.min(index + 1, results.length - 1), true);
    else if (event.key === 'ArrowUp') highlight(Math.max(index - 1, 0), true);
    else if (event.key === 'Enter') {
      if (!event.repeat) choose(index);
    } else return;
    event.preventDefault();
  }
  search('');
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => state,
    composing(value) { composing = value; },
    more() {
      if (!state.busy && state.limit < state.results.length) update({ limit: state.limit + 60, scroll: false });
    },
    empty: () => !available.length,
    search, highlight, choose, keydown,
    cancel() { if (!state.busy) dismiss(); },
    dispose() { closed = true; },
  };
}
