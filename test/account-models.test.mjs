import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { accountModels, defaultModel } from '../account-models.mjs';
import { createAgentAccounts } from '../agent-accounts.mjs';
import { createWebServer } from '../server.mjs';
import { createQuickerClient } from '../quicker.mjs';
import { createMockQuicker, generation } from '../fixtures/quicker.mjs';
import { writeAction, fetchModels } from '../agent/engine.mjs';

const key = randomBytes(32);
const apiKey = 'test-synthetic-pingstream-token';
const config = { model: defaultModel, apiKey };
const first = { accountId: 'first', profile: { username: 'demo@example.invalid' } };
const other = { accountId: 'second', profile: { username: 'other@example.invalid', name: first.profile.username } };
const idp = { sub: 'alinko-stable-id', name: '演示账号' };
const site = 'https://test.example.invalid';
const issuer = 'https://account.example.test';
const modelOrigin = 'https://models.example.test';
test('密钥按 Alinko 身份密封，关联后转移，重启后可用，解绑后不能继续调用或被同昵称用户认领', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'quicker-models-'));
  const file = join(dir, 'profiles.sqlite');
  t.after(() => rm(dir, { recursive: true, force: true }));
  let db = accountModels(file, key, site, issuer, modelOrigin);
  db.stage('DEMO@example.invalid', config);
  db.stage(first.profile.username, config);
  assert.throws(() => db.stage(first.profile.username, { ...config, apiKey: 'different-test-token' }), /待转入/);
  assert.equal(db.status(first).staged, true);
  assert.equal(db.status(other).staged, false);
  assert.throws(() => db.credentials(first));
  db.connect(first, idp);
  assert.throws(() => db.connect(other, idp), /关联/);
  assert.throws(() => db.configure(first, config));
  assert.throws(() => db.changeModel(first, 'untrusted-model'));
  assert.equal(db.status(first).model, defaultModel);
  db.changeModel(first, 'claude-haiku-4-5');
  db.close();
  const bytes = await readFile(file);
  for (const text of [apiKey, first.profile.username, idp.name, idp.sub, defaultModel]) assert.ok(!bytes.includes(text));
  for (const [idpOrigin, upstream] of [['https://other.example.test', modelOrigin], [issuer, 'https://other.example.test']]) {
    db = accountModels(file, key, site, idpOrigin, upstream);
    assert.equal(db.status(first).linked, false);
    assert.throws(() => db.credentials(first));
    db.close();
  }
  db = accountModels(file, key, site, issuer, modelOrigin);
  assert.equal(db.credentials(first).apiKey, apiKey);
  assert.equal(db.credentials(first).model, 'claude-haiku-4-5');
  db.disconnect(first);
  assert.throws(() => db.credentials(first));
  assert.equal(db.status(first).staged, false);
  assert.equal(db.connect(first, { sub: 'different', name: idp.name }).configured, false);
  db.disconnect(first);
  db.connect(first, idp);
  assert.equal(db.credentials(first).apiKey, apiKey);
  db.close();
});

test('待转入与原有配置冲突时保留两边的配置，关联事务回滚', () => {
  const db = accountModels(':memory:', key, site, issuer, modelOrigin);
  try {
    db.stage(first.profile.username, config);
    db.provision(idp.sub, { ...config, apiKey: 'different-existing-test-token' });
    assert.throws(() => db.connect(first, idp), /已有模型/);
    assert.equal(db.status(first).staged, true);
    db.connect(other, idp);
    assert.equal(db.credentials(other).apiKey, 'different-existing-test-token');
    db.connect(first, { sub: 'another-id', name: 'Other' });
    assert.equal(db.credentials(first).apiKey, apiKey);
  } finally { db.close(); }
});

// SDK、账号绑定、同源转发和本地工具均走真实实现，只有 Quicker 和模型上游使用模拟响应。
async function localAccount(t, turns) {
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const mock = createMockQuicker();
  const client = createQuickerClient({ fetcher: mock.fetcher, deviceId: generation });
  const db = accountModels(':memory:', key, origin, issuer, modelOrigin);
  db.stage(first.profile.username, config);
  let session;
  const agents = createAgentAccounts(db, {
    issuer,
    start(tag) { session = tag; return { url: issuer + '/login/oauth/authorize' }; },
    async finish(tag, params) { assert.equal(tag, session); assert.equal(params.code, 'synthetic-code'); return idp; },
    cancel() { session = null; },
  }, modelOrigin);
  const sent = [];
  const modelFetch = async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer ' + apiKey);
    assert.equal(init.headers['anthropic-version'], '2023-06-01');
    assert.equal(init.headers.Cookie, undefined);
    assert.equal(init.headers['X-Quicker-Session'], undefined);
    if (url.endsWith('/models')) return Response.json({ data: [{ id: defaultModel }] });
    assert.equal(url, modelOrigin + '/v1/messages');
    const body = JSON.parse(init.body);
    sent.push(body);
    const [name, input] = turns[sent.length - 1];
    return Response.json({
      id: 'msg_test' + sent.length, model: defaultModel, type: 'message', role: 'assistant',
      content: [{ type: 'tool_use', name, id: 'toolu_' + sent.length, input }],
      stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: 20, output_tokens: 10 },
    });
  };
  const server = createWebServer(client, origin, { agents, modelFetch }).listen(port, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const submit = async (path, body, user, headers) => {
    const res = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Origin: origin,
        ...(user && { Cookie: user.cookie, 'X-Quicker-Session': user.tag }), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.ok(!(await res.clone().text()).includes(apiKey));
    assert.ok(!(await res.clone().text()).includes(modelOrigin));
    return res;
  };
  async function login() {
    const res = await submit('login', { token: 'one-shot' });
    return { cookie: res.headers.get('set-cookie').split(';')[0], tag: res.headers.get('x-quicker-session'), data: await res.json() };
  }
  function browser(user) {
    const browserConfig = { provider: 'pingstream', model: defaultModel, sessionTag: user.tag, baseURL: origin + '/api/agent/pingstream' };
    const fetcher = (path, init) => {
      assert.equal(init.credentials, 'same-origin');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers['X-Quicker-Session'], user.tag);
      assert.equal(new Headers(init.headers).has('authorization'), false);
      assert.equal(new Headers(init.headers).has('x-api-key'), false);
      assert.ok(!init.body.includes(user.tag));
      return submit(path.slice(5), JSON.parse(init.body), user, init.headers);
    };
    return { browserConfig, fetcher };
  }
  const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url)));
  return { submit, login, browser, catalog, sent };
}

test('浏览器两次登录通过显式授权确认共享配置，真实 Anthropic SDK 调工具，模型请求与 Quicker 鉴权隔离', async (t) => {
  const { submit, login, browser, catalog, sent } = await localAccount(t, [
    ['searchModules', { query: '消息' }],
    ['proposeAction', { operation: 'new', title: '示例', steps: [{ runner: 'sys:notify', inputs: { msg: 'OK' } }] }],
  ]);
  const a = await login();
  assert.equal(a.data.agent, undefined);
  const route = 'agent/alinko/';
  assert.equal((await submit(route + 'status')).status, 401);
  assert.equal((await submit(route + 'confirm', { id: 'guessed', sub: idp.sub }, a)).status, 409);
  assert.equal((await submit(route + 'start', {}, a, { Origin: 'https://untrusted.invalid' })).status, 403);
  assert.equal((await submit('agent/pingstream/models', {}, a)).status, 403);
  await submit(route + 'start', {}, a);
  await submit(route + 'exchange', { code: 'synthetic-code', state: 'test' }, a);
  const state = await (await submit(route + 'status', null, a)).json();
  assert.equal(state.pending.name, idp.name);
  assert.equal(state.issuer, issuer);
  assert.equal(state.staged, true);
  const b = await login();
  assert.equal((await submit(route + 'confirm', { id: state.pending.id }, b)).status, 409);
  const confirmed = await (await submit(route + 'confirm', { id: state.pending.id }, a)).json();
  assert.equal(confirmed.model, defaultModel);
  assert.equal((await submit(route + 'confirm', { id: state.pending.id }, a)).status, 409);
  assert.equal((await (await submit('session', null, b)).json()).agent.model, defaultModel);
  const { browserConfig, fetcher } = browser(b);
  assert.deepEqual(await fetchModels(browserConfig, undefined, fetcher), [defaultModel]);
  const plan = await writeAction({ config: browserConfig, mode: 'auto', allowedModes: ['new'],
    catalog, context: { variables: [] }, prompt: '显示消息' }, { fetcher });
  assert.equal(plan.operation, 'new');
  assert.equal(plan.plan.title, '示例');
  assert.equal(sent.length, 2);
  assert.equal(sent.at(-1).max_tokens, 8192);
  assert.equal((await submit('agent/pingstream/models', {}, { ...a, tag: b.tag })).status, 401);
  await submit(route + 'unlink', {}, a);
  assert.equal((await submit('agent/pingstream/models', {}, b)).status, 403);
  assert.equal((await (await submit('session', null, b)).json()).agent, undefined);
});

test('账号模型连续查阅四轮后仅开放提交工具，校验反馈经过转发器并允许修正', async (t) => {
  const proposal = (msg) => ({ operation: 'new', title: '提醒', steps: [{ runner: 'sys:notify', inputs: { msg } }] });
  const { submit, login, browser, catalog, sent } = await localAccount(t, [
    ...Array.from({ length: 4 }, () => ['describeModules', { keys: ['sys:notify'] }]),
    ['proposeAction', proposal({ var: '缺失的变量' })],
    ['proposeAction', proposal('修正成功')],
  ]);
  const user = await login();
  await submit('agent/alinko/start', {}, user);
  await submit('agent/alinko/exchange', { code: 'synthetic-code', state: 'test' }, user);
  const { pending } = await (await submit('agent/alinko/status', null, user)).json();
  assert.equal((await submit('agent/alinko/confirm', { id: pending.id }, user)).status, 200);
  const { browserConfig, fetcher } = browser(user);
  const events = [];
  const result = await writeAction({ config: browserConfig, mode: 'auto', allowedModes: ['new'],
    catalog, context: { variables: [] }, prompt: '显示一条通知' }, { fetcher, progress: (text) => events.push(text) });
  assert.equal(sent.length, 6);
  for (const [index, request] of sent.entries()) {
    assert.deepEqual(request.tools.map((tool) => tool.name).sort(), index < 4
      ? ['describeModules', 'proposeAction', 'searchModules'] : ['proposeAction']);
    assert.equal(request.max_tokens, 8192);
    if (index === 0) continue;
    const feedback = request.messages.at(-1).content[0];
    assert.equal(feedback.type, 'tool_result');
    assert.equal(feedback.tool_use_id, 'toolu_' + index);
    assert.match(JSON.stringify(feedback.content), index <= 4 ? /sys:notify/ : /未声明/);
  }
  assert.equal(events.filter((text) => text.includes('修正')).length, 1);
  assert.match(events.at(-1), /校验通过/);
  assert.equal(result.operation, 'new');
  assert.deepEqual(result.plan.steps, proposal('修正成功').steps);
});
