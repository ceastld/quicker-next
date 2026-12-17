import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { cloudKey, closeDestination, createSyncLoop, markVersions, mergeCatalog } from '../public/sync.js';

const action = { key: '1:a', revision: 2, etag: 'old', title: '示例' };
const page = { key: '11:b', revision: 1, etag: 'page' };
const updated = { ...action, etag: 'new', title: '新版' };
const program = { key: '2:c', revision: 1, etag: 'added' };
const catalog = { version: 'v1', scenesVersion: 's1', items: [action, page] };

test('关闭最后一个文档回到空白编辑器，查看云端详情时也按同一版本关闭', () => {
  const tab = { key: cloudKey(action), cloud: true };
  const documents = new Map([[tab.key, tab]]);
  const detail = { documents, selected: action, active: null };
  assert.deepEqual(closeDestination({ ...detail, active: tab }, tab), { view: 'empty' });
  assert.deepEqual(closeDestination(detail, tab), { view: 'empty' });
  assert.deepEqual(closeDestination({ ...detail, sceneTab: true }, tab), { view: 'scenes' });
  assert.equal(closeDestination({ ...detail, selected: updated }, tab), null);
  assert.equal(closeDestination({ ...detail, selected: program }, tab), null);
  assert.equal(closeDestination({ documents, selected: null, sceneTab: true }, tab), null);
});

test('关闭后台标签不切页，关闭当前标签优先右邻、左邻，再回到场景或空白编辑器', () => {
  const left = { key: cloudKey(action) }, middle = { key: 'local' }, right = { key: cloudKey(page) };
  const documents = new Map([left, middle, right].map((tab) => [tab.key, tab]));
  const state = { documents, active: middle, sceneTab: true };
  assert.equal(closeDestination(state, left), null);
  assert.deepEqual(closeDestination(state, middle), { view: 'document', session: right });
  documents.delete(right.key);
  assert.deepEqual(closeDestination(state, middle), { view: 'document', session: left });
  documents.delete(left.key);
  assert.deepEqual(closeDestination(state, middle), { view: 'scenes' });
  assert.deepEqual(closeDestination({ ...state, sceneTab: false }, middle), { view: 'empty' });
});

test('目录未变或仅场景变化时保留摘要列表，更新核验时间和场景版本', () => {
  for (const body of [{ unchanged: true }, { changes: [], removed: [] }, { items: [{ ...action }, { ...page }] }]) {
    const result = mergeCatalog(catalog, { ...body, version: 'v2', scenesVersion: 's2', syncedAt: 'now' });
    assert.equal(result.items, catalog.items);
    assert.equal(result.changed.size, 0);
    assert.equal(result.scenesVersion, 's2');
    assert.equal(result.syncedAt, 'now');
  }
  assert.throws(() => mergeCatalog(catalog, { version: 'v2' }), /不完整/);
});

test('增量与全量合并结果一致，同版本号的代际切换依靠 etag 识别', () => {
  const snapshot = { items: [updated, program] };
  const delta = { changes: [updated, program], removed: [page.key] };
  for (const body of [snapshot, delta]) {
    const next = mergeCatalog(catalog, body);
    assert.deepEqual(next.items, snapshot.items);
    assert.deepEqual(next.changed, new Set([action.key, page.key, program.key]));
    assert.notEqual(cloudKey(action), cloudKey(updated));
  }
  const next = mergeCatalog(catalog, { items: [updated, { ...page }] });
  assert.equal(next.items[1], page);
  assert.deepEqual(catalog.items, [action, page]);
});

test('仅元数据变化时更新目录摘要，不删除正文缓存或标记旧版本', () => {
  const metadata = { ...action, title: '新的标题', tags: ['示例'] };
  const next = mergeCatalog(catalog, { changes: [metadata], removed: [] });
  assert.equal(next.items[0], metadata);
  assert.equal(next.items[1], page);
  assert.equal(next.changed.size, 0);
});

test('新版本和删除只标记云端标签，保留正在编辑的本机草稿、撤销及旧内容', () => {
  const active = { cloud: true, key: cloudKey(action), item: action, dirty: true, content: '修改', storageKey: 'draft' };
  const saved = { cloud: true, key: cloudKey(page), item: page, stored: true, position: { undo: ['p'], saved: 'p2' } };
  const local = { key: 'local', item: page, content: '导入' };
  const original = structuredClone([active, saved, local]);
  const changed = new Set([action.key, page.key]);
  assert.equal(markVersions([active, saved, local], active, changed, new Map([[action.key, updated]])), true);
  assert.deepEqual(active, { ...original[0], latest: updated, removed: false, preview: false });
  assert.deepEqual(saved, { ...original[1], latest: null, removed: true });
  assert.deepEqual(local, original[2]);
  assert.equal(markVersions([active], active, new Set([page.key]), new Map()), false);
});

function clock(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  return async (ms) => {
    t.mock.timers.tick(ms);
    await setImmediate();
  };
}

test('后台检查按分钟执行，隐藏暂停，恢复与弹窗关闭后补查，手动强制核验', async (t) => {
  const tick = clock(t);
  let visible = true, blocked = false;
  const calls = [];
  const loop = createSyncLoop({
    visible: () => visible, blocked: () => blocked,
    check(auto) { calls.push(auto); return true; },
  });
  loop.start();
  await tick(0);
  await tick(59_999);
  assert.deepEqual(calls, [true]);
  await tick(1);
  visible = false;
  loop.wake();
  await tick(180_000);
  assert.deepEqual(calls, [true, true]);
  visible = true;
  blocked = true;
  loop.wake();
  loop.wake();
  await tick(0);
  assert.equal(calls.length, 2);
  blocked = false;
  await tick(5_000);
  await loop.refresh();
  assert.deepEqual(calls, [true, true, true, false]);
  loop.stop();
});

test('在途请求不叠加，旧账号返回不重启定时器，失败后退避且成功后复原', async (t) => {
  const tick = clock(t);
  const old = Promise.withResolvers();
  const checks = [() => old.promise, () => false, () => true, () => true];
  let calls = 0;
  const loop = createSyncLoop({ visible: () => true, blocked: () => false, check: () => checks[calls++]() });
  loop.start();
  await tick(0);
  loop.wake();
  loop.refresh();
  await tick(180_000);
  assert.equal(calls, 1);
  loop.stop();
  loop.start();
  await tick(0);
  old.resolve(true);
  await tick(0);
  await tick(119_999);
  assert.equal(calls, 2);
  await tick(1);
  assert.equal(calls, 3);
  await tick(60_000);
  assert.equal(calls, 4);
  loop.stop();
  await tick(180_000);
  assert.equal(calls, 4);
});

test('断网时的请求尚未结束，重连后只追加一次核验', async (t) => {
  const tick = clock(t);
  const interrupted = Promise.withResolvers();
  let calls = 0;
  const loop = createSyncLoop({
    visible: () => true, blocked: () => false,
    check: () => ++calls === 1 ? interrupted.promise : true,
  });
  loop.start();
  await tick(0);
  loop.online();
  loop.online();
  assert.equal(calls, 1);
  interrupted.resolve(false);
  await tick(0);
  await tick(0);
  assert.equal(calls, 2);
  loop.stop();
});
