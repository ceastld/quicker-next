import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createQuickerClient, SyncStopped } from '../quicker.mjs';

const generation = randomUUID();
const next = randomUUID();
const deviceId = randomUUID();
const action = randomUUID();
const page = randomUUID();
const panel = randomUUID();
const exe = randomUUID();
const key = '1:' + action;
const row = (ItemType, ItemId, BaseRevision = 1, changes = {}) => ({
  ItemType, ItemId, BaseRevision, ItemData: '{}', ...changes,
});
const settings = row(12, exe, 1, { ItemMetadata: '{"logicalId":"exe:app.exe","title":"应用"}' });
const entry = row(1, action, 1, { ItemData: null, ItemDataPath: 'path1' });
const group = row(14, panel, 1, { ItemMetadata: '{"logicalId":"panel:app.exe"}' });
const initial = { StoreGenerationId: generation, HasMore: false, ServerTimestamp: 100,
  Items: [entry, row(11, page), settings, group] };
const delta = (ServerTimestamp, extra) => ({ StoreGenerationId: generation, ServerTimestamp, ...extra });

function fixture(...responses) {
  const calls = [];
  async function fetcher(url, options) {
    const path = new URL(url).pathname;
    calls.push({ path, input: JSON.parse(options.body) });
    const reply = responses.shift();
    if (typeof reply === 'number') return Response.json({}, { status: reply });
    return Response.json({ IsSuccess: true, Data: reply });
  }
  const client = createQuickerClient({ fetcher, deviceId });
  const session = { token: 'test', isPro: true };
  const pull = () => client.pullCatalog(session);
  const refresh = (force = false) => client.refreshCatalog(session, { force });
  const paths = () => calls.map(({ path }) => path);
  return { session, calls, paths, refresh, pull };
}

test('首次分页只在本次拉取内使用 ContinueToken，再从首个有效页的服务端时间补拉', async () => {
  const { calls, paths, refresh } = fixture(
    delta(88, { Stop: { StopCode: 'STORE_GENERATION_CHANGED' } }),
    { ...initial, HasMore: true, ContinueToken: 93 },
    delta(190, { HasMore: false, ContinueToken: 107, Items: [] }),
    delta(200, { Server2PcItems: [row(1, action, 2), row(11, page, 2, { IsDeleted: true })] }),
  );
  const catalog = await refresh();
  assert.deepEqual(paths(), ['/api/Sync/Pull', '/api/Sync/Pull', '/api/Sync/Pull', '/api/Sync/Sync']);
  assert.deepEqual(calls.slice(0, 3).map(({ input }) => [input.ClientStoreGenerationId, input.ContinueToken]),
    [[null, null], [generation, null], [generation, 93]]);
  const { DeviceInfo, LocalTimeUtc, ...request } = calls[3].input;
  assert.equal(DeviceInfo.deviceId, deviceId);
  assert.ok(Date.parse(LocalTimeUtc));
  assert.deepEqual(request, { IsProNow: true, ClientStoreGenerationId: generation, IsFirstSync: false,
    BaselineTimestamp: 100, UpdatedItems: [], LocalItemsSinceBaseline: [] });
  assert.equal(catalog.baseline, 200);
  assert.equal(catalog.rebuilt, false);
  assert.deepEqual([...catalog.items.keys()], [key]);
  assert.equal(catalog.items.get(key).revision, 2);
  assert.equal(catalog.panels.get(panel).type, 14);
  assert.equal(catalog.sceneNameKeys.get(exe), 'app.exe');
});

test('轻量轮询不推进水位，强制核验直接发只读同步，兼容无代际轮询与空下行', async () => {
  const { pull, session, refresh, calls, paths } = fixture(
    { ...initial, Items: null }, delta(110, { Server2PcItems: null }),
    { hasUpdates: false, serverTimestamp: 300 }, delta(310),
  );
  session.catalog = await pull();
  const checked = await refresh();
  assert.deepEqual(calls[2].input, { BaselineTimestamp: 110, ClientStoreGenerationId: generation });
  assert.equal(checked.baseline, 110);
  assert.equal(checked.items, session.catalog.items);
  assert.equal(checked.syncedAt, session.catalog.syncedAt);
  session.catalog = checked;
  const verified = await refresh(true);
  assert.equal(verified.baseline, 310);
  assert.equal(calls[3].input.BaselineTimestamp, 110);
  assert.deepEqual(paths().slice(2), ['/api/Sync/CheckForUpdates', '/api/Sync/Sync']);
});

test('增量按版本与路径复用对象，分别处理场景、设置、动作页和无类型墓碑', async () => {
  const { session, calls, pull, refresh } = fixture(
    initial, delta(110), delta(120, { HasUpdates: true }),
    delta(130, { Server2PcItems: [
      entry, group, row(12, exe, 2, { ItemMetadata: '{"logicalId":"exe:new","title":"新应用"}' }),
      row(11, page, 2, { IsDeleted: true }), row(13, randomUUID()),
    ] }),
    delta(140, { Server2PcItems: [
      { ...entry, ItemDataPath: 'path2' }, { ItemId: panel, IsDeleted: true }, row(12, exe, 3, { IsDeleted: true }),
    ] }),
  );
  const first = session.catalog = await pull();
  const second = session.catalog = await refresh();
  assert.equal(calls[3].input.BaselineTimestamp, 110);
  assert.notEqual(second.items, first.items);
  assert.equal(second.items.get(key), first.items.get(key));
  assert.equal(second.panels.get(panel), first.panels.get(panel));
  assert.deepEqual([...first.sceneNames], [['app.exe', '应用']]);
  assert.deepEqual([...second.sceneNames], [['new', '新应用']]);
  assert.equal(first.items.size, 2);
  assert.equal(second.items.size, 1);
  const third = await refresh(true);
  assert.notEqual(third.items.get(key), second.items.get(key));
  assert.equal(second.items.get(key).path, 'path1');
  assert.equal(third.items.get(key).path, 'path2');
  assert.deepEqual([third.panels.size, third.sceneNames.size, third.sceneNameKeys.size], [0, 0, 0]);
});

test('检查发现换代或基线失效后，以新代际从零重建，后续不重复重建标记', async () => {
  for (const reset of [
    { StoreGenerationId: next, HasUpdates: false },
    { StoreGenerationId: next, Stop: { StopCode: 'STORE_GENERATION_CHANGED' } },
    { StoreGenerationId: generation, Stop: { StopCode: 'BASELINE_EXPIRED' } },
    { StoreGenerationId: generation, EarliestSafeBaselineTimestamp: 111, HasUpdates: false },
  ]) {
    const gen = reset.StoreGenerationId;
    const { session, calls, pull, refresh } = fixture(
      initial, delta(110), reset, { ...initial, StoreGenerationId: gen, Items: [entry] },
      { StoreGenerationId: gen, ServerTimestamp: 201 }, { StoreGenerationId: gen, HasUpdates: false },
    );
    const old = session.catalog = await pull();
    const fresh = session.catalog = await refresh();
    assert.equal(calls[3].path, '/api/Sync/Pull');
    assert.equal(calls[3].input.ClientStoreGenerationId, gen);
    assert.equal(calls[3].input.ContinueToken, null);
    assert.equal(fresh.rebuilt, true);
    assert.equal(fresh.panels.size, 0);
    assert.notEqual(fresh.items.get(key), old.items.get(key));
    assert.equal((await refresh()).rebuilt, false);
  }
});

test('中途重建只允许一次，失败时上层可识别 SyncStopped 并清空不可用缓存', async () => {
  for (const failure of [503, { StoreGenerationId: generation, HasMore: false }, { Stop: { StopCode: 'BASELINE_EXPIRED' } }]) {
    const { session, pull, refresh, paths } = fixture(initial, delta(110), { StoreGenerationId: next }, failure);
    session.catalog = await pull();
    await assert.rejects(refresh(true), SyncStopped);
    assert.deepEqual(paths().slice(2), ['/api/Sync/Sync', '/api/Sync/Pull']);
  }
});

test('分页中途换代丢弃前代页面和游标，重复游标不能被当成末页', async () => {
  const start = { ...initial, HasMore: true, ContinueToken: 42 };
  const { pull, calls } = fixture(start, { ...initial, StoreGenerationId: next },
    { StoreGenerationId: next, HasMore: false, ServerTimestamp: 300 },
    { StoreGenerationId: next, ServerTimestamp: 310 });
  const result = await pull();
  assert.equal(result.items.size, 0);
  assert.equal(result.panels.size, 0);
  assert.equal(result.generation, next);
  assert.equal(calls[2].input.ContinueToken, null);
  assert.equal(calls[3].input.BaselineTimestamp, 300);
  await assert.rejects(fixture(start, start).pull(), { status: 502 });
});

test('停用或强制退出优先于重建，禁止拿新代际继续请求', async () => {
  for (const [flag, status] of [['StopOnThisDevice', 403], ['ForceSignOut', 401]]) {
    const { session, pull, refresh, calls } = fixture(initial, delta(110),
      { StoreGenerationId: next, Stop: { StopCode: 'STORE_GENERATION_CHANGED', [flag]: true } });
    session.catalog = await pull();
    await assert.rejects(refresh(), { status });
    assert.equal(calls.length, 3);
  }
});

test('冲突、意外上传回执、无效水位、截断及损坏差量不改动当前快照', async () => {
  for (const invalid of [
    { HasConflicts: true }, { ConflictItems: [entry] }, { Pc2ServerResults: [{}] }, { ServerTimestamp: 109 },
    { ContinueToken: 'more' }, { Server2PcItems: {} }, { Server2PcItems: [
      row(1, action, 2, { IsDeleted: true }), row(12, exe, 2, { IsDeleted: true }), row(3, 'invalid'),
    ] },
  ]) {
    const { session, pull, refresh } = fixture(initial, delta(110), delta(120, invalid));
    const old = session.catalog = await pull();
    await assert.rejects(refresh(true), (e) => !(e instanceof SyncStopped) && [409, 502].includes(e.status));
    assert.equal(old.items.get(key).revision, 1);
    assert.equal(old.sceneNames.size, 1);
    assert.equal(old.baseline, 110);
  }
});

test('没有 ServerTimestamp 时重复手动刷新沿用完整拉取，仍复用同代际同版本对象', async () => {
  const legacy = { ...initial, ServerTimestamp: undefined };
  const { session, pull, refresh, paths } = fixture(legacy, legacy);
  session.catalog = await pull();
  const catalog = await refresh(true);
  assert.equal(catalog.baseline, null);
  assert.equal(catalog.items.get(key), session.catalog.items.get(key));
  assert.deepEqual(paths(), ['/api/Sync/Pull', '/api/Sync/Pull']);
});
