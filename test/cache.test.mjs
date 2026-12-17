import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWebServer } from '../server.mjs';
import { createQuickerClient } from '../quicker.mjs';
import { openVault } from '../vault.mjs';
import { actionId, flowId, generation } from '../fixtures/quicker.mjs';
import { cacheFixture } from '../fixtures/cache.mjs';

const key = '1:' + actionId;
const credentials = { username: 'demo@example.invalid', password: 'test-password' };
const refresh = '/api/catalog/refresh';
const item = '/api/item?key=' + key;

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'quicker-cache-'));
  const { state, fetcher, legacy } = cacheFixture();
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  let server, cookie, tag;
  const close = () => new Promise((resolve) => server.close(resolve));
  t.after(async () => {
    if (server?.listening) await close();
    await rm(dir, { recursive: true, force: true });
  });
  async function restart() {
    if (server) await close();
    const vault = await openVault(dir, origin);
    server = createWebServer(createQuickerClient({ fetcher, deviceId: generation }), origin, { vault });
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  }
  await restart();

  async function request(path, body, options = {}) {
    const response = await fetch(origin + path, {
      method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
      headers: { Origin: origin, 'Content-Type': 'application/json',
        Cookie: options.cookie ?? cookie ?? '', ...options.headers },
    });
    const raw = await response.text();
    const data = response.headers.get('Content-Type')?.includes('json') ? JSON.parse(raw) : raw;
    return { status: response.status, data, headers: response.headers, bytes: Buffer.byteLength(raw) };
  }
  async function login(remember = true, login = credentials) {
    const result = await request('/api/login', { ...login, remember }, { cookie: '' });
    assert.equal(result.status, 200);
    const set = result.headers.get('Set-Cookie');
    cookie = set.split(';')[0];
    tag = result.headers.get('X-Quicker-Session');
    assert.ok(tag && !cookie.includes(tag));
    return { cookie, tag, set };
  }
  const count = (name) => state.calls.filter((path) => path === name).length;
  return { dir, restart, request, login, count, state, legacy };
}

test('保持登录跨进程恢复，按基线校准，不重拉目录、动作或场景正文', async (t) => {
  const { dir, restart, request, login, count, state } = await setup(t);
  state.expiry = Date.now() + 120 * 86400_000;
  const { cookie, tag, set } = await login();
  const maxAge = Number(/Max-Age=(\d+)/.exec(set)[1]);
  assert.ok(maxAge > 90 * 86400 - 10 && maxAge <= 90 * 86400);
  const first = await request(refresh, { auto: true });
  const version = first.data.version;
  assert.equal(first.data.items.length, 2);
  assert.equal((await request('/api/scenes')).data.scenes[0].groups[0].name, '工具 1');
  const initial = await request(item);
  assert.match(initial.data.content, /缓存内容 1/);
  for (const file of await readdir(dir)) {
    const bytes = await readFile(join(dir, file));
    for (const value of [credentials.username, credentials.password, 'private-upstream-token', cookie.split('=')[1], '缓存内容']) {
      assert.equal(bytes.includes(value), false);
    }
  }
  await restart();
  const session = await request('/api/session');
  assert.equal(session.headers.get('X-Quicker-Session'), tag);
  assert.equal(session.data.user.name, '模拟账号');
  const catalog = await request('/api/catalog');
  assert.equal(catalog.data.version, version);
  assert.deepEqual((await request(item)).data, initial.data);
  assert.equal((await request('/api/scenes')).data.scenes.length, 1);
  assert.equal(count('authenticate2'), 1);
  assert.equal(count('Pull'), 1);
  assert.equal(count('Sync'), 2);
  assert.equal(count('LoadItemContents'), 2);
  assert.equal((await request('/api/logout', {})).status, 200);
  await restart();
  assert.equal((await request('/api/session')).data.user, null);
  assert.equal((await request(item)).status, 401);
  assert.deepEqual(await readdir(dir), []);
});

test('保持登录尊重上游到期时间，未提供有效期时仍只保留八小时', async t => {
  const { login, request, state } = await setup(t);
  for (const days of [40, 0]) {
    state.expiry = days ? Date.now() + days * 86400_000 : null;
    const { set } = await login();
    const maxAge = Number(/Max-Age=(\d+)/.exec(set)[1]);
    const expected = days ? days * 86400 : 8 * 3600;
    assert.ok(maxAge > expected - 10 && maxAge <= expected);
    assert.equal((await request('/api/logout', {})).status, 200);
  }
});

test('取消保持登录不写盘，短期授权有上限，旧标签不会看到其他会话或清除新 Cookie', async (t) => {
  const { dir, restart, request, login, state } = await setup(t);
  const old = await login(false);
  assert.doesNotMatch(old.set, /Max-Age=/);
  await request(refresh, {});
  assert.deepEqual(await readdir(dir), []);
  await restart();
  assert.equal((await request('/api/session')).data.user, null);
  state.expiry = Date.now() + 180_000;
  const signed = await login(true, { token: 'one-shot' });
  assert.ok(Number(/Max-Age=(\d+)/.exec(signed.set)[1]) <= 180);
  await request(refresh, {});
  const stale = await request('/api/logout', {}, { headers: { 'X-Quicker-Session': old.tag } });
  assert.equal(stale.status, 401);
  assert.equal(stale.headers.get('Set-Cookie'), null);
  assert.equal((await request(item + '&session=' + old.tag)).status, 401);
  assert.equal((await request(item)).status, 200);
  await restart();
  state.reject = true;
  assert.equal((await request('/api/catalog')).status, 401);
  assert.deepEqual(await readdir(dir), []);
  assert.equal((await request(item)).status, 401);
});

test('同一浏览器多个标签合并检查与正文读取，只返回改变和删除的条目，失效旧链接', async (t) => {
  const { request, login, state, count } = await setup(t);
  await login();
  const { data: first } = await request(refresh, {});
  const action = first.items.find((i) => i.key === key);
  const getOld = item + '&etag=' + action.etag;
  const checks = await Promise.all(Array.from({ length: 5 }, () => request(refresh, { auto: true, version: first.version })));
  assert.ok(checks.every((r) => r.data.unchanged && !r.data.items));
  assert.equal(count('Pull'), 1);
  assert.equal(count('Sync'), 1);
  assert.equal(count('CheckForUpdates'), 0);
  await Promise.all([request(getOld), request(item + '&download=1'), request(getOld)]);
  assert.equal(count('LoadItemContents'), 1);
  const checked = await request(refresh, { version: first.version, auto: true, reconnect: true });
  assert.equal(checked.data.unchanged, true);
  assert.equal(count('CheckForUpdates'), 1);
  state.changes.push(state.action(2), { ItemType: 1, ItemId: flowId, IsDeleted: true });
  const result = await request(refresh, { version: first.version, auto: true, reconnect: true });
  assert.equal(result.data.items, undefined);
  assert.deepEqual(result.data.changes.map((row) => row.revision), [2]);
  assert.deepEqual(result.data.removed, ['1:' + flowId]);
  assert.equal(result.data.scenesVersion, first.scenesVersion);
  assert.equal((await request(getOld)).status, 409);
  assert.match((await request(item)).data.content, /缓存内容 2/);
  assert.equal(count('LoadItemContents'), 2);
  assert.equal(count('Pull'), 1);
  state.changes.push(state.panel(2));
  const next = (await request(refresh, { version: result.data.version })).data;
  assert.notEqual(next.scenesVersion, first.scenesVersion);
  assert.deepEqual(next.changes, []);
  assert.equal((await request('/api/scenes?version=' + first.scenesVersion)).status, 409);
  assert.equal((await request('/api/scenes')).data.scenes[0].groups[0].name, '工具 2');
  assert.equal((await request(refresh, { version: first.version, auto: true })).data.items.length, 1);
});

test('临时失败保留快照，停用撤销目录，服务重启不复活被撤销的缓存', async (t) => {
  const { restart, request, login, state } = await setup(t);
  await login();
  const { data } = await request(refresh, {});
  state.fail = true;
  assert.equal((await request(refresh, {})).status, 502);
  assert.equal((await request('/api/catalog')).data.version, data.version);
  state.fail = false;
  state.stop = { StopCode: 'DEVICE_DISABLED', StopOnThisDevice: true };
  assert.equal((await request(refresh, {})).data.clearCatalog, true);
  await restart();
  assert.equal((await request('/api/session')).data.syncedAt, null);
  assert.equal((await request(item)).status, 404);
  state.stop = { ForceSignOut: true };
  assert.equal((await request(refresh, {})).status, 401);
  await restart();
  assert.equal((await request('/api/session')).data.user, null);
});

test('发布预览及首次提交核验原动作的版本，源动作变化时不向分享端写入', async (t) => {
  const { request, login, state, legacy } = await setup(t);
  await login();
  const { data: first } = await request(refresh, {});
  const etag = first.items.find((item) => item.key === key).etag;
  state.changes.push(state.action(2));
  assert.equal((await request('/api/publish/prepare', { key, etag })).status, 409);
  const draft = await request('/api/publish/prepare', { key });
  assert.equal(draft.status, 200);
  state.changes.push(state.action(3));
  assert.equal((await request('/api/publish/submit', { draftId: draft.data.draftId, title: '旧动作' })).status, 409);
  assert.equal(legacy.seen.filter((call) => call.path.endsWith('shared-action-releases')).length, 0);
});

test('静态资源可重验证，账号响应禁止 HTTP 缓存，摘要支持压缩', async (t) => {
  const { request, login, state, count } = await setup(t);
  const js = await request('/app.js');
  assert.equal(js.status, 200);
  assert.equal(js.headers.get('Content-Encoding'), 'gzip');
  assert.equal((await request('/app.js', undefined, { headers: { 'If-None-Match': js.headers.get('ETag') } })).status, 304);
  await login();
  assert.equal((await request('/api/session')).headers.get('Cache-Control'), 'no-store');
  state.items = Array.from({ length: 1000 }, () => ({ ...state.action(1), ItemId: randomUUID() }));
  const full = await request(refresh, {});
  assert.equal(count('Pull'), 10);
  assert.equal(full.headers.get('Content-Encoding'), 'gzip');
  assert.equal(full.data.items.length, 1000);
  const options = { auto: true, reconnect: true, version: full.data.version };
  const checked = await request(refresh, options);
  assert.equal(checked.data.unchanged, true);
  assert.ok(checked.bytes < 250);
  state.changes.push({ ...state.items[0], BaseRevision: 2 });
  const changed = await request(refresh, options);
  assert.equal(changed.data.changes.length, 1);
  assert.ok(changed.bytes < full.bytes / 100);
  assert.equal(count('CheckForUpdates'), 2);
  assert.equal(count('Pull'), 10);
});

test('同一账号不同会话的外置正文和本地缓存互相隔离', async (t) => {
  const { login, request, count, restart } = await setup(t);
  const first = await login();
  await request(refresh, {});
  await request(item);
  await login();
  await request(refresh, {});
  await request(item);
  assert.equal(count('LoadItemContents'), 2);
  await request('/api/logout', {});
  await restart();
  assert.equal((await request(item)).status, 401);
  assert.equal((await request(item, undefined, { cookie: first.cookie })).status, 200);
  assert.equal(count('LoadItemContents'), 2);
});
