import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { createMockQuicker, actionId, programId, actionContent, generation, flowId, pageId, commandId } from '../fixtures/quicker.mjs';
import { createQuickerClient } from '../quicker.mjs';
import { createWebServer } from '../server.mjs';

const actionKey = '1:' + actionId;
const programKey = '2:' + programId;
const releasePath = '/api/v2/shared-action-releases';

async function fixture(t, viewerStage) {
  const portReservation = createServer().listen(0, '127.0.0.1');
  await once(portReservation, 'listening');
  const { port } = portReservation.address();
  await new Promise((resolve) => portReservation.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const mock = createMockQuicker();
  const client = createQuickerClient({ fetcher: mock.fetcher, deviceId: generation });
  const server = createWebServer(client, origin, { viewerStage }).listen(port, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  async function request(path, body, cookie, postedOrigin = origin) {
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json', Origin: postedOrigin }),
        ...(cookie ? { Cookie: cookie } : {}) },
    });
    return response;
  }
  async function login(body = { username: 'demo@example.invalid', password: 'test-password' }) {
    const response = await request('/api/login', body);
    assert.equal(response.status, 200);
    const cookie = response.headers.get('Set-Cookie');
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    const result = await response.json();
    assert.deepEqual(result, { user: { name: '模拟账号', username: 'demo@example.invalid' } });
    return cookie.split(';')[0];
  }
  return { ...mock, request, login };
}

test('登录会话隔离、同源限制和退出', async (t) => {
  const { login, request, seen } = await fixture(t);
  assert.equal((await request('/api/catalog')).status, 401);
  assert.equal((await request('/api/login', { token: 'one-shot' }, null, 'https://elsewhere.invalid')).status, 403);
  assert.equal(seen.length, 0);
  assert.equal((await request('/api/login', { token: 'bad-token' })).status, 401);
  const session = await login({ token: 'one-shot' });
  assert.equal(seen.at(-1).input.Token, 'one-shot');
  assert.equal((await request('/api/catalog/refresh', {}, session)).status, 200);
  const second = await login();
  assert.notEqual(second, session);
  assert.deepEqual(await (await request('/api/catalog', undefined, second)).json(), { items: [], syncedAt: null });
  const response = await request('/api/logout', {}, session);
  assert.match(response.headers.get('Set-Cookie'), /Max-Age=0/);
  assert.equal((await request('/api/catalog', undefined, session)).status, 401);
});

test('同步先换代再分页，正文只按已选版本取回', async (t) => {
  const { login, request, seen } = await fixture(t);
  const session = await login();
  const list = await (await request('/api/catalog/refresh', {}, session)).json();
  assert.deepEqual(list.items.map((item) => item.key), [actionKey, programKey]);
  assert.ok(list.syncedAt);
  assert.equal(list.items[0].path, undefined);
  assert.equal(seen.filter((call) => call.path === '/api/Sync/Pull').length, 3);
  assert.equal(seen.filter((call) => call.path.endsWith('LoadItemContents')).length, 0);
  const actionResponse = await request('/api/item?key=' + actionKey + '&download', undefined, session);
  assert.match(actionResponse.headers.get('Content-Disposition'), /attachment/);
  assert.equal(await actionResponse.text(), actionContent);
  const fetchContent = seen.at(-1);
  assert.equal(fetchContent.input.ClientStoreGenerationId, generation);
  assert.equal(fetchContent.input.IsProNow, true);
  assert.deepEqual(fetchContent.input.Items, [{ ItemId: actionId, Revision: 7, ItemDataPath: 'big/action' }]);
  assert.equal((await request('/api/item?key=1:unknown', undefined, session)).status, 404);
});

test('首页引用预渲染的工作台及带指纹的资源，延迟模块也可匿名加载', async (t) => {
  const { request } = await fixture(t);
  const page = await request('/');
  assert.equal(page.headers.get('cache-control'), 'public, no-cache');
  const html = await page.text();
  assert.match(html, /id="agent-prompt"/);
  assert.match(html, /id="home-welcome"/);
  assert.match(html, /rel="preload" as="fetch" href="\/api\/session"/);
  const files = new Set(Array.from(html.matchAll(/(?:src|href)="(\/dist\/[^"]+)"/g), match => match[1]));
  assert.ok(files.size <= 7);
  assert.ok([...files].some(path => path.startsWith('/dist/app-')));
  assert.equal([...files].filter(path => path.endsWith('.css')).length, 1);
  assert.doesNotMatch(html, /step-catalog|\/dist\/(editor|mcp|Explorer|AgentSettings|AgentPreview)-/);
  for (const path of files) {
    const reply = await request(path);
    assert.equal(reply.status, 200, path);
    assert.match(reply.headers.get('cache-control'), /max-age=31536000, immutable/);
    if (path.endsWith('.js')) assert.match(reply.headers.get('content-type'), /^text\/javascript/);
    const content = await reply.text();
    if (path.startsWith('/dist/main-') && path.endsWith('.css')) {
      // 顶栏在首页和 MCP 页也可用，菜单定位与选中态不能依赖编辑器的延迟样式。
      assert.match(content, /\.preference-menu[^{]*\{[^}]*position:absolute/);
      assert.match(content, /\.preference-menu \[aria-checked=true\]/);
    }
    for (const [, file] of content.matchAll(/["'](?:\.\/|\/dist\/)([\w-]+\.(?:js|css|json|woff2))["']/g)) {
      files.add('/dist/' + file);
    }
  }
  for (const name of ['editor', 'mcp', 'Explorer', 'AgentSettings', 'AgentPreview', 'step-catalog']) {
    assert.ok([...files].some(path => path.startsWith('/dist/' + name + '-')), name);
  }
  assert.equal((await request('/dist/index.html')).status, 404);
  assert.equal((await request('/dist/missing-aaaaaaaa.js')).status, 404);
  assert.equal((await request('/api/session')).headers.get('cache-control'), 'no-store');
});

test('工作台限制同源连接，按需加载的模型 Worker 可独立请求模型服务', async (t) => {
  const { request } = await fixture(t);
  const page = await request('/?view=agent');
  assert.match(page.headers.get('content-security-policy'), /worker-src 'self';/);
  assert.match(page.headers.get('content-security-policy'), /connect-src 'self';/);
  assert.match(await page.text(), /id="agent-toggle"/);
  const worker = await request('/agent-worker.js');
  assert.equal(worker.status, 200);
  assert.match(worker.headers.get('content-type'), /^text\/javascript/);
  assert.match(worker.headers.get('content-security-policy'), /default-src 'none'; connect-src https:/);
  assert.match(worker.headers.get('content-security-policy'), /worker-src 'none'/);
  assert.ok((await worker.text()).includes('proposeAction'));
  assert.equal((await request('/assets/agent-LICENSE.txt')).status, 200);
  assert.equal((await request('/agent/engine.mjs')).status, 404);
});

test('目录展示图标和四类条目，设计器正文要求会话认证', async (t) => {
  const { login, request, options } = await fixture(t, 1);
  options.viewerExamples = true;
  assert.equal((await (await request('/api/session')).json()).viewerStage, 1);
  const session = await login();
  const catalog = await (await request('/api/catalog/refresh', {}, session)).json();
  const action = catalog.items.find((item) => item.id === flowId);
  assert.match(action.icon, /^fa:/);
  assert.deepEqual(action.tags, ['文本']);
  const page = catalog.items.find((item) => item.id === pageId);
  assert.equal(page.type, 11);
  assert.equal(page.count, 2);
  assert.equal(page.group, '通用面板');
  assert.equal(page.data, undefined);
  const { scenes } = await (await request('/api/scenes', undefined, session)).json();
  assert.deepEqual(scenes.map((scene) => [scene.exe, scene.managed, scene.groups[0].name, scene.entries.length]),
    [['chrome.exe', true, '浏览器工具', 1], ['common', false, '通用动作页', 2]]);
  assert.ok(scenes.every((scene) => scene.entries.some((entry) => entry.actionId === flowId)));
  assert.equal(scenes[0].entries[0].isPinned, true);
  assert.equal(catalog.items.some((item) => item.type === 14), false);
  assert.equal(catalog.items.find((item) => item.id === commandId).group, '示例');
  assert.equal(catalog.items.find((item) => item.id === commandId).title, 'qk-test');
  assert.equal((await request('/api/item?view=designer&key=' + action.key)).status, 401);
  const data = await (await request('/api/item?view=designer&key=' + action.key, undefined, session)).json();
  assert.match(data.content, /清理文本/);
  assert.equal(data.truncated, false);
  assert.match((await request('/assets/fa-solid-900.woff2')).headers.get('Content-Type'), /font\/woff2/);
  assert.equal((await request('/assets/does-not-exist.png')).status, 404);
});

test('同步停用后清空已加载的目录', async (t) => {
  const { login, request, options } = await fixture(t);
  const session = await login();
  assert.equal((await request('/api/catalog/refresh', {}, session)).status, 200);
  options.stopCode = 'DEVICE_DISABLED';
  assert.equal((await request('/api/catalog/refresh', {}, session)).status, 403);
  assert.deepEqual(await (await request('/api/catalog', undefined, session)).json(), { items: [], syncedAt: null });
});

test('准备发布不写云端，丢失回执后重放同一请求，后续更新复用分享身份', async (t) => {
  const { login, request, seen, options } = await fixture(t);
  const session = await login();
  assert.equal((await request('/api/catalog/refresh', {}, session)).status, 200);
  assert.equal((await request('/api/publish/prepare', { key: programKey }, session)).status, 422);
  const draft = await (await request('/api/publish/prepare', { key: actionKey }, session)).json();
  assert.equal(draft.revision, 0);
  assert.equal(draft.isPublic, false);
  assert.equal(seen.filter((call) => call.path === releasePath).length, 0);

  const input = { draftId: draft.draftId, title: draft.title, description: '模拟发布', isPublic: false };
  options.loseReceipt = true;
  assert.equal((await request('/api/publish/submit', input, session)).status, 502);
  const first = seen.at(-1);
  assert.equal(first.input.expectedLatestRevision, 0);
  assert.equal(first.input.metadata.isPublic, false);
  assert.match(first.input.artifacts[0].payload, /9007199254740993/);
  assert.match(first.input.artifacts[0].payload, /"externalImport":false/);
  assert.equal((await request('/api/publish/submit', { ...input, title: '新标题' }, session)).status, 400);
  const published = await (await request('/api/publish/submit', input, session)).json();
  assert.equal(first.body, seen.at(-1).body);
  assert.deepEqual(published, { id: draft.id, revision: 1, url: 'https://getquicker.net/Sharedaction?code=' + draft.id });

  const second = await login();
  assert.equal((await request('/api/catalog/refresh', {}, second)).status, 200);
  const updated = await (await request('/api/publish/prepare', { key: actionKey }, second)).json();
  assert.equal(updated.id, draft.id);
  assert.equal(updated.revision, 1);
  const update = { draftId: updated.draftId, title: draft.title, description: '更新说明' };
  assert.equal((await request('/api/publish/submit', update, second)).status, 400);
  options.conflict = true;
  assert.equal((await request('/api/publish/submit', { ...update, changeLog: '修订说明' }, second)).status, 409);
  assert.equal(seen.at(-1).input.expectedLatestRevision, 1);
  assert.equal(seen.at(-1).input.metadata.expectedMetadataVersion, 1);
});
