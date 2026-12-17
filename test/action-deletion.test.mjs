import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { planActionDeletion } from '../action-deletion.mjs';
import { Problem, settingReferenceData } from '../quicker.mjs';

function fixture() {
  const catalog = { items: new Map(), panels: new Map(), referenceIndex: new Map() };
  const contents = new Map();
  const loads = [];
  const client = {
    async loadContents(_, rows) {
      assert.ok(rows.every((item) => ![12, 13].includes(item.type)));
      loads.push(rows.map((item) => item.id));
      return rows.map((item) => contents.get(item.id));
    },
    async loadReferences(_, rows) {
      assert.ok(rows.every((item) => [12, 13].includes(item.type)));
      loads.push(rows.map((item) => item.id));
      return rows.map((item) => contents.get(item.id));
    },
  };
  function put(type, body, extra = {}) {
    const id = randomUUID();
    const item = { type, id, revision: 4, title: '条目', sync: { ItemMetadata: '{}' }, ...extra };
    const data = typeof body === 'string' ? body : JSON.stringify(type === 1
      ? { id, operationType: 'Input.SendText', ...body } : body);
    if (item.path) contents.set(id, data);
    else item.data = data;
    if (type === 14) catalog.panels.set(id, item);
    else if (type === 12 || type === 13) catalog.referenceIndex.set(id, item);
    else catalog.items.set(type + ':' + id, item);
    return item;
  }
  const plan = (...ids) => planActionDeletion(client, { catalog }, ids);
  return { catalog, put, plan, loads };
}

test('仅生成当前动作及全部挂载的清理计划，空面板、空槽位和未知字段原样保留', async () => {
  const { catalog, put, plan, loads } = fixture();
  const target = put(1, {}, { title: '测试' });
  const other = put(1, {});
  const pageBody = { ActionRecords: [null, target.id, other.id, target.id.toUpperCase()], ActionArrangeType: 1,
    AliasOfProfile: randomUUID(), ValidForMachines: 'private-machine', custom: 1 };
  const page = put(11, JSON.stringify(pageBody).replace('"custom":1', '"custom":9223372036854775807'));
  const fixed = put(11, { actionRecords: [target.id, null, other.id] }, { path: 'external-page' });
  put(11, { actionRecords: [other.id] });
  const panels = ['_global', 'editor.exe'].map((sceneExe) =>
    put(14, { sceneExe, schemaVersion: 2, groupDefinitions: [], entries: [{ actionId: target.id }],
      CSkYkHa6XKc: [{ actionId: target.id }], unknown: 'private-field' }, { logicalId: 'panel:' + sceneExe }));
  const original = structuredClone(catalog);
  const { targets, writes, preview } = await plan(target.id);
  assert.deepEqual(catalog, original);
  assert.deepEqual(targets, [target]);
  assert.equal(writes.length, 4);
  const patch = (row) => writes.find(({ item }) => item === row).raw;
  assert.ok(patch(page).includes('"custom":9223372036854775807'));
  assert.deepEqual(JSON.parse(patch(page)), { ...JSON.parse(page.data), ActionRecords: [null, null, other.id, null] });
  assert.deepEqual(JSON.parse(patch(fixed)).actionRecords, [null, null, other.id]);
  for (const panel of panels) {
    const root = JSON.parse(patch(panel));
    assert.deepEqual(root.entries, []);
    assert.deepEqual(root.CSkYkHa6XKc, []);
    assert.equal(root.unknown, 'private-field');
  }
  assert.deepEqual(preview.targets, [{ id: target.id, title: '测试' }]);
  assert.deepEqual(preview.panels.map((p) => p.sceneExe), ['_global', 'editor.exe']);
  assert.deepEqual(preview.pages.map((p) => p.slots).sort(), [1, 2]);
  assert.deepEqual(preview.blockers, []);
  assert.doesNotMatch(JSON.stringify(preview), /private-|ItemMetadata|actionRecords/);
  assert.deepEqual(loads, [[fixed.id]]);
});

test('单删阻止链接、来源 ID、同名调用、嵌套子程序和同步引用，保留阻塞来源', async () => {
  const { put, plan } = fixture();
  const alias = randomUUID();
  const target = put(1, { presentation: { title: '发送' }, sourceReference: { id: alias } });
  const link = put(1, { operationType: 'Quicker.LinkAction', operationPayload: { data: target.id } });
  const legacy = put(1, { operationPayload: { legacyActionType: 8, data: '发送?word' } });
  const nested = put(2, { steps: [{ ifSteps: [
    { stepRunnerKey: 'sys:runAction', inputParams: { actionId: { value: '发送 参数' } } },
  ] }] });
  const command = put(3, { operation: { operationPayload: { actionId: alias.toUpperCase() } } });
  const referenced = put(1, {}, { sync: { ReferencedItems: JSON.stringify([target.id]) } });
  const program = put(2, { steps: [] }, { references: [target.id] });
  put(11, { actionRecords: [target.id] });
  const { preview, writes } = await plan(target.id);
  assert.deepEqual(writes, []);
  assert.equal(preview.pages.length, 1);
  assert.deepEqual(preview.blockers.map((row) => row.id),
    [link, legacy, nested, command, referenced, program].map((row) => row.id));
  assert.ok(preview.blockers.every((row) => row.ids.length === 1 && row.ids[0] === target.id));
});

test('仅在明确同时选择时允许连同链接一起删除；不把普通标题和备注当成调用', async () => {
  const { put, plan } = fixture();
  const target = put(1, {}, { title: '测试' });
  const link = put(1, { operationType: 'Quicker.LinkAction', operationPayload: { data: target.id } });
  put(1, { presentation: { title: '测试' }, operationPayload: { note: '测试' } });
  put(11, { actionRecords: [link.id, target.id, link.id] });
  const { preview, writes } = await plan(target.id, link.id);
  assert.deepEqual(preview.blockers, []);
  assert.deepEqual(preview.pages[0].ids, [link.id, target.id]);
  assert.equal(preview.pages[0].slots, 3);
  assert.deepEqual(JSON.parse(writes[0].raw).actionRecords, [null, null, null]);
});

test('只读设置引用索引，外置设置不走正文缓存，预览中不含设置正文', async () => {
  const { put, plan, loads } = fixture();
  const target = put(1, {}, { path: 'external-action' });
  const inline = put(12, null, { references: [target.id], nameHashes: [], title: 'private-name' });
  const external = put(13, { private: 'settings-content', quickRun: { actionId: target.id } },
    { references: null, path: 'external-settings' });
  const extra = put(12, { mouse: [] }, { references: null, path: 'external-settings', extraReferences: [target.id] });
  const { preview } = await plan(target.id);
  assert.deepEqual(loads, [[target.id], [external.id, extra.id]]);
  assert.deepEqual(preview.blockers.map((row) => row.id), [inline.id, external.id, extra.id]);
  assert.doesNotMatch(JSON.stringify(preview), /settings-content|external-settings|quickRun|private-name/);
});

test('内联和外置设置仍拦截明确的名称和链接，未指向目标的动态调用不阻断或暴露设置名', async () => {
  for (const external of [false, true]) {
    const { put, plan } = fixture();
    const target = put(1, {}, { title: '发送' });
    const setting = (type, data) => external
      ? put(type, data, { references: null, path: 'private-path' })
      : put(type, null, settingReferenceData(JSON.stringify(data)));
    setting(12, { title: '发送', note: '发送', data: '发送', custom: { varKey: 'private-var' } });
    setting(13, [{ operationType: 'Quicker.RunAction', operationPayload: { actionId: '发送通知' } }]);
    assert.deepEqual((await plan(target.id)).preview.blockers, []);
    const hotkey = setting(12, { ActionHotkeys: [{ Operation: {
      OperationType: 'Quicker.RunAction', OperationPayload: { ActionId: '发送?private-param' },
    } }] });
    const link = setting(13, [{ operationType: 'Quicker.LinkAction', operationPayload: { data: '发送 private-param' } }]);
    const dynamic = setting(12, { inputParams: { actionId: { varKey: 'private-var' } } });
    const { preview, writes } = await plan(target.id);
    assert.deepEqual(writes, []);
    assert.deepEqual(preview.blockers.map((b) => [b.id, b.ids]),
      [[hotkey.id, [target.id]], [link.id, [target.id]]]);
    assert.doesNotMatch(JSON.stringify(preview.blockers), /发送|private-|nameHashes/);
    if (!external) assert.doesNotMatch(JSON.stringify([hotkey, link, dynamic]), /发送|private-/);
  }
});

test('外置公共设置列表可查 ID，索引或引用元数据异常时阻止操作', async () => {
  const { put, plan } = fixture();
  const target = put(1, {});
  put(13, [{ id: randomUUID() }], { references: null, path: 'external-list' });
  assert.deepEqual((await plan(target.id)).preview.blockers, []);
  const external = put(13, [{ id: target.id.replaceAll('-', '') }], { references: null, path: 'external-list2' });
  const bad = put(3, { title: 'bad' }, { references: null });
  const invalid = put(12, null, { references: undefined });
  assert.deepEqual((await plan(target.id)).preview.blockers.map((row) => row.id), [invalid.id, external.id, bad.id]);
});

test('链接的变量、包装名称和损坏数据分别处理，文字参数不视为动作名', async () => {
  const { put, plan } = fixture();
  const target = put(1, {}, { title: '灵感剪贴板' });
  const link = (data) => put(1, { operationType: 'Quicker.LinkAction', operationPayload: { data } });
  link({ varKey: '动作' });
  link({ value: '$$动作{名称}' });
  link({ value: '$=Lookup("灵感剪贴板")' });
  put(3, { actionId: { varKey: '灵感剪贴板' } });
  assert.deepEqual((await plan(target.id)).preview.blockers, []);
  const named = link({ Value: '灵感剪贴板?参数' });
  const broken = [link(''), link({ value: 123 }), link({ unknown: true })];
  const { preview } = await plan(target.id);
  assert.deepEqual(preview.blockers.map((b) => [b.id, b.ids]), [
    [named.id, [target.id]], ...broken.map(({ id }) => [id, []]),
  ]);
  assert.ok(preview.blockers.slice(1).every(({ reason }) => reason.includes('无法核实')));
});

test('动态调用和真实引用共存时仍拦截具体命中的动作，旧设置索引兼容', async () => {
  const { put, plan } = fixture();
  const first = put(1, {}, { title: '灵感剪贴板' });
  const second = put(1, {}, { title: '工具箱' });
  const dynamic = { stepRunnerKey: 'sys:runAction', inputParams: { actionId: { varKey: '目标动作' } } };
  const named = put(2, { steps: [dynamic, { inputParams: { actionId: { value: '灵感剪贴板?测试' } } }] });
  const indexed = put(3, { steps: [dynamic] }, { references: [second.id] });
  const referenced = put(1, { steps: [dynamic] }, { sync: { ReferencedItems: JSON.stringify([first.id]) } });
  const expression = put(1, { actionId: { value: '$=Choose("' + second.id + '")' } });
  put(12, null, { references: [], nameHashes: [], dynamic: true });
  const setting = put(13, null, { references: [second.id], nameHashes: [], dynamic: true });
  const { preview } = await plan(first.id, second.id);
  assert.deepEqual(preview.blockers.map(({ id, ids }) => [id, ids]), [
    [setting.id, [second.id]], [named.id, [first.id]], [indexed.id, [second.id]],
    [referenced.id, [first.id]], [expression.id, [second.id]],
  ]);
});

test('未来面板、异常动作页、未知设置和不可读正文仍拦截删除', async () => {
  const { put, plan } = fixture();
  const target = put(1, {});
  put(14, { sceneExe: 'app', schemaVersion: 3, entries: [{ actionId: target.id }] }, { logicalId: 'panel:app' });
  put(11, { actionRecords: [target.id, { unknown: true }] });
  put(11, { actionRecords: [target.id], anotherReference: target.id });
  put(3, '{');
  put(12, null, { references: null });
  const { preview, writes } = await plan(target.id);
  assert.equal(preview.blockers.length, 5);
  assert.deepEqual(writes, []);
});

test('拒绝内置、缺失、版本不明、正文身份错误和重复的目标', async () => {
  const { put, plan, catalog } = fixture();
  const target = put(1, {});
  for (const item of [put(1, { isBuiltIn: true }), put(1, { id: randomUUID() }), put(1, '{'),
    put(1, {}, { sync: null }), put(1, {}, { revision: 0 }), put(1, { operationType: '' })]) {
    await assert.rejects(plan(item.id), Problem);
  }
  await assert.rejects(plan(), Problem);
  await assert.rejects(plan(randomUUID()), Problem);
  await assert.rejects(plan(target.id, target.id.toUpperCase()), Problem);
  delete catalog.referenceIndex;
  await assert.rejects(plan(target.id), Problem);
});
