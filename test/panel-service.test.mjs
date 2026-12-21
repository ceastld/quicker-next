import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { test } from 'node:test';
import { refresh } from '../cache.mjs';
import { panelCommand } from '../panel-service.mjs';
import { loadScenes, managementView } from '../scenes.mjs';
import { createWebServer } from '../server.mjs';

const panelId = randomUUID(), action = randomUUID(), extra = randomUUID(), group = randomUUID();
const changes = [{ type: 'pin', ids: [action], pinned: true }];
const confirmed = (ticket) => ({ confirmed: true, ticket });
const logicalId = 'panel:editor.exe';

// 每次拉取都返回独立行，模拟桌面端在预览与确认之间发生的修改。
function fixture() {
  const remote = {
    generation: randomUUID(), actions: [action, extra], reads: [], saves: [], pulls: 0,
    row: {
      id: panelId, type: 14, revision: 4, logicalId,
      sync: { ItemMetadata: JSON.stringify({ LogicalId: logicalId }), LastUpdateDevice: 'private-device', ServerTimestamp: 42 },
      data: JSON.stringify({
        SchemaVersion: 2, SceneExe: 'Editor.exe', privateSetting: 'private-value',
        GroupDefinitions: [{ Id: group, Name: '编辑', MarkerColor: '#abcdef', ValidForMachines: 'private-machine' }],
        Entries: [{ ActionId: action, GroupId: group, IsPinned: false, Notes: 'private-note' }],
      }),
    },
  };
  const snapshot = () => ({
    generation: remote.generation, baseline: 100 + remote.row.revision,
    sceneNames: new Map(), panels: new Map([remote.row, remote.target].filter(Boolean).map((row) => [row.id, { ...row }])),
    items: new Map(remote.actions.map((id) => ['1:' + id, { id, type: 1, revision: 1, title: '测试' }])),
  });
  const client = {
    authenticate: async () => ({ accountId: 'mock', profile: { name: '测试' }, token: 'mock' }),
    refreshCatalog: async (session) => remote.lag && remote.saves.length ? session.catalog : snapshot(),
    pullCatalog: async () => { remote.pulls++; return snapshot(); },
    readItem: async (_, row) => { remote.reads.push(row.revision); return row.data; },
    savePanel: async (_, row, data) => {
      remote.saves.push({ id: row.id, revision: row.revision, data });
      remote.row.revision++;
      remote.row.data = remote.afterSave ? remote.afterSave(data) : data;
      return { id: row.id, revision: remote.row.revision };
    },
  };
  return { remote, client };
}

// 仅监听本机临时端口，不启用持久化会话或真实同步客户端。
async function localApi(t, client) {
  const server = createWebServer(client, 'http://localhost').listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  let cookie = '', sessionTag;
  return (path, input, tag = sessionTag) => new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: server.address().port, path: '/api/' + path, method: input ? 'POST' : 'GET',
      headers: { Host: 'localhost', Origin: 'http://localhost', Cookie: cookie, 'Content-Type': 'application/json',
        ...(tag ? { 'X-Quicker-Session': tag } : {}) },
    }, async (res) => {
      if (res.headers['set-cookie']) cookie = res.headers['set-cookie'][0].split(';')[0];
      if (res.headers['x-quicker-session']) sessionTag = res.headers['x-quicker-session'];
      try {
        let body = '';
        for await (const chunk of res) body += chunk;
        resolve({ status: res.statusCode, ...JSON.parse(body) });
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
    req.end(JSON.stringify(input));
  });
}

test('管理视图只增加面板版本标记，预览和保存均验证当前登录会话', async (t) => {
  const { client, remote } = fixture();
  const api = await localApi(t, client);
  assert.equal((await api('panel/prepare', {})).status, 401);
  assert.equal((await api('login', { token: 'mock' })).status, 200);
  const catalog = await api('catalog/refresh', {});
  const normal = await api('scenes');
  const managed = await api('scenes?manage=1&version=' + catalog.scenesVersion);
  const { panelTag: tag, ...scene } = managed.scenes[0];
  assert.ok(tag);
  assert.deepEqual(scene, normal.scenes[0]);
  assert.deepEqual(await api('scenes'), normal);
  assert.doesNotMatch(JSON.stringify([catalog, managed]), /private-|ItemMetadata|SchemaVersion/);
  const input = { tag, changes };
  assert.equal((await api('panel/prepare', input, '')).status, 403);
  assert.equal((await api('panel/prepare', input, 'other-session')).status, 401);
  const { ticket, ...result } = await api('panel/prepare', input);
  assert.ok(ticket);
  assert.deepEqual(result, { status: 200, preview: {
    groups: [{ id: group, name: '编辑', markerColor: '#abcdef' }],
    entries: [{ actionId: action, groupId: group, isPinned: true }],
  } });
  assert.equal((await api('panel/apply', confirmed(ticket), '')).status, 403);
  assert.equal((await api('panel/apply', confirmed(ticket), 'other-session')).status, 401);
  assert.equal((await api('panel/apply', { ticket })).status, 409);
  assert.equal(remote.saves.length, 0);
  const saved = await api('panel/apply', { ...confirmed(ticket), version: catalog.version });
  assert.equal(saved.status, 200);
  assert.notEqual(saved.tag, tag);
  assert.notEqual(saved.catalog.scenesVersion, catalog.scenesVersion);
  assert.doesNotMatch(JSON.stringify(saved), /private-|ItemMetadata|SchemaVersion/);
  assert.equal((await api('scenes?version=' + catalog.scenesVersion)).status, 409);
  const updated = (await api('scenes?manage=1')).scenes[0];
  assert.equal(updated.panelTag, saved.tag);
  assert.deepEqual(updated.entries, result.preview.entries);
  assert.equal((await api('panel/apply', confirmed(ticket))).status, 409);
  assert.equal(remote.saves.length, 1);
  assert.equal(remote.saves[0].id, panelId);
  assert.equal(remote.saves[0].revision, 4);
  assert.equal(JSON.parse(remote.saves[0].data).privateSetting, 'private-value');
  assert.deepEqual(remote.reads, [4, 4, 5]);
});

async function setup() {
  const { client, remote } = fixture();
  const session = {};
  await refresh(client, session);
  const tag = session.catalog.panels.get(panelId).etag;
  const prepare = (operations = changes) => panelCommand(client, session, 'prepare', { tag, changes: operations });
  const apply = (ticket) => panelCommand(client, session, 'apply', confirmed(ticket));
  return { session, client, remote, prepare, apply };
}

async function transferSetup() {
  const { client, remote } = fixture();
  const session = {};
  remote.target = {
    ...remote.row, id: randomUUID(), logicalId: 'panel:common',
    data: JSON.stringify({ schemaVersion: 2, sceneExe: 'common', entries: [], protected: 'private-target' }),
  };
  client.savePlacements = async (_, writes) => {
    remote.saves.push(writes.map(({ item }) => item.id));
    return writes.map(({ item, raw }) => {
      const row = item.id === panelId ? remote.row : remote.target;
      row.revision++;
      if (remote.mismatch !== item.id) row.data = raw;
      return { id: row.id, revision: row.revision };
    });
  };
  await refresh(client, session);
  const tag = session.catalog.panels.get(panelId).etag;
  const targetTag = session.catalog.panels.get(remote.target.id).etag;
  const prepare = (patch) => panelCommand(client, session, 'prepare', { tag, transfer: { targetTag, ids: [action] }, ...patch });
  const apply = (ticket, owner = session) => panelCommand(client, owner, 'apply', { ...confirmed(ticket), transfer: { ids: [extra] } });
  return { remote, session, prepare, apply, tag };
}

test('跨面板预览只透露两份投影，确认票据绑定会话、入口和双方版本，同批提交后分别回读', async () => {
  const { remote, session, prepare, apply, tag } = await transferSetup();
  await assert.rejects(prepare({ changes }), { status: 422 });
  await assert.rejects(prepare({ transfer: { targetTag: tag, ids: [action] } }), { status: 422 });
  const result = await prepare();
  assert.doesNotMatch(JSON.stringify(result), /private-/);
  assert.deepEqual(result.preview.entries, []);
  assert.deepEqual(result.targetPreview.entries, [{ actionId: action, groupId: null, isPinned: false }]);
  await assert.rejects(apply(result.ticket, { ...session }), { status: 409 });
  assert.deepEqual(remote.saves, []);
  const saved = await apply(result.ticket);
  assert.equal(saved.targetTag, session.catalog.panels.get(remote.target.id).etag);
  assert.equal(saved.tag, session.catalog.panels.get(panelId).etag);
  assert.deepEqual(remote.reads, [4, 4, 4, 4, 5, 5]);
  assert.equal(JSON.parse(remote.target.data).entries[0].Notes, 'private-note');
  assert.equal(JSON.parse(remote.target.data).protected, 'private-target');
  await assert.rejects(apply(result.ticket), { status: 409 });
  assert.deepEqual(remote.saves, [[remote.target.id, panelId]]);
});

test('跨面板任一版本变化、正文变化、动作失效时拒写，任一回读不符时不重试', async () => {
  for (const update of [(r) => r.row.revision++, (r) => r.target.revision++, (r) => r.target.data += ' ', (r) => r.actions = []]) {
    const { remote, prepare, apply } = await transferSetup();
    const result = await prepare();
    update(remote);
    await assert.rejects(apply(result.ticket), { status: 409 });
    assert.equal(remote.saves.length, 0);
  }
  for (const key of ['row', 'target']) {
    const { remote, prepare, apply } = await transferSetup();
    remote.mismatch = remote[key].id;
    const result = await prepare();
    await assert.rejects(apply(result.ticket), { status: 502 });
    await assert.rejects(apply(result.ticket), { status: 409 });
    assert.equal(remote.saves.length, 1);
  }
});

test('外置面板在同版本同路径返回不同正文时不覆盖', async () => {
  const { client, remote } = fixture();
  const session = {};
  let body = remote.row.data;
  remote.row.data = null;
  remote.row.path = 'same-content-path';
  client.readItem = async () => body;
  await refresh(client, session);
  const tag = session.catalog.panels.get(panelId).etag;
  const { ticket } = await panelCommand(client, session, 'prepare', { tag, changes });
  body = body.replace('private-value', 'new-value');
  await assert.rejects(panelCommand(client, session, 'apply', confirmed(ticket)), { status: 409 });
  assert.equal(remote.saves.length, 0);
});

test('确认票据仅在原会话内生效，重新预览替换旧票据，三分钟后失效', async (t) => {
  const { client, session, remote, prepare, apply } = await setup();
  const first = await prepare();
  await assert.rejects(panelCommand(client, { ...session }, 'apply', confirmed(first.ticket)), { status: 409 });
  const second = await prepare();
  await assert.rejects(apply(first.ticket), { status: 409 });
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 180001);
  await assert.rejects(apply(second.ticket), { status: 409 });
  assert.equal(remote.saves.length, 0);
});

test('确认前面板版本或代际发生变化时拒绝写入，失败票据也不能重放', async () => {
  for (const update of [(remote) => remote.row.revision++, (remote) => { remote.generation = randomUUID(); }]) {
    const { prepare, apply, remote } = await setup();
    const { ticket } = await prepare();
    update(remote);
    await assert.rejects(apply(ticket), { status: 409, refresh: true });
    await assert.rejects(apply(ticket), { status: 409 });
    assert.equal(remote.saves.length, 0);
  }
});

test('预览和确认两阶段都拒绝添加不存在的动作', async () => {
  const { prepare, apply, remote } = await setup();
  await assert.rejects(prepare([{ type: 'add', ids: [randomUUID()] }]), { status: 409, refresh: true });
  const { ticket } = await prepare([{ type: 'add', ids: [extra] }]);
  remote.actions = [action];
  await assert.rejects(apply(ticket), { status: 409, refresh: true });
  assert.equal(remote.saves.length, 0);
});

test('确认只提交预览过的移除操作，清空入口保留动作目录和面板分组', async () => {
  const { client, session, remote, prepare } = await setup();
  const { ticket, preview } = await prepare([{ type: 'remove', ids: [action] }]);
  assert.deepEqual(preview.entries, []);
  assert.deepEqual(preview.groups.map((entry) => entry.id), [group]);
  const saved = await panelCommand(client, session, 'apply', { ...confirmed(ticket), changes });
  assert.deepEqual(saved.catalog.items.map((entry) => entry.id), [action, extra]);
  assert.deepEqual(JSON.parse(remote.saves[0].data).entries, []);
  assert.deepEqual((await loadScenes(client, session)).scenes[0].entries, []);
});

test('保存后增量未回送本设备改动时全拉一次并复读正文，不重复写入', async () => {
  const { prepare, apply, remote } = await setup();
  remote.lag = true;
  await apply((await prepare()).ticket);
  assert.equal(remote.pulls, 1);
  assert.equal(remote.saves.length, 1);
  assert.deepEqual(remote.reads, [4, 4, 5]);
});

test('旧缓存缺少同步信息先全拉补齐，远端同步信息缺失则拒绝更新', async () => {
  const { session, remote, prepare, apply } = await setup();
  delete session.catalog.panels.get(panelId).sync;
  const { ticket } = await prepare();
  assert.equal(remote.pulls, 1);
  remote.row.sync = null;
  await assert.rejects(apply(ticket), { status: 409 });
  assert.equal(remote.saves.length, 0);
});

test('回执版本正确但复读的入口或所属场景不同，报告无法确认且不自动重试', async () => {
  for (const mismatch of ['entries', 'scene']) {
    const { prepare, apply, remote } = await setup();
    remote.afterSave = (data) => mismatch === 'entries' ? remote.row.data
      : JSON.stringify({ ...JSON.parse(data), SceneExe: 'other.exe' });
    const { ticket } = await prepare();
    await assert.rejects(apply(ticket), { status: 502, message: /无法确认/ });
    await assert.rejects(apply(ticket), { status: 409 });
    assert.deepEqual(remote.reads, [4, 4, 5]);
    assert.equal(remote.saves.length, 1);
  }
});

test('旧版面板、缺失场景键或正文与元数据不匹配的面板只读', async () => {
  for (const patch of [{ SchemaVersion: 1 }, { SceneExe: undefined }, { SceneExe: 'other.exe' }]) {
    const { client, remote } = fixture();
    remote.row.data = JSON.stringify({ ...JSON.parse(remote.row.data), ...patch });
    const session = {};
    await refresh(client, session);
    const scenes = managementView(await loadScenes(client, session)).scenes;
    assert.equal(scenes[0]?.panelTag, undefined);
    const tag = session.catalog.panels.get(panelId).etag;
    await assert.rejects(panelCommand(client, session, 'prepare', { tag, changes }),
      (error) => [409, 422].includes(error.status));
    assert.equal(remote.saves.length, 0);
  }
});
