import test from 'node:test';
import assert from 'node:assert/strict';
import { openDocument } from '../public/studio-model.js';
import { applyPageEdit, occupiedPositions, pageLayoutKey, pageLimit } from '../public/page-management.js';

const blank = '00000000-0000-0000-0000-000000000000';
const source = { ActionRecords: ['A', null, 'Unknown', 'A', blank, 'B'], Extra: { id: 'keep' } };
const page = (overrides = {}) => openDocument(JSON.stringify({ ...source, ...overrides }), { type: 11 });

test('动作页只把位置和排列方式变化标记为可保存，忽略标题、大小写和尾部空位', () => {
  const key = (overrides) => pageLayoutKey(page(overrides).model());
  assert.equal(key({ Name: '本机修改', ActionRecords: ['a', blank, 'unknown', 'a', '', 'b', null] }), key());
  assert.notEqual(key({ ActionArrangeType: 1 }), key());
  assert.notEqual(key({ ActionRecords: ['A', 'Unknown', 'A', blank, 'B'] }), key());
});

test('范围选择只包含有动作的位置，支持反向和末行空位', () => {
  const { slots } = page().model();
  assert.deepEqual(occupiedPositions(slots), [0, 2, 3, 5]);
  assert.deepEqual(occupiedPositions(slots, 15, 2), [2, 3, 5]);
  assert.deepEqual(occupiedPositions(slots, 1, 1), []);
  assert.deepEqual(occupiedPositions(slots, 3, 3), [3]);
  assert.deepEqual(occupiedPositions([]), []);
});

test('固定页按位置移除，同一动作的其他引用和未同步 ID 不变，一次快照可以整体恢复', () => {
  const doc = page();
  const before = doc.serialize();
  const model = doc.model();
  assert.equal(applyPageEdit(model, 3, { remove: [5, 3, 3] }), 3);
  assert.deepEqual(JSON.parse(doc.serialize()), { ...source, ActionRecords: ['A', null, 'Unknown', null, blank, null] });
  assert.deepEqual(openDocument(before, { type: 11 }).model().slots, source.ActionRecords);
});

test('跟随排列按可见顺序一次性移除，焦点留在有效位置', () => {
  const doc = page({ ActionArrangeType: 1 });
  assert.deepEqual(doc.model().slots, ['A', 'Unknown', 'A', 'B']);
  assert.equal(applyPageEdit(doc.model(), 2, { remove: [2, 3] }), 1);
  assert.deepEqual(doc.root.ActionRecords, ['A', 'Unknown']);
  assert.equal(applyPageEdit(doc.model(), 0, { remove: [0, 1] }), 0);
  assert.deepEqual(doc.root.ActionRecords, []);
});

test('整理空位保留未同步、重复动作、大小写、记录长度和当前动作的焦点', () => {
  const doc = page();
  assert.equal(applyPageEdit(doc.model(), 3, { compact: true }), 2);
  assert.deepEqual(doc.root.ActionRecords, ['A', 'Unknown', 'A', 'B', null, null]);
  const before = doc.serialize();
  applyPageEdit(doc.model(), 0, { compact: true });
  assert.equal(doc.serialize(), before);
  const followed = page({ ActionArrangeType: 'Followed' });
  const raw = followed.serialize();
  applyPageEdit(followed.model(), 0, { compact: true });
  assert.equal(followed.serialize(), raw);
});

test('别名、无效位置与超出编辑上限的操作不会部分改写数据', () => {
  const alias = page({ AliasOfPageId: 'other' });
  for (const op of [{ remove: [0] }, { compact: true }, { id: 'B' }, { from: 0 }]) {
    assert.throws(() => applyPageEdit(alias.model(), 2, op), /引用/);
  }
  const doc = page();
  for (const i of [1, -1, 0.5, 7, pageLimit]) {
    assert.throws(() => applyPageEdit(doc.model(), 0, { remove: [0, i] }), /无效/);
    assert.deepEqual(doc.root.ActionRecords, source.ActionRecords);
  }
  assert.throws(() => page({ ActionRecords: [...Array(pageLimit).fill(null), 'outside'] }), /上限/);
});

test('原有拖放交换与添加沿用动作页编辑逻辑', () => {
  const doc = page();
  applyPageEdit(doc.model(), 0, { from: 2 });
  applyPageEdit(doc.model(), 1, { id: 'New' });
  assert.deepEqual(doc.root.ActionRecords, ['Unknown', 'New', 'A', 'A', blank, 'B']);
});
