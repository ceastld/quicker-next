import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { editPanelData } from '../panel-operations.mjs';
import { projectPanel } from '../scenes.mjs';
import { archiveActions } from '../public/action-manager.js';
import { panelDelta, panelLocations, panelSections, previewPanel, selectPanelRange, togglePanelSelection, transferPreview } from '../public/panel-model.js';

const [a, b, c, d, first, second, third, source] = Array.from({ length: 8 }, () => randomUUID());
const panel = {
  schemaVersion: 2, sceneExe: 'common',
  groupDefinitions: [{ id: first, name: '资料', markerColor: '#334455' }, { id: second, name: '工具' }],
  entries: [
    { actionId: a, groupId: first, sourceActionPageId: source, extension: 42 },
    { actionId: b, groupId: first, isPinned: true },
    { actionId: c, groupId: second, isPinned: true },
  ],
};
const raw = JSON.stringify(panel);
const base = projectPanel(panel);
const ids = (entries) => entries.map((entry) => entry.actionId);

test('全部动作按 ID 列出所有位置，查询命中任一面板路径，移动草稿和未放置状态立即反映', () => {
  const source = { ...base, exe: 'common', name: '公共' };
  const other = { ...base, exe: 'other', name: '桌面', entries: [{ actionId: a, groupId: second }] };
  const library = { library: true, groups: [], entries: [a, b, d].map((actionId) => ({ actionId })) };
  const actions = new Map([a, b, d].map((id) => [id, { title: '同名' }]));
  const places = panelLocations([source, other, library]);
  assert.deepEqual(places.get(a).map((p) => p.group.name), ['资料', '工具']);
  assert.equal(places.get(b)[0].entry.isPinned, true);
  assert.equal(places.has(d), false);
  assert.deepEqual(ids(panelSections(library, actions, '桌面 同名 工具', places)[0].entries), [a]);
  const [from, to] = transferPreview(source, other, [c, b], first);
  assert.deepEqual(ids(from.entries), [a]);
  assert.deepEqual(ids(to.entries), [a, c, b]);
  const moved = panelLocations([from, to]);
  assert.equal(moved.get(b)[0].scene.exe, 'other');
  assert.equal(moved.get(b)[0].entry.isPinned, true);
  assert.deepEqual(ids(source.entries), [a, b, c]);
  for (const selection of [[a], [b, b], [d], []]) assert.equal(transferPreview(source, other, selection, first), undefined);
  assert.equal(transferPreview(source, other, [b], 'missing'), undefined);
  assert.equal(transferPreview(source, source, [a], null), undefined);
});

test('排序按同组同置顶区插入，预览与双写一致，新增或移除不误报后续动作顺序', () => {
  const input = { ...panel, entries: [...panel.entries, { actionId: d, groupId: first }] };
  const original = projectPanel(input);
  const reorder = { type: 'reorder', ids: [a], targetId: d, after: true };
  const preview = previewPanel(original, [reorder]);
  const next = JSON.parse(editPanelData(JSON.stringify(input), [reorder]));
  assert.deepEqual(projectPanel(next), preview);
  assert.deepEqual(ids(next.entries), ids(next.CSkYkHa6XKc));
  assert.equal(next.entries.at(-1).extension, 42);
  assert.deepEqual(ids(panelSections(preview, new Map(), '')[0].entries), [b, d, a]);
  assert.deepEqual(panelDelta(original, preview).map((d) => d.order), [[1, 2], [2, 1]]);
  assert.deepEqual(panelDelta(original, previewPanel(preview, [{ ...reorder, after: false }])), []);
  assert.deepEqual(panelDelta(original, previewPanel(original, [{ type: 'remove', ids: [a] }])).map((e) => e.id), [a]);
  for (const patch of [{ targetId: b }, { targetId: c }, { targetId: a }, { ids: [a, d] }, { after: 1 }]) {
    assert.throws(() => editPanelData(JSON.stringify(input), [{ ...reorder, ...patch }]));
  }
});

test('面板编辑、撤销与重做各阶段均和 v2 服务端投影一致，保留被重新添加的入口属性', () => {
  const steps = [
    { type: 'createGroup', groupId: third, name: '收件箱' },
    { type: 'add', ids: [d], groupId: third },
    { type: 'renameGroup', groupId: first, name: '文档' },
    { type: 'move', ids: [b, d], groupId: second },
    { type: 'pin', ids: [c, b], pinned: false },
    { type: 'deleteGroup', groupId: second },
    { type: 'remove', ids: [a, c] },
    { type: 'add', ids: [a], groupId: third },
  ];
  const previous = structuredClone(base);
  for (const length of [1, 2, 3, 4, 5, 6, 7, 8, 7, 6, 7, 8]) {
    const log = steps.slice(0, length);
    const preview = previewPanel(base, log);
    const stored = JSON.parse(editPanelData(raw, log));
    assert.deepEqual(preview, projectPanel(stored));
    assert.deepEqual(base, previous);
    if (length === 8) {
      const restored = stored.entries.find((entry) => entry.actionId === a);
      assert.equal(restored.sourceActionPageId, source);
      assert.equal(restored.extension, 42);
      assert.deepEqual(panelDelta(base, preview).map((change) => change.id), [first, second, third, a, b, c, d]);
    }
  }
  assert.deepEqual(panelDelta(base, previewPanel(base, [])), []);
  assert.deepEqual(panelDelta(base, previewPanel(base, [
    { type: 'pin', ids: [b], pinned: false }, { type: 'pin', ids: [b], pinned: true },
  ])), []);
});

test('分组内置顶优先，组合搜索匹配名称、分组、标签、说明与 ID，不漏掉未同步入口', () => {
  const items = new Map([[a, { title: 'Web 检索', tags: ['文献'], description: '打开网页' }], [b, { title: '复制' }]]);
  const groups = panelSections(base, items, '');
  assert.deepEqual(groups.map((group) => ids(group.entries)), [[b, a], [c], []]);
  assert.deepEqual(ids(base.entries), [a, b, c]);
  assert.deepEqual(panelSections(base, items, 'weB 资料 文献 网页').map((g) => ids(g.entries)), [[a]]);
  assert.deepEqual(panelSections(base, items, c.toUpperCase()).map((g) => ids(g.entries)), [[c]]);
  assert.deepEqual(panelSections(base, items, '无结果'), []);
});

test('Shift 范围按可见顺序双向选择，整组反选和过滤后锚点失效不误选其他动作', () => {
  const selected = new Set([b]);
  const next = selectPanelRange(selected, [b, a, c], c, b);
  assert.deepEqual([...next], [b, a, c]);
  assert.deepEqual([...togglePanelSelection(next, [a, b])], [c]);
  assert.deepEqual([...selectPanelRange(selected, [b, c], a, c)], [b, c]);
  assert.deepEqual([...selected], [b]);
});

test('ZIP 使用 UTF-8 路径、标准 CRC32 和完整双文件目录，JSON 不被重新序列化', async () => {
  const files = [{ name: '1-校验.json', content: '123456789' },
    { name: '2-动作.json', content: '{ "标题": "日本語 / 한국어", "整数": 1234567890123456789 }' }];
  const blob = archiveActions(files);
  assert.equal(blob.type, 'application/zip');
  const zip = Buffer.from(await blob.arrayBuffer());
  const trailer = zip.length - 22;
  assert.equal(zip.readUInt32LE(trailer), 0x06054b50);
  assert.equal(zip.readUInt16LE(trailer + 10), 2);
  assert.equal(zip.readUInt32LE(14), 0xcbf43926);
  let offset = zip.readUInt32LE(trailer + 16);
  for (const file of files) {
    assert.equal(zip.readUInt32LE(offset), 0x02014b50);
    assert.equal(zip.readUInt16LE(offset + 8), 0x800);
    const local = zip.readUInt32LE(offset + 42);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    assert.equal(zip.readUInt32LE(local + 14), zip.readUInt32LE(offset + 16));
    const length = zip.readUInt16LE(offset + 28);
    const data = local + 30 + length;
    assert.equal(zip.toString('utf8', offset + 46, offset + 46 + length), file.name);
    assert.equal(zip.toString('utf8', local + 30, data), file.name);
    assert.equal(zip.toString('utf8', data, data + zip.readUInt32LE(local + 18)), file.content);
    offset += 46 + length;
  }
  assert.equal(offset, trailer);
});
