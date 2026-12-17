import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { mockWorkspace } from '../fixtures/workspace.mjs';
import { mcpStore, openMcpStore } from '../mcp-store.mjs';
import { mcpAccounts } from '../mcp-accounts.mjs';
import { sessionStore } from '../sessions.mjs';
import { Problem } from '../quicker.mjs';

const day = 86400_000;
const auth = token => 'Bearer ' + token;

test('独立授权需要本人密钥，退出和重启后仍可读，取消和降权使旧预览失效', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'qn-access-'));
  const host = 'https://workspace.example.test';
  let site, headers;
  async function start() {
    site = await mockWorkspace(undefined, { mcp: await openMcpStore(folder, host) });
  }
  await start();
  t.after(async () => {
    await site.close();
    await rm(folder, { recursive: true, force: true });
  });
  const post = (path, input, extra) => fetch(site.origin + path, {
    method: 'POST', headers: { origin: site.origin, 'Content-Type': 'application/json', ...extra },
    body: JSON.stringify(input),
  });
  async function signIn() {
    const r = await post('/api/login', { token: 'one-shot', remember: false });
    headers = { Cookie: r.headers.get('set-cookie').split(';')[0], 'X-Quicker-Session': r.headers.get('x-quicker-session') };
  }
  await signIn();
  const manage = (name, input = {}) => post('/api/mcp/' + name, input, headers);
  const issued = await (await manage('issue', { label: '独立测试' })).json();
  const other = await (await manage('issue', { label: '其他密钥' })).json();
  const call = async (name, args = {}) => {
    const response = await post('/mcp', { jsonrpc: '2.0', method: 'tools/call', id: 1,
      params: { name, arguments: args } }, { Authorization: auth(issued.token) });
    const { result } = await response.json();
    return result.isError ? JSON.parse(result.content[0].text) : result.structuredContent;
  };
  const input = { id: issued.id, scope: 'save', confirmed: true, days: 90 };
  assert.equal((await manage('authorize', input)).status, 403);
  assert.equal((await manage('authorize', { ...input, mcpKey: other.token })).status, 403);
  assert.equal((await manage('authorize', { ...input, days: 365, mcpKey: issued.token })).status, 400);
  assert.equal((await call('get_account_access')).scope, 'draft');
  const grant = await (await manage('authorize', { ...input, mcpKey: issued.token })).json();
  assert.deepEqual(grant.access, { days: 90, scope: 'save', expires: issued.expires });
  assert.equal((await post('/api/logout', {}, headers)).status, 200);
  assert.equal((await call('list_account_actions')).total, 1);
  await site.close();
  const bytes = await readFile(join(folder, 'drafts.sqlite'));
  for (const secret of ['one-shot', 'private-upstream-token', 'demo-user', issued.token, headers.Cookie.split('=')[1]]) {
    assert.equal(bytes.includes(secret), false);
  }
  await start();
  assert.equal((await call('get_account_access')).days, 90);
  const [row] = (await call('list_account_actions')).actions;
  const { content } = await call('get_account_action', { actionId: row.actionId });
  const { ticket } = await call('prepare_save', { actionId: row.actionId, etag: row.etag,
    content: content.replace('测试内容', '改后') });
  assert.ok(ticket);
  await signIn();
  assert.equal((await (await manage('list')).json()).spaces.find(s => s.id === issued.id).access.days, 90);
  assert.equal((await manage('authorize', { ...input, days: 30, mcpKey: issued.token })).status, 200);
  assert.equal((await call('get_account_access')).days, 30);
  assert.equal((await call('save_action', { ticket, confirmed: true })).status, 409);
  assert.equal(site.writes.length, 0);
  assert.equal((await manage('authorize', { ...input, days: 0, scope: 'draft' })).status, 200);
  assert.equal((await call('list_account_actions')).status, 403);
  await site.close();
  await start();
  assert.equal((await call('get_account_access')).scope, 'draft');
});

test('独立授权以账号、密钥和所选期限中最早到期者为准，拒绝跨账号、篡改和越期使用', t => {
  let now = Date.now();
  const db = mcpStore(':memory:', undefined, 'mock', () => now);
  t.after(() => db.close());
  const { id, token, expires } = db.issue('a', 'A');
  const session = { accountId: 'a', token: 'secret', expiresAt: now + 6 * 3600_000, expiry: now + 12 * day };
  assert.throws(() => db.saveGrant({ ...session, accountId: 'b' }, id, 'save', 90, token));
  db.saveGrant(session, id, 'save', 90, token);
  const grant = db.grantInfo(id);
  assert.equal(grant.expires, session.expiry);
  assert.equal(db.openGrant(id, grant.version, auth(db.issue('a', 'B').token)), null);
  now += 11 * day;
  assert.equal(db.openGrant(id, grant.version, auth(token)).accountId, 'a');
  now += day;
  assert.equal(db.grantInfo(id), undefined);
  assert.equal(db.openGrant(id, grant.version, auth(token)), null);
  const renewed = { ...session, expiry: now + 180 * day, expiresAt: now + 3600_000 };
  db.saveGrant(renewed, id, 'save', 30, token);
  assert.equal(db.grantInfo(id).expires, now + 30 * day);
  db.saveGrant(renewed, id, 'save', 90, token);
  assert.equal(db.grantInfo(id).expires, expires);
  db.selfService(auth(token), { action: 'revoke', confirmed: true });
  assert.equal(db.grantInfo(id), undefined);
});

test('持久授权的范围和期限受密文校验，篡改后无法访问', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'qn-access-'));
  const store = await openMcpStore(folder, 'demo');
  t.after(() => {
    store.close();
    return rm(folder, { recursive: true, force: true });
  });
  const { id, token } = store.issue('A', 'test');
  store.saveGrant({ accountId: 'A', token: 'secret', expiresAt: Date.now() + day }, id, 'save', 30, token);
  const db = new DatabaseSync(join(folder, 'drafts.sqlite'));
  db.exec("UPDATE account_grants SET scope='publish', expires=expires+1");
  db.close();
  assert.equal(store.openGrant(id, store.grantInfo(id).version, auth(token)), null);
  assert.equal(store.grantInfo(id), undefined);
});

test('上游拒绝授权后清除独立权限，密钥仍可使用草稿', async t => {
  const db = mcpStore();
  t.after(() => db.close());
  const { id, token } = db.issue('A', 'demo');
  const sessions = sessionStore();
  const client = { async refreshCatalog() { throw new Problem(401, 'expired'); } };
  const service = mcpAccounts(db, sessions, client, 'https://example.test');
  const account = { accountId: 'A', token: 'secret', expiresAt: Date.now() + day };
  service.manage('web', account, 'authorize', { id, scope: 'save', confirmed: true, days: 90, mcpKey: token });
  await assert.rejects(service.call(id, auth(token), 'list_account_actions', {}), { status: 403 });
  assert.equal(db.grantInfo(id), undefined);
  assert.equal(db.authenticate(auth(token)), id);
});
