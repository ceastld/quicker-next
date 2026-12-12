import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pageSize, resourceInfo, slotId } from '../public/model.js';
import { editPageSlots, newCommand, newPage, openDocument } from '../public/studio-model.js';

const zero = '00000000-0000-0000-0000-000000000000';
const first = 'ddd36953-5d1e-414a-98a3-b91d4059ae35';
const last = '0144b2e8-39c9-4da9-91e6-5d0387929eb3';
const page = (data) => openDocument(JSON.stringify(data), { type: 11, title: '_default' });

test('动作页四列按最后占用位置扩容，全局面板至少三行，普通面板至少四行', () => {
  const root = { ExeFile: '_Global', ActionRecords: Array(24).fill(zero) };
  root.ActionRecords[6] = first;
  const model = page(root).model();
  assert.equal(model.presentation.title, '默认页');
  assert.equal(model.group, '全局面板');
  assert.equal(model.count, 1);
  assert.equal(pageSize(model), 12);
  assert.equal(slotId(model.slots[0]), '');
  assert.equal(model.slots[6], first);
  root.ActionRecords[17] = last;
  assert.equal(pageSize(page(root).model()), 20);
  assert.equal(pageSize(page(newPage()).model()), 16);
});

test('固定位置交换、清空和扩容后保持字段大小写与未知数据', () => {
  const doc = page({ ActionRecords: [zero, first, null, last], ActionArrangeType: 0, Extra: 'v2' });
  editPageSlots(doc.model(), 3, { from: 1 });
  assert.deepEqual(doc.root.ActionRecords, [zero, last, null, first]);
  editPageSlots(doc.model(), 7, { from: 3 });
  editPageSlots(doc.model(), 1, { id: null });
  const result = JSON.parse(doc.serialize());
  assert.deepEqual(result.ActionRecords, [zero, null, null, null, null, null, null, first]);
  assert.equal(result.Extra, 'v2');
  assert.equal(result.actionRecords, undefined);
});

test('跟随排列按可见序号操作，打开不改动原始 JSON', () => {
  const root = { exeFile: 'app.exe', actionArrangeType: 'Followed', actionRecords: [first, null, last, zero] };
  const doc = page(root);
  assert.deepEqual(doc.model().slots, [first, last]);
  assert.equal(doc.serialize(), JSON.stringify(root));
  assert.equal(editPageSlots(doc.model(), 12, { from: 0 }), 1);
  assert.deepEqual(doc.root.actionRecords, [last, first]);
  editPageSlots(doc.model(), 0, { id: null });
  assert.deepEqual(doc.root.actionRecords, [first]);
  assert.equal(editPageSlots(doc.model(), 10, { id: last }), 1);
  assert.deepEqual(doc.root.actionRecords, [first, last]);
});

test('引用页不覆盖来源，异常槽位不能被静默替换', () => {
  const doc = page({ AliasOfProfile: first });
  assert.throws(() => editPageSlots(doc.model(), 0, { id: last }), /引用/);
  assert.throws(() => page({ ActionRecords: {} }), /位置数据/);
  assert.throws(() => editPageSlots(page(newPage()).model(), -1, { id: last }), /无效/);
});

test('文本指令保留嵌套操作和触发信息，目录仅返回分组与禁用状态', () => {
  const cmd = newCommand();
  cmd.Group = '个人';
  cmd.IsDisabled = true;
  cmd.Operation.OperationPayload.Content = '示例文本';
  cmd.Operation = JSON.stringify(cmd.Operation);
  const doc = openDocument(JSON.stringify(cmd));
  assert.equal(doc.type, 3);
  assert.equal(doc.payload.Content, '示例文本');
  assert.deepEqual(resourceInfo(3, doc.root), { group: '个人', disabled: true });
  doc.payload.Content = '修改内容';
  const saved = JSON.parse(doc.serialize());
  assert.equal(JSON.parse(saved.Operation).OperationPayload.Content, '修改内容');
  assert.equal(saved.TriggerKey, null);
});
