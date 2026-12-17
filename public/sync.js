import { t } from './i18n.js';

// 代际切换后同一条目的版本号可能重复，不能用数字版本识别旧草稿。
export function cloudKey(item) {
  return item.key + '@' + (item.etag || item.revision);
}

// 「云端详情」会暂停编辑器。此时只把正在查看的同一版云端标签视作当前页。
export function closeDestination({ documents, active, selected, sceneTab }, session) {
  const current = active ?? (selected && documents.get(cloudKey(selected)));
  if (current !== session) return null;
  const tabs = [...documents.values()];
  const index = tabs.indexOf(session);
  const adjacent = tabs[index + 1] ?? tabs[index - 1];
  if (adjacent) return { view: 'document', session: adjacent };
  return { view: sceneTab ? 'scenes' : 'empty' };
}

// 保留未变摘要的对象身份。编辑器、正在准备的发布和侧栏都依赖这个身份。
export function mergeCatalog(current, result) {
  const changed = new Set();
  const next = {
    version: result.version || '', scenesVersion: result.scenesVersion || '',
    syncedAt: result.syncedAt, items: current.items, changed,
  };
  if (result.unchanged) return next;
  const full = Array.isArray(result.items);
  if (!full && (!Array.isArray(result.changes) || !Array.isArray(result.removed))) {
    throw new Error(t('目录更新不完整，请重新刷新。'));
  }
  const previous = new Map(current.items.map((item) => [item.key, item]));
  let metadataChanged = false;
  const items = full ? new Map() : new Map(previous);
  for (const key of full ? [] : result.removed) {
    if (items.delete(key)) changed.add(key);
  }
  for (const item of full ? result.items : result.changes) {
    const original = previous.get(item.key);
    if (original && cloudKey(original) === cloudKey(item)) {
      // etag 标识正文，标题、标签等摘要可能独立更新。
      const same = Object.keys(item).length === Object.keys(original).length
        && Object.entries(item).every(([key, value]) => value === original[key]
          || (key === 'tags' && JSON.stringify(value) === JSON.stringify(original[key])));
      items.set(item.key, same ? original : item);
      metadataChanged ||= !same;
    } else {
      items.set(item.key, item);
      changed.add(item.key);
    }
  }
  if (full) {
    for (const key of previous.keys()) if (!items.has(key)) changed.add(key);
  }
  if (changed.size || metadataChanged) next.items = [...items.values()];
  return next;
}

// 文档内容和撤销记录属于打开时的版本，后台只改变云端状态提示。
export function markVersions(documents, active, changed, byKey) {
  let updated = false;
  for (const doc of documents) {
    if (!doc.cloud || !changed.has(doc.item.key)) continue;
    const latest = byKey.get(doc.item.key);
    doc.latest = latest && cloudKey(latest) !== doc.key ? latest : null;
    doc.removed = !latest;
    if (doc === active) doc.preview = false;
    updated = true;
  }
  return updated;
}

// 串行完成后再排下一次，隐藏时取消定时器。换账号后旧请求不得重启轮询。
export function createSyncLoop({ check, visible, blocked, now = Date.now }) {
  let timer, pending, lastCheck, failures;
  let epoch = 0;
  let enabled = false;
  let reconnect = false;
  function schedule(delay) {
    clearTimeout(timer);
    if (enabled && visible() && !pending) timer = setTimeout(() => run(true), delay);
  }
  function stop() {
    enabled = false;
    reconnect = false;
    epoch++;
    clearTimeout(timer);
    pending = null;
    failures = 0;
    lastCheck = null;
  }
  function run(auto) {
    if (!enabled || pending) return pending;
    if (auto && (!visible() || blocked())) return schedule(5_000);
    clearTimeout(timer);
    const cycle = epoch;
    pending = Promise.resolve().then(() => cycle === epoch && check(auto)).catch(() => false).then((ok) => {
      if (cycle !== epoch) return;
      if (ok !== null) {
        lastCheck = now();
        failures = ok ? 0 : Math.min(4, failures + 1);
      }
      pending = null;
      schedule(reconnect ? 0 : ok === null ? 5_000 : Math.min(600_000, 60_000 * 2 ** failures));
      reconnect = false;
    });
    return pending;
  }
  return {
    start() { stop(); enabled = true; schedule(0); },
    stop,
    refresh() { enabled = true; return run(false); },
    wake() { schedule(lastCheck === null ? 0 : Math.max(0, lastCheck + 5_000 - now())); },
    online() {
      if (pending) reconnect = true;
      else schedule(0);
    },
  };
}
