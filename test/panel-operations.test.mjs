import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { editPanelData, supportsPanelData, transferPanelData } from '../panel-operations.mjs';
import { Problem } from '../quicker.mjs';

const a = randomUUID();
const b = randomUUID();
const c = randomUUID();
const first = randomUUID();
const second = randomUUID();
const source = randomUUID();
const alias = 'CSkYkHa6XKc';
const scene = {
  schemaVersion: 2, sceneExe: 'editor.exe', groups: ['工具', '文档'],
  groupDefinitions: [
    { id: first, name: '工具', markerColor: '#ccf400', validForMachines: 'A;B', extension: { value: 1 },
      layout: { version: 2, reservedRows: 3, positions: { [a.toUpperCase()]: { row: 1, col: 1 } } } },
    { id: second, name: '文档', layout: { version: 1, rows: 5, columns: 4, positions: { [b]: 5 } } },
  ],
  entries: [
    { actionId: a, groupId: first, group: '工具', isPinned: true, sourceActionPageId: source, extra: '原样' },
    { actionId: b, groupId: second, group: '文档', isPinned: false },
    { actionId: c, isPinned: false },
  ],
  [alias]: [
    { actionId: a, group: '工具', isPinned: true, custom: true },
    { actionId: b, group: '文档', isPinned: false },
    { actionId: c, isPinned: false },
  ],
  ungroupedLayout: { version: 2, reservedRows: 1, positions: { [c]: { row: 0, col: 0 } } },
};
const raw = JSON.stringify(scene);
const pin = { type: 'pin', ids: [a], pinned: false };
const edit = (...changes) => JSON.parse(editPanelData(raw, changes));

test('跨面板移动保留入口原文、兼容副本、手动布局和置顶，禁止重复或覆盖', () => {
  const target = JSON.stringify({ ...scene, sceneExe: 'common', entries: [scene.entries[1]], [alias]: [scene[alias][1]] });
  const original = raw.replace('"原样"', '9223372036854775807');
  const [from, to] = transferPanelData(original, target, { ids: [c, a], groupId: second });
  assert.deepEqual(JSON.parse(from).entries, [scene.entries[1]]);
  assert.deepEqual(JSON.parse(from).groupDefinitions[0].layout.positions, {});
  assert.deepEqual(JSON.parse(from).ungroupedLayout.positions, {});
  assert.ok(to.includes('"extra":9223372036854775807'));
  const result = JSON.parse(to);
  assert.deepEqual(result.entries.map((e) => e.actionId), [b, c, a]);
  assert.equal(result.entries[2].sourceActionPageId, source);
  assert.deepEqual(result[alias][2], { ...scene[alias][0], group: '文档' });
  assert.deepEqual(result.groupDefinitions[1], scene.groupDefinitions[1]);
  for (const params of [{ ids: [a, b] }, { ids: [a, a] }, { ids: [randomUUID()] }, { ids: [a], groupId: randomUUID() }, { ids: [] }]) {
    assert.throws(() => transferPanelData(raw, target, params), Problem);
  }
});

test('置顶和重命名双写兼容字段，保留机器范围、颜色、来源、未知字段和大数', () => {
  const original = raw.replace('"value":1', '"value":9223372036854775807')
    .replace('"extra":"原样"', '"extra":"原样","decimal":1.234567890123456789e12');
  assert.ok(supportsPanelData(original));
  const result = editPanelData(original, [pin, { type: 'renameGroup', groupId: first, name: '  快速  工具 ' }]);
  assert.ok(result.includes('"value":9223372036854775807'));
  assert.ok(result.includes('"decimal":1.234567890123456789e12'));
  const data = JSON.parse(result);
  assert.deepEqual(data.groups, ['快速 工具', '文档']);
  assert.deepEqual(data.entries[0], { ...JSON.parse(original).entries[0], group: '快速 工具', isPinned: false });
  assert.deepEqual(data[alias][0], { ...scene[alias][0], group: '快速 工具', isPinned: false });
  assert.deepEqual(data.groupDefinitions[0], {
    ...JSON.parse(original).groupDefinitions[0], name: '快速 工具',
  });
  assert.equal(data.sceneExe, scene.sceneExe);
  assert.deepEqual(data.entries.slice(1), scene.entries.slice(1));
});

test('移动和移除只清理失效坐标，保留空组、置顶状态和目标组布局', () => {
  const result = edit({ type: 'move', ids: [c, a.toUpperCase()], groupId: second });
  assert.deepEqual(result.entries.map((entry) => entry.actionId), [b, c, a]);
  assert.deepEqual(result[alias].map((entry) => entry.group), ['文档', '文档', '文档']);
  assert.deepEqual(result.entries[2], { ...scene.entries[0], groupId: second, group: '文档' });
  assert.deepEqual(result.groupDefinitions[0].layout, { version: 2, reservedRows: 3, positions: {} });
  assert.deepEqual(result.groupDefinitions[1], scene.groupDefinitions[1]);
  assert.deepEqual(result.ungroupedLayout.positions, {});
  const empty = edit({ type: 'remove', ids: [a, b, c] });
  assert.deepEqual(empty.groups, scene.groups);
  assert.deepEqual(empty.entries, []);
  assert.deepEqual(empty[alias], []);
  assert.deepEqual(empty.groupDefinitions[1].layout, { version: 1, rows: 5, columns: 4, positions: {} });
  assert.ok(supportsPanelData(JSON.stringify(empty)));
});

test('创建分组、添加和删除分组后，原动作留在未分组，未修改旧页来源', () => {
  const groupId = randomUUID();
  const id = randomUUID();
  const result = edit(
    { type: 'createGroup', groupId, name: '新建' },
    { type: 'add', ids: [id], groupId },
    { type: 'deleteGroup', groupId: first },
    { type: 'move', ids: [b], groupId: null },
  );
  assert.deepEqual(result.groups, ['文档', '新建']);
  assert.deepEqual(result.entries[0], { actionId: a, isPinned: true, sourceActionPageId: source, extra: '原样' });
  assert.deepEqual(result[alias][0], { actionId: a, isPinned: true, custom: true });
  assert.deepEqual(result.entries.find((entry) => entry.actionId === id),
    { actionId: id, groupId, group: '新建', isPinned: false });
  assert.deepEqual(result.entries.at(-1), { actionId: b, isPinned: false });
  assert.deepEqual(result.groupDefinitions[0].layout.positions, {});
});

test('兼容仅有对象 groups、旧名称入口和不同大小写的 v2 正文，恢复稳定分组 ID', () => {
  const original = JSON.stringify({
    SchemaVersion: 2, SceneExe: '_global', Groups: [{ Id: first, Name: '工具' }],
    [alias]: [{ ActionId: a, Group: '工具', IsPinned: true, custom: 5 }], extra: '仍在',
  });
  assert.ok(supportsPanelData(original));
  const result = JSON.parse(editPanelData(original, [pin]));
  assert.deepEqual(result.groupDefinitions, [{ id: first, name: '工具' }]);
  assert.deepEqual(result.groups, ['工具']);
  assert.deepEqual(result.entries, [{ actionId: a, groupId: first, group: '工具', isPinned: false }]);
  assert.deepEqual(result[alias], [{ actionId: a, group: '工具', isPinned: false, custom: 5 }]);
  assert.equal(result.extra, '仍在');
  assert.equal(result.SceneExe, '_global');
});

test('拒绝旧版、未来、损坏、重复、歧义和无法定位的面板正文', () => {
  const bad = [
    {}, { schemaVersion: 1 }, { schemaVersion: 3 }, { schemaVersion: '2' },
    { ...scene, Entries: [] }, { ...scene, entries: [] }, { ...scene, entries: [null] },
    { ...scene, groupDefinitions: undefined }, { ...scene, groupDefinitions: [] },
    { ...scene, groupDefinitions: [{ id: 'group-1', name: '工具' }] },
    { ...scene, groupDefinitions: [...scene.groupDefinitions, { id: randomUUID(), name: '工具' }] },
    { ...scene, entries: [...scene.entries, { actionId: a.toUpperCase() }] },
    { ...scene, entries: [...scene.entries, { actionId: randomUUID(), groupId: randomUUID() }] },
    { ...scene, ungroupedLayout: { version: 3, positions: {} } },
    { ...scene, ungroupedLayout: { version: 2, reservedRows: 1, positions: { [c]: { row: 0, col: 24 } } } },
  ];
  for (const value of [null, 'invalid', ...bad.map((item) => JSON.stringify(item))]) {
    assert.equal(supportsPanelData(value), false);
    assert.throws(() => editPanelData(value, [pin]), { name: 'Error', status: 422 });
  }
});

test('拒绝过期、重复和不完整操作，整批失败时不泄漏局部修改', () => {
  const changes = [
    [], [null], [{}], [{ type: 'remove', ids: [] }], [{ ...pin, pinned: 'true' }],
    [{ type: 'pin', ids: [a] }], [{ type: 'remove', ids: [a, a] }], [{ type: 'add', ids: [a] }],
    [{ type: 'move', ids: [a], groupId: 'group-1' }], [{ type: 'move', ids: [a], groupId: randomUUID() }],
    [{ type: 'deleteGroup', groupId: null }], [{ type: 'createGroup', groupId: first, name: '测试' }],
    [{ type: 'renameGroup', groupId: first, name: '文档' }], [{ type: 'renameGroup', groupId: first, name: ' ' }],
    [pin, { type: 'remove', ids: [a, randomUUID()] }],
  ];
  for (const batch of changes) assert.throws(() => editPanelData(raw, batch), Problem);
  assert.equal(edit({ type: 'move', ids: [a], groupId: first }).entries[0].isPinned, true);
});
