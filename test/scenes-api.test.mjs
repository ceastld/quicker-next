import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { test } from 'node:test';
import { createQuickerClient } from '../quicker.mjs';
import { createWebServer } from '../server.mjs';
import { loadScenes } from '../scenes.mjs';

const action = randomUUID();
const second = randomUUID();
const group = randomUUID();
const generation = randomUUID();
const deviceId = randomUUID();

function row(type, metadata, data, path) {
  return {
    ItemType: type, ItemId: randomUUID(), BaseRevision: 4, ItemMetadata: JSON.stringify(metadata),
    ItemData: JSON.stringify(data), ItemDataPath: path,
  };
}

function fixture(items) {
  const calls = [];
  const remote = new Map();
  const fetcher = async (url, options) => {
    const input = JSON.parse(options.body);
    const result = (Data) => Response.json({ IsSuccess: true, Data });
    if (url.endsWith('/authenticate2')) return result({ UserInfo: { UserId: 'test', Token: 'test' } });
    assert.equal(input.DeviceInfo.deviceId, deviceId);
    assert.equal(options.headers.Authorization, 'Bearer test');
    if (url.endsWith('/Pull')) return result({ StoreGenerationId: generation, HasMore: false, Items: items });
    assert.ok(url.endsWith('/LoadItemContents'));
    assert.equal(input.ClientStoreGenerationId, generation);
    calls.push(input.Items);
    return result({
      StoreGenerationId: remote.get('generation') ?? generation,
      Items: input.Items.map((entry) => ({ ...entry, ...remote.get(entry.ItemDataPath) })).reverse(),
    });
  };
  return { client: createQuickerClient({ fetcher, deviceId }), calls, remote };
}

async function localApi(t, client) {
  const origin = 'http://localhost';
  const server = createWebServer(client, origin).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  let cookie = '';
  return (path, body) => new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: server.address().port, path: '/api/' + path,
      method: body ? 'POST' : 'GET',
      headers: { Host: 'localhost', Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
    }, async (res) => {
      if (res.headers['set-cookie']) cookie = res.headers['set-cookie'][0].split(';')[0];
      let data = '';
      for await (const chunk of res) data += chunk;
      resolve({ status: res.statusCode, ...JSON.parse(data) });
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

test('仅登录后按需批量读面板与旧页，私有配置不进目录、详情、下载或场景响应', async (t) => {
  const panel = row(14, { LogicalId: 'PANEL:Editor.EXE' }, undefined, 'panel');
  const settings = row(12, { LogicalId: 'exe:editor.exe', Title: '编辑器' }, undefined, 'private-settings');
  const common = row(13, {}, { secret: true });
  const page = row(11, { Title: '_default' }, undefined, 'page');
  const { client, calls, remote } = fixture([panel, settings, common, page, row(1, {}, undefined, 'action')]);
  remote.set('panel', { ItemData: JSON.stringify({
    SceneExe: 'wrong.exe', schemaVersion: 2, groups: ['旧名称'],
    groupDefinitions: [{ id: group, name: '工具', markerColor: '#a08f51', validForMachines: 'private' }],
    entries: [{ actionId: action, groupId: group, group: '旧名称', isPinned: true },
      { actionId: action }, { actionId: second, group: '工具', groupId: randomUUID() }],
    CSkYkHa6XKc: [{ actionId: randomUUID() }], secret: 'private',
  }) });
  remote.set('page', { ItemData: JSON.stringify({ ExeFile: 'common', ActionRecords: [null, action, action] }) });
  const api = await localApi(t, client);
  assert.equal((await api('scenes')).status, 401);
  assert.equal((await api('login', { token: 'mock' })).status, 200);
  assert.deepEqual((await api('scenes')).scenes, []);
  assert.deepEqual((await api('catalog/refresh', {})).items.map((i) => i.type), [11, 1]);
  for (const item of [panel, settings, common]) {
    assert.equal((await api('item?download&key=' + item.ItemType + ':' + item.ItemId)).status, 404);
  }
  assert.equal(calls.length, 0);
  const result = await api('scenes');
  assert.deepEqual(result, { status: 200, skipped: 0, scenes: [
    { exe: 'editor.exe', name: '编辑器', managed: true, groups: [{ id: group, name: '工具', markerColor: '#a08f51' }],
      entries: [{ actionId: action, groupId: group, isPinned: true }, { actionId: second, groupId: null, isPinned: false }] },
    { exe: 'common', name: '公共', managed: false, groups: [{ id: page.ItemId, name: '默认', markerColor: '' }],
      entries: [{ actionId: action, groupId: page.ItemId, isPinned: false }] },
  ] });
  assert.deepEqual(await api('scenes'), result);
  assert.deepEqual(calls.map((batch) => batch.map((i) => i.ItemDataPath)), [['panel', 'page']]);
  await api('catalog/refresh', {});
  remote.set('generation', randomUUID());
  assert.equal((await api('scenes')).clearCatalog, true);
  assert.deepEqual((await api('catalog')).items, []);
});

test('保留已清空的场景，损坏或过新配置不回填旧页，兼容旧分组及 2.1.20 副本', async () => {
  const page = (exe, title, order, slots) => row(11, { title }, { exeFile: exe, listOrder: order, actionRecords: slots });
  const { client } = fixture([
    row(14, { logicalId: 'panel:_global' }, { schemaVersion: 2, groupDefinitions: [], entries: [] }),
    page('_global', '旧页', 1, [action]),
    row(14, { logicalId: 'panel:@inbox' }, { schemaVersion: 3, entries: [{ actionId: action }] }),
    page('@inbox', '过期', 2, [action]),
    row(14, {}, { sceneExe: '@_A/B', groups: [{ id: group, name: '保留' }],
      CSkYkHa6XKc: [{ actionId: action, group: '保留' }] }),
    row(14, {}, { sceneExe: 'desktop', groups: ['空组'], entries: [{ actionId: action, group: '恢复' }] }),
    page('taskbar', '末页', 2, [second, action]), page('TASKBAR', '首页', 1, [action]),
  ]);
  const session = { token: 'test' };
  session.catalog = await client.pullCatalog(session);
  const { scenes, skipped } = await loadScenes(client, session);
  assert.equal(skipped, 1);
  assert.deepEqual(scenes.map((s) => s.exe), ['_global', '@_a/b', 'desktop', 'taskbar']);
  assert.deepEqual(scenes[0].entries, []);
  assert.equal(scenes[1].entries[0].groupId, group);
  assert.deepEqual(scenes[2].groups.map((g) => g.name), ['空组', '恢复']);
  assert.equal(scenes[2].entries[0].groupId, scenes[2].groups[1].id);
  assert.deepEqual(scenes[3].groups.map((g) => g.name), ['首页', '末页']);
  assert.deepEqual(scenes[3].entries.map((e) => e.actionId), [action, second]);
});

test('外置正文需精确匹配路径和版本，未命中不向旧数据回退，可按需重试', async (t) => {
  const { client, remote, calls } = fixture([
    row(14, { logicalId: 'panel:common' }, undefined, 'panel'),
    row(11, { title: '旧页' }, { exeFile: 'common', actionRecords: [action] }),
  ]);
  remote.set('panel', { Revision: 3, ItemData: '{"entries":[]}' });
  const api = await localApi(t, client);
  await api('login', { token: 'mock' });
  await api('catalog/refresh', {});
  assert.deepEqual(await api('scenes'), { status: 200, skipped: 1, scenes: [] });
  remote.set('panel', { ItemDataPath: 'wrong', ItemData: '{"entries":[]}' });
  assert.deepEqual(await api('scenes'), { status: 200, skipped: 1, scenes: [] });
  remote.set('panel', { ItemData: '{"entries":[]}' });
  const result = await api('scenes');
  assert.equal(result.skipped, 0);
  assert.deepEqual(result.scenes[0].entries, []);
  assert.deepEqual(await api('scenes'), result);
  assert.equal(calls.length, 3);
});

test('多个批次、内联与外置场景混排时仍以首份配置为准', async () => {
  const rows = Array.from({ length: 51 }, (_, i) => row(14, { logicalId: 'panel:app' + i }, undefined, 'p' + i));
  rows.splice(1, 0, row(14, { logicalId: 'panel:app0' }, { entries: [] }));
  const { client, remote, calls } = fixture(rows);
  for (let i = 0; i < 51; i++) {
    remote.set('p' + i, { ItemData: JSON.stringify({ entries: [{ actionId: action }] }) });
  }
  const session = { token: 'test' };
  session.catalog = await client.pullCatalog(session);
  const result = await loadScenes(client, session);
  assert.equal(result.skipped, 1);
  assert.equal(result.scenes.length, 51);
  assert.ok(result.scenes.every((scene) => scene.entries[0].actionId === action));
  assert.deepEqual(calls.map((batch) => batch.length), [50, 1]);
});
