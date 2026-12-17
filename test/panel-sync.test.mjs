import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createQuickerClient, guid, SyncStopped } from '../quicker.mjs';

const generation = randomUUID();
const deviceId = randomUUID();
const id = randomUUID();
const panel = {
  ItemId: id, ItemType: 14, BaseRevision: 5, ServerTimestamp: 92,
  ItemMetadata: '{ "LogicalId": "panel:Editor.exe", "unknown": 9223372036854775807 }',
  ReferencedItems: '[ "preserve" ]', TemplateId: randomUUID(), LastUpdateDevice: '桌面设备',
  ItemDataPath: 'external/5', ChangeToken: randomUUID(), SeqId: 42,
};
const raw = '{"sceneExe":"editor.exe","schemaVersion":2,"entries":[],"unknown":9223372036854775807}';
const success = { ItemId: id, SyncResult: 1, Revision: 6, ServerTimestamp: 121 };
const reply = {
  StoreGenerationId: generation, ServerTimestamp: 120, EarliestSafeBaselineTimestamp: 110,
  HasConflicts: false, ConflictItems: [], Pc2ServerResults: [success],
};

async function fixture(response = reply, row = panel) {
  const calls = [];
  const fetcher = async (url, { method, body, headers }) => {
    const path = new URL(url).pathname;
    const input = JSON.parse(body);
    calls.push({ path, method, input, headers });
    const ok = (Data) => Response.json({ IsSuccess: true, Data });
    if (path === '/api/Sync/Pull') {
      return ok({ StoreGenerationId: generation, ServerTimestamp: 100, HasMore: false, Items: [row] });
    }
    if (input.UpdatedItems.length === 0) return ok({ StoreGenerationId: generation, ServerTimestamp: 110 });
    if (response instanceof Error) throw response;
    if (typeof response === 'number') return Response.json({}, { status: response });
    return ok(response);
  };
  const client = createQuickerClient({ deviceId, fetcher });
  const session = { token: 'mock', isPro: true };
  const catalog = session.catalog = await client.pullCatalog(session);
  const item = catalog.panels.get(id);
  const save = () => client.savePanel(session, item, raw);
  return { calls, client, session, catalog, item, save };
}

test('仅显式保存时上传一个原版面板，保留元数据及正文原文，不消费并发下行或推进基线', async () => {
  const { calls, session, catalog, save } = await fixture({
    ...reply, Server2PcItems: [{ ItemId: id, IsDeleted: true }],
  });
  const before = structuredClone(catalog);
  assert.deepEqual(calls[1].input.UpdatedItems, []);
  assert.deepEqual(await save(), { id, revision: 6 });
  assert.equal(calls.length, 3);
  const { path, method, input, headers } = calls[2];
  assert.equal(path, '/api/Sync/Sync');
  assert.equal(method, 'POST');
  assert.equal(headers.Authorization, 'Bearer mock');
  const { DeviceInfo, LocalTimeUtc, UpdatedItems, ...rest } = input;
  assert.equal(DeviceInfo.deviceId, deviceId);
  assert.ok(Date.parse(LocalTimeUtc));
  assert.deepEqual(rest, { ClientStoreGenerationId: generation, IsProNow: true, IsFirstSync: false,
    BaselineTimestamp: 110, LocalItemsSinceBaseline: [] });
  assert.equal(UpdatedItems.length, 1);
  const { ChangeToken, LastUpdateTimeUtc, ...update } = UpdatedItems[0];
  assert.ok(guid(ChangeToken));
  assert.notEqual(ChangeToken, panel.ChangeToken);
  assert.ok(Date.parse(LastUpdateTimeUtc));
  assert.deepEqual(update, {
    ItemId: id, ItemType: 14, BaseRevision: 5, ServerTimestamp: 92,
    ItemMetadata: panel.ItemMetadata, ReferencedItems: panel.ReferencedItems, TemplateId: panel.TemplateId,
    LastUpdateDevice: panel.LastUpdateDevice, ItemData: raw, ItemDataPath: null, IsDeleted: false,
  });
  assert.equal(session.catalog, catalog);
  assert.deepEqual(catalog, before);
});

test('旧缓存缺少原始字段时拒绝上行，同代际同版本完整拉取后才能保存', async () => {
  const { calls, client, session, item, save } = await fixture({
    ...reply, Pc2ServerResults: [{ itemId: id.toUpperCase(), syncResult: 'Success', revision: 7, serverTimestamp: 121 }],
  });
  delete item.sync;
  await assert.rejects(save(), { status: 409, message: /重新拉取/ });
  assert.equal(calls.length, 2);
  session.catalog = await client.pullCatalog(session);
  const fresh = session.catalog.panels.get(id);
  assert.notEqual(item, fresh);
  await assert.rejects(save(), { status: 409 });
  assert.equal(calls.length, 4);
  assert.deepEqual(await client.savePanel(session, fresh, raw), { id, revision: 7 });
});

test('拒绝构造的条目、非面板、缺基线或代际的目录与错场景正文，均不发送请求', async () => {
  const { calls, client, session, catalog, item, save } = await fixture();
  await assert.rejects(client.savePanel(session, { ...item }, raw), { status: 409 });
  for (const invalid of [null, '[]', '{}', '{"sceneExe":"other.exe"}', '{']) {
    await assert.rejects(client.savePanel(session, item, invalid), { status: 422 });
  }
  for (const [target, key, value] of [
    [item, 'type', 11], [item, 'revision', 0], [item, 'revision', 1.5], [item, 'revision', 2 ** 31],
    [catalog, 'baseline', null], [catalog, 'baseline', -1], [catalog, 'baseline', 2 ** 53],
    [catalog, 'generation', null], [catalog, 'generation', '00000000-0000-0000-0000-000000000000'],
  ]) {
    const original = target[key];
    target[key] = value;
    await assert.rejects(save(), { status: 409 });
    target[key] = original;
  }
  catalog.panels.clear();
  await assert.rejects(save(), { status: 409 });
  assert.equal(calls.length, 2);
});

test('原始面板元数据及同步字段残缺或格式异常时保留只读目录，不猜测替代值', async () => {
  for (const changes of [
    { ItemMetadata: null }, { ItemMetadata: 'broken' }, { ItemMetadata: '{"logicalId":"exe:Editor.exe"}' },
    { ServerTimestamp: undefined }, { ServerTimestamp: 0 }, { ServerTimestamp: '1' },
    { ReferencedItems: [] }, { TemplateId: 'bad' }, { LastUpdateDevice: {} },
  ]) {
    const { item, save, calls } = await fixture(reply, { ...panel, ...changes });
    assert.equal(item.id, id);
    await assert.rejects(save(), { status: 409, message: /重新拉取/ });
    assert.equal(calls.length, 2);
  }
});

test('停用、代际变更或安全基线过期优先阻断，禁止以新代际重发', async () => {
  for (const [response, status] of [
    [{ ...reply, StoreGenerationId: randomUUID() }, 409],
    [{ ...reply, EarliestSafeBaselineTimestamp: 111 }, 409],
    [{ Stop: { StopCode: 'BASELINE_EXPIRED' } }, 409],
    [{ Stop: { StopCode: 'STORE_GENERATION_CHANGED', StopOnThisDevice: true } }, 403],
    [{ Stop: { ForceSignOut: true } }, 401], [403, 403], [401, 401],
  ]) {
    const { calls, catalog, save } = await fixture(response);
    await assert.rejects(save(), (e) => e.status === status && (status === 401 || e instanceof SyncStopped));
    assert.equal(calls.length, 3);
    assert.equal(catalog.baseline, 110);
  }
});

test('整体冲突、冲突快照、单项冲突及 HTTP 冲突均拒绝保存', async () => {
  for (const response of [
    { ...reply, HasConflicts: true }, { ...reply, ConflictItems: [panel] },
    { ...reply, Pc2ServerResults: [{ ...success, SyncResult: 2 }] }, 409,
  ]) {
    const { calls, save } = await fixture(response);
    await assert.rejects(save(), { status: 409, message: /面板版本/ });
    assert.equal(calls.length, 3);
  }
});

test('仅接受唯一同 ID、成功且升版的有效回执，断线或结果不明不重试也不改变快照', async () => {
  const invalid = [
    { StoreGenerationId: undefined }, { ServerTimestamp: 109 }, { EarliestSafeBaselineTimestamp: '111' },
    { ContinueToken: 'truncated' }, { ConflictItems: {} }, { HasConflicts: 'false' },
    { Pc2ServerResults: [] }, { Pc2ServerResults: null }, { Pc2ServerResults: [success, success] },
    ...[{ ItemId: randomUUID() }, { SyncResult: 0 }, { SyncResult: true }, { Revision: 5 },
      { Revision: 4 }, { Revision: '6' }, { Revision: 2 ** 31 }, { ServerTimestamp: 109 },
      { ServerTimestamp: undefined }].map((changes) => ({ Pc2ServerResults: [{ ...success, ...changes }] })),
  ];
  for (const response of [...invalid.map((changes) => ({ ...reply, ...changes })), new Error('timeout'), 503]) {
    const { calls, catalog, save } = await fixture(response);
    const before = structuredClone(catalog);
    await assert.rejects(save(), { status: 502, message: /无法确认/ });
    assert.deepEqual(catalog, before);
    assert.equal(calls.length, 3);
  }
});
