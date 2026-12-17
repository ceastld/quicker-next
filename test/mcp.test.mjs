import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockWorkspace } from '../fixtures/workspace.mjs';
import { clipboardPlan } from '../fixtures/clipboard-urls.mjs';
import { compileAction, createMemoryHost } from '../linux/runtime.mjs';
import { openMcpStore, mcpStore } from '../mcp-store.mjs';
import { openDocument } from '../public/studio-model.js';

const plan = { title: '向选中文本问好', variables: [{ name: '原文', type: 'Text' }], steps: [
  { runner: 'sys:getselectedtext', outputs: { output: '原文' } },
  { runner: 'sys:notify', inputs: { msg: { var: '原文' } } },
] };
const jsonHeaders = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };

test('MCP 复用工作台主导航和四语资源，各横向标签可直接打开，链接无需密钥', async (t) => {
  const site = await mockWorkspace();
  t.after(site.close);
  for (const suffix of ['', '&tab=keys', '&tab=drafts', '&tab=tools']) {
    const page = await fetch(site.origin + '/?view=mcp' + suffix);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<aside id="home-nav"[\s\S]*?id="mcp-open"[^>]*aria-controls="mcp-workspace"/);
    assert.match(html, /<section id="mcp-workspace"/);
    assert.doesNotMatch(html, /id="mcp-nav"/);
    assert.doesNotMatch(html, /id="mcp-open"[^>]*aria-haspopup="dialog"/);
  }
  for (const lang of ['en', 'ja', 'ko']) {
    const messages = await (await fetch(site.origin + '/assets/locale-' + lang + '.json')).json();
    for (const key of ['MCP 工作台', '接入配置', 'API 密钥', '动作草稿', '工具目录', '客户端接入', '账号读写与发布']) {
      assert.ok(messages[key], lang + ' ' + key);
    }
  }
  assert.equal(site.writes.length, 0);
});

async function setup(t) {
  const site = await mockWorkspace();
  t.after(site.close);
  const { origin } = site;
  const post = (path, body, headers) => fetch(origin + path, {
    method: 'POST', headers: { ...jsonHeaders, ...headers }, body: JSON.stringify(body),
  });
  const login = await post('/api/login', { token: 'one-shot' }, { origin });
  const browser = { origin, cookie: login.headers.get('set-cookie').split(';')[0],
    'X-Quicker-Session': login.headers.get('x-quicker-session') };
  const manage = (action, args = {}) => post('/api/mcp/' + action, args, browser);
  const issue = async (label) => (await manage('issue', { label })).json();
  const first = await issue('电脑');
  assert.match(first.token, /^qn_mcp_[\w-]{43}$/);
  const auth = { Authorization: 'Bearer ' + first.token };
  const rpc = (method, params = {}, extra, id = 1) => post('/mcp', { jsonrpc: '2.0', method, params, id }, { ...auth, ...extra });
  const call = async (name, args = {}, key = first.token) => {
    const res = await rpc('tools/call', { name, arguments: args }, { Authorization: 'Bearer ' + key });
    assert.equal(res.status, 200);
    const { result } = await res.json();
    if (result.isError) return JSON.parse(result.content[0].text);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    return result.structuredContent;
  };
  return { ...site, browser, manage, issue, post, first, auth, rpc, call };
}

test('MCP 只接受专属密钥，浏览器管理校验同源和会话，撤销即时生效', async (t) => {
  const { origin, auth, post, browser, first, rpc, manage } = await setup(t);
  assert.equal((await fetch(origin + '/mcp')).status, 405);
  for (const value of ['', 'Bearer one-shot', 'Bearer private-upstream-token', browser['X-Quicker-Session']]) {
    const r = await rpc('tools/list', {}, { Authorization: value });
    assert.equal(r.status, 401);
    assert.match(r.headers.get('www-authenticate'), /Bearer/);
  }
  assert.equal((await rpc('tools/list', {}, { origin: 'https://other.example' })).status, 403);
  assert.equal((await rpc('tools/list', {}, browser)).status, 403);
  assert.equal((await post('/mcp?key=bad', {}, auth)).status, 403);
  assert.equal((await post('/api/mcp/issue', {}, { origin, ...auth })).status, 401);
  assert.equal((await post('/api/mcp/issue', {}, { origin, cookie: browser.cookie })).status, 403);
  assert.equal((await post('/api/mcp/issue', {}, { ...browser, origin: 'https://other.example' })).status, 403);
  const list = await manage('list');
  assert.equal(list.headers.get('cache-control'), 'no-store');
  const { spaces } = await list.json();
  assert.deepEqual(spaces, [{ id: first.id, label: '电脑', expires: first.expires, drafts: [] }]);
  assert.equal((await manage('revoke', { id: first.id })).status, 200);
  assert.equal((await rpc('tools/list')).status, 401);
});

test('密钥持有人仅能清理该密钥的草稿，注销必须来自同源且明确确认', async (t) => {
  const { origin, auth, post, rpc, call, issue } = await setup(t);
  const headers = { origin, ...auth };
  const path = '/api/mcp/self';
  const row = await call('write_action', { plan });
  const other = await issue('Other');
  const action = { action: 'remove', id: row.id, revision: row.revision };
  assert.equal((await post(path, action, { origin, Authorization: 'Bearer ' + other.token })).status, 404);
  assert.equal((await post(path, action, headers)).status, 200);
  assert.equal((await post(path, { action: 'revoke' }, headers)).status, 400);
  const confirm = { action: 'revoke', confirmed: true };
  assert.equal((await post(path, confirm, auth)).status, 403);
  assert.equal((await post(path, confirm, headers)).status, 200);
  assert.equal((await rpc('tools/list')).status, 401);
});

test('Streamable HTTP 支持初始化、通知、发现、请求头核对和工具列表', async (t) => {
  const { rpc, post, auth } = await setup(t);
  for (const protocolVersion of ['2025-03-26', '2025-06-18', '2025-11-25']) {
    const { result } = await (await rpc('initialize', { protocolVersion })).json();
    assert.equal(result.protocolVersion, protocolVersion);
    assert.deepEqual(result.capabilities, { tools: {} });
  }
  assert.equal((await post('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, auth)).status, 202);
  assert.equal((await rpc('tools/list', {}, { 'MCP-Protocol-Version': 'wrong' })).status, 400);
  const version = '2026-07-28';
  const params = { _meta: { 'io.modelcontextprotocol/protocolVersion': version,
    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} } };
  const headers = { 'MCP-Protocol-Version': version, 'Mcp-Method': 'server/discover' };
  const d = await (await rpc('server/discover', params, headers)).json();
  assert.ok(d.result.supportedVersions.includes(version));
  assert.equal((await rpc('tools/list', params, headers)).status, 400);
  const { result } = await (await rpc('tools/list', params, { ...headers, 'Mcp-Method': 'tools/list' })).json();
  assert.equal(result.resultType, 'complete');
  assert.equal(result.tools.length, 14);
  assert.deepEqual(result.tools.filter(t => !t.annotations.readOnlyHint).map(t => t.name),
    ['write_action', 'save_action', 'publish_action']);
  assert.equal((await (await rpc('tools/call', { name: 'exec' })).json()).error.code, -32602);
  assert.equal((await (await rpc('unexpected')).json()).error.code, -32601);
  assert.equal((await post('/mcp', [], auth)).status, 400);
  assert.equal((await rpc('ping', { text: 'x'.repeat(200000) })).status, 413);
});

test('Agent 查模块、校验、写草稿并以原生格式进入编辑器，更新要求版本一致且跨密钥不可读', async (t) => {
  const { call, origin, issue, manage, writes } = await setup(t);
  assert.ok((await call('search_modules', { query: '通知' })).modules.some(({ key }) => key === 'sys:notify'));
  assert.ok((await call('describe_module', { runner: 'sys:notify' })).inputs.some(({ key }) => key === 'msg'));
  assert.equal((await call('validate_action', { plan })).valid, true);
  assert.equal((await call('write_action', { plan: { ...plan, variables: [] } })).status, 422);
  assert.equal((await call('write_action', { plan, extra: 'invalid' })).status, 400);
  assert.deepEqual((await call('list_actions')).actions, []);
  const { id, editorUrl, revision } = await call('write_action', { plan });
  assert.equal(revision, 1);
  assert.equal(editorUrl, origin + '/?view=editor&mcp=' + id);
  const opened = await (await manage('open', { id })).json();
  const native = await call('get_action', { id, includeNative: true });
  assert.deepEqual(native.action, opened.action);
  assert.deepEqual(native.plan, plan);
  assert.equal(opened.action.operationPayload.steps[1].inputParams.msg.varKey, '原文');
  const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url)));
  const doc = openDocument(JSON.stringify(opened.action), undefined, catalog);
  assert.equal(doc.type, 1);
  assert.equal(doc.root.presentation.title, plan.title);
  const other = await issue('另一台');
  assert.equal((await call('get_action', { id }, other.token)).status, 404);
  assert.equal((await call('write_action', { id, revision, plan }, other.token)).status, 404);
  assert.equal((await call('write_action', { id, plan })).status, 400);
  assert.equal((await call('write_action', { revision, plan })).status, 400);
  const newer = await call('write_action', { id, revision, plan: { ...plan, title: '已修改' } });
  assert.equal(newer.revision, 2);
  assert.equal((await call('get_action', { id, includeNative: true })).action.id, native.action.id);
  assert.equal((await call('write_action', { id, revision, plan })).status, 409);
  assert.equal((await manage('remove', { id, revision })).status, 409);
  assert.equal((await manage('remove', { id, revision: 2 })).status, 200);
  assert.deepEqual((await call('list_actions')).actions, []);
  assert.equal(writes.length, 0);
});

test('MCP 校验和写入统计全部分支，回读的去重动作只在匹配时写剪贴板', async (t) => {
  const { call } = await setup(t);
  const args = { plan: clipboardPlan };
  const checked = await call('validate_action', args);
  assert.equal(checked.steps, 8);
  const draft = await call('write_action', args);
  assert.equal(draft.steps, checked.steps);
  const { action } = await call('get_action', { id: draft.id, includeNative: true });
  const run = compileAction(action);
  const host = createMemoryHost({ clipboard: 'https://a.cn https://b.cn https://a.cn' });
  const result = await run({ host });
  assert.equal(host.readClipboard(), 'https://a.cn\r\nhttps://b.cn');
  assert.equal(result.variables.数量, 2);
  const empty = createMemoryHost({ clipboard: '无网址' });
  await run({ host: empty });
  assert.equal(empty.readClipboard(), '无网址');
});

test('MCP 在校验和写入时均拒绝缺少列表的分支并指明参数位置', async (t) => {
  const { call } = await setup(t);
  const plan = structuredClone(clipboardPlan);
  const inputs = plan.steps[2].ifSteps[0].inputs;
  delete inputs.list;
  for (const tool of ['validate_action', 'write_action']) {
    const { status, issue } = await call(tool, { plan });
    assert.equal(status, 422);
    assert.equal(issue.path, '3.1');
    assert.equal(issue.kind, 'required');
    assert.equal(issue.field, 'list');
  }
  assert.deepEqual((await call('list_actions')).actions, []);
});

test('MCP 密钥过期、隔离和配额，其他账号不可撤销或打开', () => {
  let now = 1;
  const db = mcpStore(undefined, undefined, 'test', () => now);
  try {
    const issued = db.issue('a', 'agent');
    const row = db.write(issued.id, { plan });
    assert.throws(() => db.manage('b', 'open', row), { status: 404 });
    assert.throws(() => db.revoke('b', issued.id), { status: 404 });
    for (let i = 1; i < 5; i++) db.issue('a', 'agent');
    assert.throws(() => db.issue('a', 'agent'), { status: 409 });
    now = issued.expires;
    assert.equal(db.authenticate('Bearer ' + issued.token), undefined);
    assert.deepEqual(db.manage('a', 'list', {}), { spaces: [] });
    db.issue('a', '新密钥');
    assert.throws(() => db.get(issued.id, row.id));
  } finally { db.close(); }
});

test('重启后仍能用同一密钥编辑，数据库没有明文令牌和动作正文', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const origin = 'https://editor.example.test';
  const db = await openMcpStore(dir, origin);
  const { id, token } = db.issue('example-user', 'test');
  const row = db.write(id, { plan });
  db.close();
  const bytes = await readFile(join(dir, 'drafts.sqlite'));
  for (const value of [token, 'example-user', plan.title]) assert.ok(!bytes.includes(value));
  const next = await openMcpStore(dir, origin);
  try {
    assert.equal(next.authenticate('Bearer ' + token), id);
    assert.deepEqual(next.get(id, row.id).plan, plan);
    next.revoke('example-user', id);
    assert.throws(() => next.get(id, row.id));
  } finally { next.close(); }
});

test('Agent 从草稿保存到账号、公开首发、保留绑定更新动作并向原分享发布新版', async t => {
  const { call, manage, first, writes, rows, browser, post } = await setup(t);
  assert.equal((await call('get_account_access')).scope, 'draft');
  assert.equal((await call('list_account_actions')).status, 403);
  const grant = { id: first.id, scope: 'publish', confirmed: true, days: 90, mcpKey: first.token };
  assert.equal((await manage('authorize', grant)).status, 200);
  assert.equal((await post('/api/logout', {}, browser)).status, 200);
  assert.equal((await call('get_account_access')).scope, 'publish');
  const draft = await call('write_action', { plan: { ...plan, description: '展示选中的文字。' } });
  const args = { draftId: draft.id, draftRevision: draft.revision };
  const preview = await call('prepare_save', args);
  assert.equal(preview.operation, 'create', JSON.stringify(preview));
  assert.equal(writes.length, 0);
  const actionId = preview.actionId;
  const save = { ticket: preview.ticket, confirmed: true };
  assert.equal((await call('save_action', { ...save, confirmed: false })).status, 409);
  const saved = await call('save_action', save);
  assert.equal(saved.actionId, actionId, JSON.stringify(saved));
  assert.equal((await call('save_action', save)).status, 409);
  assert.equal(writes.length, 1);
  const list = await call('list_account_actions', { query: plan.title });
  assert.equal(list.total, 1);
  assert.equal(list.actions[0].etag, saved.etag);
  const get = () => call('get_account_action', { actionId });
  assert.equal(JSON.parse((await get()).content).id, actionId);
  const pub = () => call('get_publication', { actionId });
  const status = await pub();
  assert.equal(status.revision, 0, JSON.stringify(status));
  const input = { actionId, etag: saved.etag, expectedRevision: 0, isPublic: true };
  const release = await call('prepare_publish', input);
  assert.equal(release.operation, 'publish', JSON.stringify(release));
  const confirm = { ticket: release.ticket, confirmed: true };
  assert.equal((await call('publish_action', { ...confirm, confirmed: false })).status, 409);
  const firstRelease = await call('publish_action', confirm);
  assert.equal(firstRelease.binding, 'saved', JSON.stringify(firstRelease));
  assert.equal(firstRelease.revision, 1);
  assert.equal((await call('publish_action', confirm)).status, 409);
  const after = await get();
  const bound = JSON.parse(after.content).sharedActionInfo;
  assert.equal(bound.sharedActionId, firstRelease.sharedActionId);
  assert.equal((await call('prepare_save', { ...args, actionId, etag: saved.etag })).status, 409);
  const revised = await call('write_action', { id: draft.id, revision: draft.revision,
    plan: { ...plan, title: '第二版', description: '更新选中文字' } });
  const update = await call('prepare_save', { ...args, draftRevision: revised.revision, actionId, etag: after.etag });
  assert.equal(update.operation, 'update', JSON.stringify(update));
  const updated = await call('save_action', { ticket: update.ticket, confirmed: true });
  assert.equal(updated.title, '第二版', JSON.stringify(updated));
  assert.deepEqual(JSON.parse(rows.get(actionId).ItemData).sharedActionInfo, bound);
  assert.equal((await pub()).revision, 1);
  const next = { ...input, etag: updated.etag };
  assert.equal((await call('prepare_publish', next)).status, 409);
  next.expectedRevision = 1;
  assert.equal((await call('prepare_publish', next)).status, 400);
  const preview2 = await call('prepare_publish', { ...next, title: '第二版', changeLog: '更新显示内容' });
  assert.equal(preview2.operation, 'update', JSON.stringify(preview2));
  const second = await call('publish_action', { ticket: preview2.ticket, confirmed: true });
  assert.equal(second.verification, 'verified', JSON.stringify(second));
  assert.equal(second.revision, 2);
  assert.equal(second.url, firstRelease.url);
  assert.equal((await pub()).revision, 2);
  assert.equal(writes.length, 3);
});

test('授权按密钥和会话隔离，过期草稿、降权、退出和错用预览均不会写入', async t => {
  const { call, manage, first, issue, writes, browser, post } = await setup(t);
  const other = await issue('其他');
  const grant = { id: first.id, scope: 'save', confirmed: true };
  assert.equal((await manage('authorize', { ...grant, confirmed: false })).status, 400);
  assert.equal((await manage('authorize', { ...grant, id: 'unknown' })).status, 403);
  await manage('authorize', grant);
  assert.equal((await call('get_account_access', {}, other.token)).scope, 'draft');
  const draft = await call('write_action', { plan });
  const args = { draftId: draft.id, draftRevision: draft.revision };
  const prepare = () => call('prepare_save', args);
  const save = { ticket: (await prepare()).ticket, confirmed: true };
  assert.equal((await call('publish_action', save)).status, 403);
  assert.equal((await call('save_action', save, other.token)).status, 403);
  await manage('authorize', { ...grant, id: other.id });
  assert.equal((await call('save_action', save, other.token)).status, 409);
  await call('write_action', { plan, id: draft.id, revision: draft.revision });
  assert.equal((await call('save_action', save)).status, 409);
  assert.equal((await prepare()).status, 409);
  args.draftRevision++;
  save.ticket = (await prepare()).ticket;
  await manage('authorize', { ...grant, scope: 'draft' });
  assert.equal((await call('save_action', save)).status, 403);
  await manage('authorize', grant);
  assert.equal((await call('save_action', save)).status, 409);
  await post('/api/logout', {}, browser);
  assert.equal((await call('get_account_access')).scope, 'draft');
  assert.equal((await call('list_account_actions')).status, 403);
  assert.equal(writes.length, 0);
});

test('原生更新保留未知字段和大整数，拒绝过时或被替换的预览', async t => {
  const { call, manage, first, writes } = await setup(t);
  await manage('authorize', { id: first.id, scope: 'save', confirmed: true });
  const [{ actionId }] = (await call('list_account_actions')).actions;
  const { etag, content } = await call('get_account_action', { actionId });
  const preview = value => call('prepare_save', { actionId, etag, content: content.replace('测试内容', value) });
  const commit = ({ ticket }) => call('save_action', { confirmed: true, ticket });
  const previous = await preview('甲'), current = await preview('乙');
  assert.equal((await commit(previous)).status, 409);
  assert.equal((await commit(current)).saved, true);
  assert.equal((await preview('丙')).status, 409);
  assert.equal(writes.length, 1);
  const latest = await call('get_account_action', { actionId });
  assert.match(latest.content, /9007199254740993/);
  assert.match(latest.content, /"externalImport":true/);
  assert.match(latest.content, /乙/);
});

test('有依赖需明确同意，丢失回执可用同一预览核对，不能篡改范围或重复发版', async t => {
  const { actionId, flowContent } = await import('../fixtures/quicker.mjs');
  const { call, manage, first, rows, options, releases } = await setup(t);
  const action = JSON.parse(flowContent);
  action.id = actionId;
  action.operationPayload.steps = action.operationPayload.steps.slice(-1);
  action.operationPayload.subPrograms = [];
  rows.get(actionId).ItemData = JSON.stringify(action);
  await manage('authorize', { id: first.id, scope: 'publish', confirmed: true });
  const { etag } = await call('get_account_action', { actionId });
  const preview = await call('prepare_publish', { actionId, etag, expectedRevision: 0, isPublic: false });
  assert.equal(preview.dependencies?.length, 1, JSON.stringify(preview));
  const publish = (args = {}) => call('publish_action', { ticket: preview.ticket, confirmed: true, ...args });
  assert.equal((await publish()).status, 400);
  assert.equal((await publish({ isPublic: true, includeDependencies: true })).status, 400);
  assert.equal(releases.size, 0);
  options.loseReceipt = true;
  assert.equal((await publish({ includeDependencies: true })).status, 502);
  assert.equal((await call('get_publication', { actionId })).revision, 1);
  const result = await publish({ includeDependencies: true });
  assert.equal(result.verification, 'verified', JSON.stringify(result));
  assert.equal(result.isPublic, false);
  assert.equal(releases.size, 1);
});

test('准备发布后账号或已有分享改变，旧预览不能覆盖新版本', async t => {
  const { call, manage, first, releases, shares } = await setup(t);
  await manage('authorize', { id: first.id, scope: 'publish', confirmed: true });
  const [{ actionId, etag }] = (await call('list_account_actions')).actions;
  const input = { actionId, etag, expectedRevision: 0, isPublic: false };
  const release = ({ ticket }) => call('publish_action', { ticket, confirmed: true });
  const prepared = await call('prepare_publish', input);
  const { content } = await call('get_account_action', { actionId });
  const save = await call('prepare_save', { actionId, etag, content: content.replace('测试内容', '其他修改') });
  const saved = await call('save_action', { ticket: save.ticket, confirmed: true });
  assert.equal((await release(prepared)).status, 409);
  assert.equal(releases.size, 0);
  const posted = await release(await call('prepare_publish', { ...input, etag: saved.etag }));
  assert.equal(posted.binding, 'saved', JSON.stringify(posted));
  const next = await call('prepare_publish', { ...input, etag: posted.etag, expectedRevision: 1, changeLog: '新版' });
  shares.get(posted.sharedActionId).metadataVersion++;
  assert.equal((await release(next)).status, 409);
  assert.equal(releases.size, 1);
});
