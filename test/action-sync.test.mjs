import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cacheClient, catalogResponse, refresh, restoredCatalog, snapshot } from '../cache.mjs';
import { actionCommand } from '../action-service.mjs';
import { createQuickerClient, guid, referenceIds } from '../quicker.mjs';

const gen = randomUUID();
const action = randomUUID(), other = randomUUID(), page = randomUUID(), panel = randomUUID();
const settings = randomUUID(), common = randomUUID(), command = randomUUID(), program = randomUUID();
const meta = '{"Title":"示例","unknown":9223372036854775807}';
const originalPage = '{"actionRecords":["' + action + '",null],"actionArrangeType":0,"private":9223372036854775807}';
const pageRaw = originalPage.replace('"' + action + '"', 'null');
const panelRaw = '{"sceneExe":"desktop","entries":[]}';
function row(ItemType, ItemId, data, extra = {}) {
  return {
    ItemType, ItemId, BaseRevision: ItemType + 2, ServerTimestamp: 95,
    ItemMetadata: meta, ItemData: JSON.stringify(data), ...extra,
  };
}
const rows = [
  row(1, action, { id: action, operationType: 'test' }, {
    ReferencedItems: '[ "keep" ]', TemplateId: randomUUID(), LastUpdateDevice: 'private-device',
  }),
  row(1, other, undefined, { ItemDataPath: 'other' }),
  row(11, page, undefined, { ItemData: originalPage }),
  row(14, panel, { sceneExe: 'desktop', entries: [{ actionId: action }] },
    { ItemMetadata: '{"logicalId":"panel:desktop"}' }),
  row(12, settings, { privateSetting: 'secret', hotkey: action.toUpperCase() }),
  row(13, common, undefined, { ItemDataPath: 'common', ReferencedItems: JSON.stringify([other]) }),
  row(3, command, {}, { ReferencedItems: action.replaceAll('-', '') }),
  row(2, program, {}),
];

async function fixture(adjust = (receipts) => receipts, initialRows = rows) {
  const calls = [];
  const session = { token: 'mock', isPro: false };
  const remote = { delta: [] };
  async function fetcher(url, { body }) {
    const input = JSON.parse(body);
    calls.push(input);
    const result = (data) => Response.json({ IsSuccess: true, Data: { StoreGenerationId: gen, ...data } });
    if (url.endsWith('/Pull')) return result({ HasMore: false, ServerTimestamp: 100, Items: initialRows });
    if (url.endsWith('/LoadItemContents')) {
      return result({ Items: input.Items.map((item) => ({ ...item, ItemData: JSON.stringify(
        item.ItemId === other ? { id: other, operationType: 'test' } : { privateRule: 'secret', actionId: action },
      ) })) });
    }
    if (!input.UpdatedItems.length) return result({ ServerTimestamp: 110, Server2PcItems: remote.delta });
    const receipts = input.UpdatedItems.map(({ ItemId, BaseRevision }) =>
      ({ ItemId, SyncResult: 1, Revision: BaseRevision + 1, ServerTimestamp: 121 })).reverse();
    return result({ ServerTimestamp: 120, HasConflicts: false, Pc2ServerResults: adjust(receipts) });
  }
  const client = cacheClient(createQuickerClient({ fetcher, deviceId: randomUUID() }));
  await refresh(client, session);
  const item = (id) => [...session.catalog.items.values()].find((entry) => entry.id === id);
  const changes = [
    { item: item(page), raw: pageRaw },
    { item: session.catalog.panels.get(panel), raw: panelRaw },
  ];
  return { client, session, calls, item, changes, remote };
}

test('混合清理旧页与面板一次提交，乱序回执按原请求对齐，原目录不变', async () => {
  const { client, session, calls, changes } = await fixture();
  const before = structuredClone(session.catalog);
  const saved = await client.savePlacements(session, changes);
  assert.deepEqual(saved, [{ id: page, revision: 14 }, { id: panel, revision: 17 }]);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2].UpdatedItems.map(({ ItemId, ItemType, BaseRevision, ItemData, IsDeleted }) =>
    [ItemId, ItemType, BaseRevision, ItemData, IsDeleted]), [
    [page, 11, 13, pageRaw, false], [panel, 14, 16, panelRaw, false],
  ]);
  assert.equal(calls[2].UpdatedItems[0].ItemMetadata, meta);
  assert.deepEqual(session.catalog, before);
});

test('动作墓碑仅发送确认过正文的动作，不上传正文或外置路径，保留元数据和独立变更令牌', async () => {
  const { client, session, calls, item } = await fixture();
  const targets = [item(action), item(other)];
  await assert.rejects(client.deleteActions(session, targets), { status: 422 });
  assert.equal(calls.length, 2);
  await client.readItem(session, targets[1]);
  assert.deepEqual(await client.deleteActions(session, targets), [
    { id: action, revision: 4 }, { id: other, revision: 4 },
  ]);
  const updates = calls[3].UpdatedItems;
  assert.equal(new Set(updates.map((u) => guid(u.ChangeToken))).size, 2);
  for (const [i, update] of updates.entries()) {
    assert.equal(update.ItemType, 1);
    assert.equal(update.ItemId, targets[i].id);
    assert.equal(update.IsDeleted, true);
    assert.equal(update.BaseRevision, 3);
    assert.equal(update.ItemData, null);
    assert.equal(update.ItemDataPath, null);
    assert.ok(guid(update.ChangeToken));
    for (const [key, value] of Object.entries(targets[i].sync)) assert.equal(update[key], value);
  }
  assert.equal(session.catalog.items.has('1:' + action), true);
});

test('拒绝越权类型、非当前条目、重复 ID、内置动作或正文 ID 不符，整批预检失败不发送', async () => {
  const { client, session, calls, item, changes } = await fixture();
  for (const target of [item(page), item(command), item(program), changes[1].item, { ...item(action) }]) {
    await assert.rejects(client.deleteActions(session, [item(action), target]), { status: 409 });
  }
  for (const list of [[], [changes[0], changes[0]], [...changes, { item: item(action), raw: '{}' }]]) {
    await assert.rejects(client.savePlacements(session, list), { status: 409 });
  }
  await assert.rejects(client.savePanel(session, item(page), pageRaw), { status: 409 });
  await assert.rejects(client.deleteActions(session, Array(201).fill(item(action))), { status: 413 });
  for (const data of [{ id: other, operationType: 'test' }, { id: action, isBuiltIn: true, operationType: 'test' },
    { id: action, operationType: 'Quicker.Builtin.Command' }, { id: action }, {}]) {
    item(action).data = JSON.stringify(data);
    await assert.rejects(client.deleteActions(session, [item(action)]), { status: 422 });
  }
  assert.equal(calls.length, 2);
});

test('旧动作页可以调整槽位与排列方式，拒绝其他字段改写、非法位置和歧义字段', async () => {
  const { client, session, calls, item } = await fixture();
  const save = (raw) => client.savePlacements(session, [{ item: item(page), raw }]);
  for (const raw of [pageRaw.replace('5807', '5806'), pageRaw.replace('[null', '["bad"'),
    pageRaw.replace('Type":0', 'Type":3'), pageRaw.replace('{', '{"ActionRecords":[],'), '{}']) {
    await assert.rejects(save(raw), { status: 422 });
  }
  assert.equal(calls.length, 2);
  const next = originalPage.replace('[', '["' + other + '",').replace('Type":0', 'Type":"Followed"');
  await save(next);
  assert.equal(calls[2].UpdatedItems[0].ItemData, next);
});

test('批量回执缺失、重复、错 ID、任一版本未提升或冲突都失败且不重试', async () => {
  for (const change of [
    (r) => r.slice(1), (r) => [r[0], r[0]], (r) => [r[0], { ...r[1], ItemId: other }],
    (r) => [r[0], { ...r[1], Revision: 13 }], (r) => [r[0], { ...r[1], SyncResult: 2 }],
  ]) {
    const { client, session, calls, changes } = await fixture(change);
    await assert.rejects(client.savePlacements(session, changes), (e) => [409, 502].includes(e.status));
    assert.equal(session.catalog.baseline, 110);
    assert.equal(calls.length, 3);
  }
});

test('设置只保存引用索引，外置正文不进缓存，目录不暴露私有同步字段，墓碑清理索引', async () => {
  const { client, session, calls, item, remote } = await fixture();
  const catalog = session.catalog;
  const index = catalog.referenceIndex;
  assert.deepEqual(index.get(settings).references, [action]);
  assert.equal(index.get(common).references, null);
  assert.deepEqual(index.get(common).extraReferences, [other]);
  assert.deepEqual(item(command).references, [action]);
  assert.deepEqual(item(program).references, []);
  const [raw] = await client.loadReferences(session, [index.get(common)]);
  assert.deepEqual(referenceIds(raw), [action]);
  assert.equal(catalog.bodies.size, 0);
  assert.doesNotMatch(JSON.stringify([...index]), /secret|privateSetting|privateRule/);
  assert.doesNotMatch(JSON.stringify(catalogResponse(catalog)), /private-device|ItemMetadata|references|ReferencedItems/);
  remote.delta = [{ ItemId: common, IsDeleted: true }, { ItemType: 12, ItemId: settings, IsDeleted: true }];
  await refresh(client, session);
  assert.equal(session.catalog.referenceIndex.size, 0);
  assert.equal(index.size, 2);
  assert.equal(calls.length, 4);
});

test('旧缓存的增量不伪造完整引用索引，整拉同版本动作和动作页时补齐同步字段', async () => {
  const { client, session, item } = await fixture();
  delete session.catalog.referenceIndex;
  delete item(action).sync;
  delete item(page).sync;
  delete item(command).references;
  await refresh(client, session);
  assert.equal(session.catalog.referenceIndex, undefined);
  await refresh(client, session, { full: true });
  assert.equal(session.catalog.referenceIndex.size, 2);
  assert.equal(item(action).sync.ItemMetadata, meta);
  assert.equal(item(page).sync.ItemMetadata, meta);
  assert.deepEqual(item(command).references, [action]);
});

test('旧动态索引只补拉一次，变量调用不阻断，实际按名称调用的链接仍拦截', async () => {
  for (const [link, blocked] of [[{ varKey: 'private-var' }, false], [{ value: '示例?private-param' }, true]]) {
    const { client, session, item, calls } = await fixture(undefined, [
      rows[0], row(12, settings, { operationType: 'Quicker.LinkAction', operationPayload: { data: link } }),
    ]);
    const selection = [{ id: action, etag: item(action).etag }];
    const stored = structuredClone(snapshot(session));
    const previous = stored.catalog.referenceIndex.get(settings);
    delete previous.invalidTarget;
    Object.assign(previous, { nameHashes: [], dynamic: true });
    session.catalog = restoredCatalog(session, stored);
    assert.equal(session.catalog.referenceIndex, undefined);
    const { ticket, preview } = await actionCommand(client, session, 'prepare', { selection });
    assert.equal(Boolean(ticket), !blocked);
    assert.deepEqual(preview.blockers.map((b) => b.ids), blocked ? [[action]] : []);
    const restored = restoredCatalog(session, structuredClone(snapshot(session)));
    assert.ok(restored.referenceIndex instanceof Map);
    assert.doesNotMatch(JSON.stringify([...restored.referenceIndex]), /示例|private-/);
    assert.equal(calls.filter((call) => call.PageSize).length, 2);
    assert.ok(calls.every((call) => !call.UpdatedItems?.length));
  }
});

test('旧缓存只读可用，首次删除前补拉名称索引并阻止删除热键引用的目标', async () => {
  const { client, session, item, calls } = await fixture(undefined, [
    rows[0], row(12, settings, { ActionHotkeys: [{ Operation: {
      OperationType: 'Quicker.RunAction', OperationPayload: { ActionId: '示例?private-param' },
    } }] }),
  ]);
  const selection = [{ id: action, etag: item(action).etag }];
  const stored = structuredClone(snapshot(session));
  assert.doesNotMatch(JSON.stringify([...stored.catalog.referenceIndex]), /示例|private-param|ActionHotkeys/);
  assert.ok(restoredCatalog(session, stored).referenceIndex instanceof Map);
  delete stored.catalog.referenceIndex.get(settings).nameHashes;
  session.catalog = restoredCatalog(session, stored);
  assert.equal(session.catalog.referenceIndex, undefined);
  assert.equal(item(action).etag, selection[0].etag);
  const { ticket, preview } = await actionCommand(client, session, 'prepare', { selection });
  assert.equal(ticket, undefined);
  assert.deepEqual(preview.blockers.map((blocker) => blocker.ids), [[action]]);
  assert.doesNotMatch(JSON.stringify(preview), /private-param|nameHashes/);
  assert.equal(calls.filter((call) => call.PageSize).length, 2);
  assert.ok(calls.every((call) => !call.UpdatedItems?.length));
});
