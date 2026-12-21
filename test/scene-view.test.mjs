import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionView, sceneIndex, sceneRows } from '../public/scenes.js';

// 使用当地时间的周三，避免测试机的时区影响今天、本周和本月的边界。
const now = new Date(2026, 0, 21, 12);
const date = (day) => new Date(2026, 0, day, 10).toISOString();
const action = (id, number, updated, tags = []) => ({
  id, key: '1:' + id, type: 1, title: '动作 ' + number, revision: 4, updated, tags,
});
const items = [
  { ...action('a', 10, date(19), ['常用', 'PDF']), description: '导出格式' },
  action('b', 2, date(21), ['常用']), action('c', 3, date(0)), action('d', 1, date(6)),
  action('e', 4, ''), action('f', 5, ''), { type: 2, id: 'sub', key: '2:sub' },
];
const entry = (actionId, groupId, isPinned = false) => ({ actionId, groupId, isPinned });
const scenes = [
  { exe: 'desktop', name: '桌面', managed: false, groups: [{ id: 'tools', name: '工具' }],
    entries: [entry('A', 'tools', true)] },
  { exe: '_global', name: '全局', managed: true,
    groups: [{ id: 'tools', name: 'B' }, { id: 'other', name: 'A' }, { id: 'empty', name: '空组' }],
    entries: [entry('d', 'other'), entry('a', 'tools'), entry('b', 'tools'), entry('c', 'tools', true),
      entry('A', 'other', true), entry('e', 'deleted'), entry('missing', null)] },
];
const ids = (rows) => rows.map((row) => row.item.id);
const titles = (sections) => sections.map((part) => part.title);
const tree = (view, options) => sceneRows(view, {
  limit: 100, closed: new Set(), children: () => [], ...options,
});

test('场景索引只收动作，场景内忽略大小写去重，跨场景保留每个位置与独立置顶状态', () => {
  const index = sceneIndex(items, scenes);
  const [global, desktop] = index.folders;
  assert.deepEqual([index.total, index.unplaced, index.missing], [6, 1, 1]);
  assert.deepEqual(index.folders.map((f) => [f.name, f.count, f.ungrouped]), [['全局', 5, 1], ['桌面', 1, 0]]);
  assert.deepEqual(global.groups.map((g) => g.count), [3, 1, 0]);
  assert.notEqual(global.groups[0].key, desktop.groups[0].key);
  assert.deepEqual(index.byAction.get('1:a').map((r) => [r.path, r.isPinned]),
    [['全局 / B', false], ['桌面 / 工具', true]]);
  const grouped = actionView(index);
  assert.deepEqual(tree(grouped).rows.filter((row) => row.item?.id === 'a').map((row) => row.sceneExe), ['_global', 'desktop']);
  assert.deepEqual([grouped.unique, grouped.count, grouped.total], [6, 7, 6]);
  assert.deepEqual(titles(grouped.sections), ['全局', '桌面', '未分类']);
  const sceneOnly = actionView(index, { grouping: 'scene' });
  assert.equal(sceneOnly.sections[0].children.length, 0);
  assert.deepEqual(ids(sceneOnly.sections[0].rows), ['c', 'd', 'a', 'b', 'e']);
  assert.equal(sceneOnly.count, 7);
});

test('扁平与标签视图按动作去重，合并置顶状态时不污染原位置', () => {
  const index = sceneIndex(items, scenes);
  const flat = actionView(index, { grouping: 'none' });
  assert.equal(tree(flat).rows.find((row) => row.item?.id === 'a').sceneExe, undefined);
  assert.deepEqual([flat.unique, flat.count], [6, 6]);
  assert.deepEqual(ids(flat.sections[0].rows), ['a', 'c', 'd', 'b', 'e', 'f']);
  assert.equal(flat.sections[0].rows[0].isPinned, true);
  assert.equal(flat.sections[0].rows[0].path, '桌面 / 工具');
  assert.equal(index.byAction.get('1:a')[0].isPinned, false);
  const tags = actionView(index, { grouping: 'tag' });
  assert.deepEqual(Object.fromEntries(tags.sections.map((part) => [part.title, part.count])),
    { 常用: 2, 未分类: 4 });
  assert.deepEqual(ids(actionView(sceneIndex(items), { grouping: 'none', order: 'name' }).sections[0].rows),
    ['d', 'b', 'c', 'e', 'f', 'a']);
});

test('面板顺序保留分组顺序并优先置顶，名称按数字排序，最近编辑按时间倒序', () => {
  const index = sceneIndex(items, scenes);
  const children = (order) => actionView(index, { order, scene: index.folders[0].key }).sections[0].children;
  const panel = children('panel');
  assert.deepEqual(titles(panel), ['B', 'A', '未分组']);
  assert.deepEqual(ids(panel[0].rows), ['c', 'a', 'b']);
  const name = children('name');
  assert.deepEqual(titles(name), ['A', 'B', '未分组']);
  assert.deepEqual(ids(name[1].rows), ['b', 'c', 'a']);
  const updated = children('updated');
  assert.deepEqual(titles(updated), ['B', 'A', '未分组']);
  assert.deepEqual(ids(updated[0].rows), ['b', 'a', 'c']);
});

test('混合时区下按实际时刻排序，无效日期排在最后', () => {
  const index = sceneIndex([action('a', 1, '2026-01-21T02:00:00+08:00'),
    action('b', 2, '2026-01-20T19:00:00Z'), action('c', 3, 'invalid')]);
  assert.deepEqual(ids(actionView(index, { order: 'updated' }).sections[0].rows), ['b', 'a', 'c']);
});

test('编辑时间按本地自然日和周一分桶，重叠动作只计一次', () => {
  const view = actionView(sceneIndex(items, scenes), { grouping: 'edited', order: 'name' }, now);
  assert.deepEqual(view.sections.map((part) => [part.title, ids(part.rows)]), [
    ['今天', ['b']], ['本周', ['a']], ['本月', ['d']], ['更早', ['c']], ['未知', ['e', 'f']],
  ]);
});

test('场景、分组、置顶和多词搜索按同一位置同时匹配，再做扁平去重', () => {
  const index = sceneIndex(items, scenes);
  const [global, desktop] = index.folders;
  const query = { grouping: 'none', scene: desktop.key, group: desktop.groups[0].key,
    pinned: true, query: '  dESKTop   工具 pdf  导出 10  ' };
  const result = actionView(index, query);
  assert.equal(result.unique, 1);
  assert.equal(result.sections[0].rows[0].path, '桌面 / 工具');
  assert.equal(actionView(index, { ...query, group: global.groups[0].key }).unique, 0);
  assert.equal(actionView(index, { query: '全局 10', pinned: true }).unique, 0);
  assert.equal(actionView(index, { query: '桌面 全局' }).unique, 0);
  assert.equal(actionView(index, { pinned: true }).count, 2);
});

test('未分组属于场景，未分类属于无场景动作，隐藏未分类时仍可明确单选', () => {
  const index = sceneIndex(items, scenes);
  const view = (filters) => actionView(index, { grouping: 'none', includeUnplaced: false, ...filters });
  assert.equal(view({}).unique, 5);
  assert.deepEqual(ids(view({ group: '~ungrouped' }).sections[0].rows), ['e']);
  assert.deepEqual(ids(view({ scene: '~unplaced' }).sections[0].rows), ['f']);
  assert.equal(view({ scene: '~unplaced', group: '~ungrouped' }).count, 0);
});

test('折叠层级不占分页名额，展开并定位页外动作后保留子程序和父级关系', () => {
  const view = actionView(sceneIndex(items, scenes));
  const [global, desktop] = view.sections;
  const group = global.children[0];
  const closed = new Set([global.id, group.id, desktop.id]);
  const hidden = tree(view, { closed, limit: 1 });
  assert.deepEqual(hidden.rows.map((row) => row.label), ['全局', '桌面', '未分类', '动作 5']);
  assert.equal(hidden.remaining, 0);
  const result = tree(view, { closed, limit: 1, reveal: true, selectedKey: '1:b',
    children: (row) => row.item.id === 'b' ? [{ label: '子程序', parent: row }] : [] });
  assert.deepEqual([...closed], [desktop.id]);
  assert.deepEqual(ids(result.rows.filter((row) => row.item)), ['c', 'b']);
  assert.equal(result.remaining, 4);
  assert.equal(result.selected.depth, 2);
  assert.equal(result.selected.parent.id, group.id);
  assert.equal(result.selected.parent.parent.id, global.id);
  assert.equal(result.rows.find((row) => row.label === '子程序').parent, result.selected);
});

test('同一动作在多个场景有独立行标识，可恢复到具体位置，分页扩容不重复', () => {
  const view = actionView(sceneIndex(items, scenes));
  const full = tree(view);
  assert.equal(full.selected, undefined);
  const [first, second] = full.rows.filter((row) => row.item?.key === '1:a');
  assert.notEqual(first.id, second.id);
  const picked = tree(view, { selectedKey: '1:a', selectedRow: second.id });
  assert.equal(picked.selected.path, '桌面 / 工具');
  const page = tree(view, { limit: 2 });
  assert.equal(page.remaining, 5);
  assert.equal(full.remaining, 0);
  assert.equal(new Set(full.rows.map((row) => row.id)).size, full.rows.length);
  assert.deepEqual(ids(page.rows.filter((r) => r.item)), ids(full.rows.filter((r) => r.item)).slice(0, 2));
});
