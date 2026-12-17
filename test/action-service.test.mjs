import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { actionCommand } from '../action-service.mjs';
import { refresh } from '../cache.mjs';
import { Problem, SyncStopped } from '../quicker.mjs';

const action = randomUUID(), second = randomUUID(), other = randomUUID();
const page = randomUUID(), panel = randomUUID();
const key = (id) => '1:' + id;
const confirmed = (ticket, count = 1) => ({ ticket, confirmed: true, count });

// 模拟远端目录和本地缓存分别存放。只在 refresh 后才能看到写入，避免原地改动掩盖漏读。
async function fixture({ placements = true, selected = [action] } = {}) {
  const server = { generation: randomUUID(), baseline: 100, items: new Map(), panels: new Map(),
    referenceIndex: new Map(), sceneNames: new Map() };
  const events = [], writes = [], deletions = [];
  const session = {};
  function put(type, id, title, body) {
    const row = { type, id, title, data: JSON.stringify(body), revision: 4, sync: { ItemMetadata: '{}' } };
    if (type === 14) server.panels.set(id, { ...row, logicalId: 'panel:editor.exe' });
    else server.items.set(type + ':' + id, row);
  }
  for (const [id, name] of [[action, '目标'], [second, '第二项'], [other, '其他动作']]) {
    put(1, id, name, { Id: id, OperationType: 'Input.SendText', OperationPayload: 'private-action' });
  }
  if (placements) {
    put(11, page, '常用页', { ActionRecords: [action, other, action, second], ValidForMachines: 'private-device' });
    put(14, panel, '面板', { SceneExe: 'editor.exe', SchemaVersion: 2, Custom: 'private-panel',
      Entries: [{ ActionId: action }, { ActionId: second }, { ActionId: other }] });
  }
  function block() {
    const id = randomUUID();
    server.referenceIndex.set(id, { id, type: 12, title: '热键设置', references: [action], nameHashes: [] });
  }
  const client = {
    async refreshCatalog() {
      events.push('refresh');
      return structuredClone(server);
    },
    async pullCatalog() {
      events.push('pull');
      return structuredClone(server);
    },
    async readItem(_, item) {
      events.push('read-' + item.type);
      return item.data;
    },
    async savePlacements(_, changes) {
      events.push('cleanup');
      writes.push(changes);
      server.baseline++;
      return changes.map(({ item, raw }) => {
        const row = item.type === 14 ? server.panels.get(item.id) : server.items.get('11:' + item.id);
        row.revision++;
        row.data = raw;
        return { id: row.id, revision: row.revision };
      });
    },
    async deleteActions(_, targets) {
      events.push('delete');
      deletions.push(targets.map((row) => row.id));
      server.baseline++;
      return targets.map(({ id, revision }) => {
        server.items.delete(key(id));
        return { id, revision: revision + 1 };
      });
    },
  };
  await refresh(client, session);
  const selection = selected.map((id) => ({ id, etag: session.catalog.items.get(key(id)).etag }));
  const prepare = (rows = selection) => actionCommand(client, session, 'prepare', { selection: rows });
  const apply = (ticket) => actionCommand(client, session, 'apply', confirmed(ticket, selection.length));
  events.length = 0;
  return { client, session, server, events, writes, deletions, prepare, apply, block, selection };
}

test('批量删除只预览受限摘要，关联位置确认回读并重新检查依赖后才提交所选动作墓碑', async () => {
  const { prepare, apply, events, writes, deletions, server } = await fixture({ selected: [second, action] });
  const { ticket, preview } = await prepare();
  assert.ok(ticket);
  assert.deepEqual(preview.targets.map((item) => item.id), [second, action]);
  assert.equal(preview.pages[0].slots, 3);
  assert.deepEqual(preview.panels[0].ids, [action, second]);
  assert.deepEqual(preview.blockers, []);
  assert.doesNotMatch(JSON.stringify(preview), /private-|ItemMetadata|ActionRecords|etag/);
  assert.deepEqual(events, ['refresh']);
  const result = await apply(ticket);
  assert.equal(result.count, 2);
  assert.deepEqual(events.slice(1), ['refresh', 'cleanup', 'refresh', 'read-11', 'read-14', 'refresh', 'delete', 'refresh']);
  assert.equal(writes.length, 1);
  assert.deepEqual(deletions, [[second, action]]);
  assert.deepEqual(JSON.parse(server.items.get('11:' + page).data).ActionRecords, [null, other, null, null]);
  assert.deepEqual(JSON.parse(server.panels.get(panel).data).entries.map((entry) => entry.actionId), [other]);
  assert.deepEqual(result.catalog.items.map((item) => item.id), [other, page]);
  await assert.rejects(apply(ticket), { status: 409 });
  assert.equal(deletions.length, 1);
});

test('无关的动态调用不进入删除清单，确认后只清理目标的面板入口并删除目标', async () => {
  const { prepare, apply, server, writes, deletions } = await fixture();
  server.items.delete('11:' + page);
  server.items.get(key(action)).title = '灵感剪贴板';
  const sources = ['每日提醒', '时间', '超人面板', '捷径面板', '窗体_动作信息面板'].map((title, i) => {
    const id = randomUUID();
    const actionId = [{ varKey: '动作' }, { value: '$=GetAction()' }, { value: '{选中项}' },
      { value: '${目标}' }, { varKey: '动作', value: '其他动作' }][i];
    const data = JSON.stringify({ id, operationType: 'xAction', operationPayload: {
      steps: [{ stepRunnerKey: 'sys:runAction', inputParams: { actionId } }],
    } });
    const row = { type: 1, id, title, data, revision: 1, sync: { ItemMetadata: '{}' } };
    server.items.set(key(id), row);
    return structuredClone(row);
  });
  const { ticket, preview } = await prepare();
  assert.ok(ticket);
  assert.deepEqual(preview.blockers, []);
  assert.deepEqual(preview.panels.map((p) => p.ids), [[action]]);
  assert.deepEqual(preview.targets, [{ id: action, title: '灵感剪贴板' }]);
  assert.deepEqual([writes, deletions], [[], []]);
  for (const { title } of sources) assert.ok(!JSON.stringify(preview).includes(title));
  assert.equal((await apply(ticket)).count, 1);
  assert.deepEqual(writes.flat().map(({ item }) => item.id), [panel]);
  assert.deepEqual(deletions, [[action]]);
  for (const row of sources) assert.deepEqual(server.items.get(key(row.id)), row);
});

test('同一路径的外置动作在预览后、清理后或最后一次回读变化时不提交删除', async () => {
  for (const changeAt of [2, 3, 4]) {
    const { client, session, server, prepare, apply, writes, deletions } = await fixture();
    const row = server.items.get(key(action));
    const original = row.data;
    row.data = null;
    row.path = 'external-action';
    let reads = 0;
    const content = () => ++reads < changeAt ? original : original.replace('private-action', 'new-action');
    client.loadContents = async (_, rows) => rows.map(content);
    client.readItem = async (_, item) => item.id === action ? content() : item.data;
    await refresh(client, session);
    const { ticket } = await prepare([{ id: action, etag: session.catalog.items.get(key(action)).etag }]);
    await assert.rejects(apply(ticket), { status: 409 });
    assert.equal(writes.length, changeAt === 2 ? 0 : 1);
    assert.equal(deletions.length, 0);
  }
});

test('目标、关联版本或同步代际变化使预览失效，不写入清理或墓碑', async () => {
  for (const change of [
    (server) => server.items.get(key(action)).revision++,
    (server) => server.panels.get(panel).revision++,
    (server) => { server.generation = randomUUID(); },
  ]) {
    const { server, prepare, apply, writes, deletions } = await fixture();
    const { ticket } = await prepare();
    change(server);
    await assert.rejects(apply(ticket), { status: 409 });
    await assert.rejects(apply(ticket), { status: 409 });
    assert.deepEqual([writes, deletions], [[], []]);
  }
});

test('依赖存在时不发票据，预览后新增依赖也不能提交', async () => {
  const { block, prepare, apply, writes, deletions } = await fixture();
  const { ticket } = await prepare();
  block();
  await assert.rejects(apply(ticket), { status: 409 });
  const result = await prepare();
  assert.equal(result.ticket, undefined);
  assert.deepEqual(result.preview.blockers.map((row) => row.ids), [[action]]);
  assert.deepEqual([writes, deletions], [[], []]);
});

test('旧缓存缺引用索引时先完整拉取，不能遗漏仅存在于远端的设置引用', async () => {
  const { block, session, prepare, events } = await fixture();
  delete session.catalog.referenceIndex;
  block();
  const { ticket, preview } = await prepare();
  assert.equal(ticket, undefined);
  assert.deepEqual(preview.blockers.map((row) => row.type), [12]);
  assert.deepEqual(events, ['pull']);
});

test('拒绝无效选择、旧会话、未明确确认、计数不符、旧预览和过期票据', async (t) => {
  const { session, client, prepare, apply, selection, writes, deletions } = await fixture();
  for (const rows of [[], [selection[0], selection[0]], [{ id: action }], Array(51).fill(selection[0])]) {
    await assert.rejects(prepare(rows), { status: 422 });
  }
  const first = await prepare();
  const { ticket } = await prepare();
  await assert.rejects(apply(first.ticket), { status: 409 });
  await assert.rejects(actionCommand(client, { ...session }, 'apply', confirmed(ticket)), { status: 409 });
  await assert.rejects(actionCommand(client, session, 'apply', { ticket, count: 1 }), { status: 409 });
  await assert.rejects(actionCommand(client, session, 'apply', confirmed(ticket, 2)), { status: 409 });
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 180001);
  await assert.rejects(apply(ticket), { status: 409 });
  assert.deepEqual([writes, deletions], [[], []]);
});

test('关联写入异常、回执不符、回读不符或清理后新增依赖时停止，不删除动作', async () => {
  for (const failure of ['upload', 'receipt', 'content', 'dependency', 'target']) {
    const { client, server, block, prepare, apply, deletions } = await fixture();
    const save = client.savePlacements;
    client.savePlacements = async (...args) => {
      if (failure === 'upload') throw new Problem(502, '模拟失败');
      const receipts = await save(...args);
      if (failure === 'receipt') receipts[0].revision++;
      if (failure === 'content') server.panels.get(panel).data = '{}';
      if (failure === 'dependency') block();
      if (failure === 'target') server.items.get(key(action)).revision++;
      return receipts;
    };
    const { ticket } = await prepare();
    await assert.rejects(apply(ticket), { status: 409, refresh: true, message: /未提交动作删除/ });
    await assert.rejects(apply(ticket), { status: 409 });
    assert.equal(deletions.length, 0);
    assert.ok(server.items.has(key(action)));
  }
});

test('没有入口时直接提交墓碑，增量未返回删除结果则全量复核一次', async () => {
  const { client, session, events, prepare, apply, deletions } = await fixture({ placements: false });
  const incremental = client.refreshCatalog;
  client.refreshCatalog = async () => deletions.length ? session.catalog : incremental();
  const { ticket } = await prepare();
  const result = await apply(ticket);
  assert.equal(result.count, 1);
  assert.deepEqual(events, ['refresh', 'refresh', 'delete', 'pull']);
  assert.equal(session.catalog.items.has(key(action)), false);
});

test('墓碑回执不完整或复查仍存在动作时报告待核对，禁止重放', async () => {
  for (const receipts of [[], [{ id: action, revision: 5 }]]) {
    const { client, prepare, apply } = await fixture({ placements: false });
    let attempts = 0;
    client.deleteActions = async () => { attempts++; return receipts; };
    const { ticket } = await prepare();
    await assert.rejects(apply(ticket), { status: 409, refresh: true, message: /无法确认全部删除结果/ });
    await assert.rejects(apply(ticket), { status: 409 });
    assert.equal(attempts, 1);
  }
});

test('认证失效和同步停止直接向上层报告，不继续尝试删除', async () => {
  for (const error of [new Problem(401, '登录失效'), new SyncStopped(403, '同步停止')]) {
    const { client, prepare, apply, deletions } = await fixture();
    client.savePlacements = async () => { throw error; };
    const { ticket } = await prepare();
    await assert.rejects(apply(ticket), (actual) => actual === error);
    assert.equal(deletions.length, 0);
  }
});
