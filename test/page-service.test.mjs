import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { refresh } from '../cache.mjs';
import { pageCommand } from '../page-service.mjs';

const id = randomUUID(), key = '11:' + id;
const action = randomUUID(), extra = randomUUID(), missing = randomUUID();
const zero = '00000000-0000-0000-0000-000000000000';
const data = { ExeFile: 'test.exe', ActionRecords: [action, zero, missing], ActionArrangeType: 0 };
const confirm = (ticket) => ({ ticket, confirmed: true });

async function setup(raw = JSON.stringify(data)) {
  const generation = randomUUID();
  const session = {};
  const remote = {
    row: { type: 11, id, revision: 4, title: '编辑', data: raw, sync: { private: 'server-only' } },
    actions: [action, extra], writes: [], pulls: 0, reads: [],
  };
  const snapshot = () => ({
    generation, baseline: 100 + remote.row.revision, sceneNames: new Map(), panels: new Map(),
    items: new Map([[key, { ...remote.row }],
      ...remote.actions.map((id) => ['1:' + id, { type: 1, id, revision: 1 }])]),
  });
  const client = {
    pullCatalog: async () => { remote.pulls++; return snapshot(); },
    refreshCatalog: async () => remote.lag && remote.writes.length ? session.catalog : snapshot(),
    readItem: async (_, row) => { remote.reads.push(row.revision); return row.data ?? remote.external; },
    savePlacements: async (_, rows) => {
      assert.equal(rows.length, 1);
      const [{ item, raw }] = rows;
      assert.equal(item, session.catalog.items.get(key));
      remote.writes.push(raw);
      remote.row.data = remote.afterSave ? remote.afterSave(raw) : raw;
      remote.row.revision++;
      return [{ id, revision: remote.row.revision }];
    },
  };
  await refresh(client, session);
  const etag = session.catalog.items.get(key).etag;
  const version = session.catalog.version;
  const prepare = (patch = {}) => pageCommand(client, session, 'prepare',
    { key, etag, slots: [missing, extra], positioned: true, ...patch });
  const apply = (ticket) => pageCommand(client, session, 'apply', { version, ...confirm(ticket) });
  return { client, session, remote, prepare, apply, etag };
}

test('仅向云端保存已确认的位置和排列，保留设备设置、大整数及未同步入口', async () => {
  const raw = JSON.stringify({ ...data, ValidForMachines: 'private', Extra: 0 })
    .replace('"Extra":0', '"Extra":9223372036854775807');
  const { remote, prepare, apply, etag } = await setup(raw);
  const { ticket, preview } = await prepare({ positioned: false, slots: [missing, null, extra],
    raw: '{}', ExeFile: 'other.exe', ValidForMachines: 'client' });
  assert.deepEqual(preview, {
    before: 2, after: 2, wasPositioned: true, positioned: false,
    changes: [{ index: 0, from: action, to: missing }, { index: 1, from: null, to: extra },
      { index: 2, from: missing, to: null }],
  });
  assert.equal(remote.writes.length, 0);
  const result = await apply(ticket);
  assert.equal(result.entry.key, key);
  assert.equal(result.entry.revision, 5);
  assert.notEqual(result.entry.etag, etag);
  assert.deepEqual(result.catalog.changes, [result.entry]);
  assert.doesNotMatch(JSON.stringify(result), /server-only|private|Extra|ActionRecords/);
  assert.deepEqual(remote.reads, [4, 4, 5]);
  const [saved] = remote.writes;
  assert.match(saved, /"Extra":9223372036854775807/);
  assert.deepEqual(JSON.parse(saved), { ...JSON.parse(raw), ActionRecords: [missing, extra], ActionArrangeType: 1 });
  await assert.rejects(apply(ticket), { status: 409 });
  assert.equal(remote.writes.length, 1);
});

test('跟随排列只比较可见位置，切换到固定位置保留现有字段拼写和空 GUID', async () => {
  const { prepare, apply, remote } = await setup(JSON.stringify({ actionRecords: data.ActionRecords, arrangeType: 'Followed' }));
  await assert.rejects(prepare({ positioned: false, slots: [action, missing] }), { status: 422 });
  const { ticket } = await prepare({ slots: [action, null, missing] });
  await apply(ticket);
  assert.deepEqual(JSON.parse(remote.writes[0]), { actionRecords: data.ActionRecords, arrangeType: 'Positioned' });
});

test('未知动作无法新增或复制，确认时再次检查动作目录', async () => {
  const { prepare, apply, remote } = await setup();
  await assert.rejects(prepare({ slots: [randomUUID()] }), { status: 409 });
  await assert.rejects(prepare({ slots: [missing, missing] }), { status: 409 });
  const { ticket } = await prepare();
  remote.actions = [action];
  await assert.rejects(apply(ticket), { status: 409 });
  assert.equal(remote.writes.length, 0);
});

test('拒绝别名、歧义排列、异常位置和缺失版本，不提交未经预览的内容', async () => {
  for (const patch of [
    { AliasOfProfile: randomUUID() }, { AliasOfProfile: zero, AliasOfPageId: randomUUID() },
    { actionRecords: [] }, { ArrangeType: 1 }, { ActionArrangeType: 3 }, { ActionArrangeType: { rawJSON: '1' } },
    { ActionRecords: [{}] }, { ActionRecords: 'invalid' },
  ]) {
    const { prepare } = await setup(JSON.stringify({ ...data, ...patch }));
    await assert.rejects(prepare(), { status: 422 });
  }
  const { prepare, remote } = await setup();
  for (const patch of [{ slots: ['bad'] }, { slots: Array(10001).fill(null) }, { positioned: 1 }]) {
    await assert.rejects(prepare(patch), { status: 422 });
  }
  for (const etag of [undefined, '', 'old']) await assert.rejects(prepare({ etag }), { status: 409 });
  assert.equal(remote.writes.length, 0);
});

test('预览后版本变化或外置正文与预览不一致时拒绝提交', async () => {
  for (const external of [false, true]) {
    const { client, remote, session } = await setup();
    if (external) {
      remote.external = remote.row.data;
      remote.row.data = null;
      remote.row.path = 'mock-page';
      await refresh(client, session);
    }
    const etag = session.catalog.items.get(key).etag;
    const { ticket } = await pageCommand(client, session, 'prepare', { key, etag, slots: [], positioned: true });
    if (external) remote.external = JSON.stringify({ ...data, ActionRecords: [extra] });
    else remote.row.revision++;
    await assert.rejects(pageCommand(client, session, 'apply', confirm(ticket)), { status: 409, refresh: true });
    assert.equal(remote.writes.length, 0);
  }
});

test('确认票据绑定会话和过期时间，必须明确确认', async (t) => {
  const { client, session, remote, prepare, apply } = await setup();
  const { ticket } = await prepare();
  await assert.rejects(pageCommand(client, { ...session }, 'apply', confirm(ticket)), { status: 409 });
  await assert.rejects(pageCommand(client, session, 'apply', { ticket }), { status: 409 });
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 180001);
  await assert.rejects(apply(ticket), { status: 409 });
  assert.equal(remote.writes.length, 0);
});

test('旧缓存缺同步字段时补拉，增量未回送时全拉核验，不重复上传', async () => {
  const { session, remote, prepare, apply } = await setup();
  delete session.catalog.items.get(key).sync;
  remote.lag = true;
  const { ticket } = await prepare({ slots: [] });
  await apply(ticket);
  assert.equal(remote.pulls, 2);
  assert.deepEqual(JSON.parse(remote.writes[0]).ActionRecords, []);
  assert.equal(remote.writes.length, 1);
});

test('复读内容不符则报告无法确认，不重放上传', async () => {
  const { remote, prepare, apply } = await setup();
  remote.afterSave = () => JSON.stringify(data);
  const { ticket } = await prepare();
  await assert.rejects(apply(ticket), { status: 502 });
  await assert.rejects(apply(ticket), { status: 409 });
  assert.equal(remote.writes.length, 1);
});
