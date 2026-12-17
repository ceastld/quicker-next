import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { accountModels, defaultModel } from '../account-models.mjs';
import { createAgentAccounts } from '../agent-accounts.mjs';
import { fetchModels, writeAction } from '../agent/engine.mjs';
import { mockWorkspace } from '../fixtures/workspace.mjs';

const keys = ['test-only-first-secret', 'test-only-second-secret', 'test-only-foreign-secret'];
const account = '/api/agent/alinko/';
const relay = '/api/agent/pingstream/';
const custom = '/api/agent/custom/';
const pingstream = { provider: 'pingstream', baseURL: 'https://api.pingstream.online' };
const model = 'org/assistant:1.2';
const openai = { provider: 'openai', baseURL: 'https://models.example.com/gateway/v1', model };
const anthropic = { provider: 'anthropic', baseURL: 'https://second.example.com/agent/v1', model };
const prompt = {
  model: defaultModel, max_tokens: 256, system: '动作助手',
  messages: [{ role: 'user', content: '显示通知' }],
  tools: ['searchModules', 'describeModules', 'proposeAction'].map((name) => ({
    name, description: name, input_schema: { type: 'object', properties: {} },
  })),
};

async function fixture(t, upstream) {
  const db = accountModels(':memory:', randomBytes(32), 'https://test.example.invalid');
  db.connect({ accountId: 'demo-user' }, { sub: 'demo' });
  db.provision('other', { model: defaultModel, apiKey: keys[2] });
  const foreign = db.connect({ accountId: 'other-user' }, { sub: 'other' });
  const agents = createAgentAccounts(db, { cancel() {} });
  const calls = [];
  const site = await mockWorkspace(undefined, { agents, modelFetch: async (url, init) => {
    const headers = new Headers(init.headers);
    assert.equal(headers.has('cookie'), false);
    assert.equal(headers.has('x-quicker-session'), false);
    assert.equal(headers.has('x-quicker-profile'), false);
    if (upstream) return upstream(url, init, headers);
    const key = keys.findIndex((value) => headers.get('authorization') === 'Bearer ' + value);
    calls.push([init.method, key]);
    if (url.endsWith('/models')) {
      assert.equal(url, 'https://api.pingstream.online/v1/models');
      assert.equal(init.body, undefined);
      return Response.json({ data: [{ id: defaultModel, debug: keys[key] }] });
    }
    assert.equal(url, 'https://api.pingstream.online/v1/messages');
    assert.deepEqual(JSON.parse(init.body), prompt);
    return Response.json({
      id: 'msg_test', type: 'message', role: 'assistant', model: defaultModel, debug: keys[key],
      content: [{ type: 'text', text: '完成' }], stop_reason: 'end_turn', usage: { input_tokens: 2, output_tokens: 1 },
    });
  } });
  t.after(site.close);
  const login = await fetch(site.origin + '/api/login', {
    method: 'POST', headers: { Origin: site.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'one-shot' }),
  });
  assert.equal(login.status, 200);
  const tag = login.headers.get('x-quicker-session'), cookie = login.headers.get('set-cookie').split(';')[0];
  async function request(path, data, profileId, status = 200, headers = {}, raw = false) {
    const res = await fetch(site.origin + path, {
      method: data ? 'POST' : 'GET', body: JSON.stringify(data),
      headers: { Origin: site.origin, Cookie: cookie, 'Content-Type': 'application/json', 'X-Quicker-Session': tag,
        ...(profileId && { 'X-Quicker-Profile': profileId }), ...headers },
    });
    const body = await (raw ? res.clone() : res).text();
    assert.ok(keys.every((key) => !body.includes(key)));
    assert.doesNotMatch(body, /apiKey|private-upstream-token/);
    assert.equal(res.status, status, body);
    return raw ? res : JSON.parse(body);
  }
  const save = (name, fields) => request(account + 'profile-save', { name, model: defaultModel, ...fields });
  return { calls, request, save, tag, foreignId: foreign.profileId };
}

test('Alinko 配置在状态和会话中一致，编辑、复制、切换和删除只返回公开摘要', async (t) => {
  const { request, save, calls } = await fixture(t);
  const { profileId: first } = await save('常用', { apiKey: keys[0] });
  const { profileId: second } = await save('备用', { copyFrom: first });
  assert.notEqual(first, second);
  await save('备用配置', { id: second });
  await request(relay + 'messages', prompt, second);
  assert.deepEqual(calls, [['POST', 0]]);
  await request(account + 'profile-select', { id: first });
  const info = await request(account + 'status');
  const { agent } = await request('/api/session');
  for (const summary of [info, agent]) {
    assert.equal(summary.linked, true);
    assert.equal(summary.configured, true);
    assert.equal(summary.profileId, first);
    assert.equal(summary.model, defaultModel);
    assert.equal(summary.provider, pingstream.provider);
    assert.equal(summary.baseURL, pingstream.baseURL);
    assert.deepEqual(summary.profiles, [
      { id: first, name: '常用', model: defaultModel, ...pingstream },
      { id: second, name: '备用配置', model: defaultModel, ...pingstream },
    ]);
  }
  const remaining = await request(account + 'profile-delete', { id: first });
  assert.equal(remaining.profileId, second);
  assert.equal(remaining.profiles.length, 1);
  await request(relay + 'models', {}, first, 409);
  assert.equal((await request(account + 'profile-delete', { id: second })).configured, false);
  await request(relay + 'models', {}, undefined, 403);
  assert.deepEqual(calls, [['POST', 0]]);
});

test('同名模型不同密钥时可查非当前配置的模型列表，旧页面不能误用新密钥推理', async (t) => {
  const { request, save, calls, tag, foreignId } = await fixture(t);
  const { profileId: first } = await save('开发', { apiKey: keys[0] });
  const { profileId: second } = await save('测试', { apiKey: keys[1] });
  const config = { sessionTag: tag, provider: 'pingstream', baseURL: 'https://api.pingstream.online', profileId: first };
  const models = await fetchModels(config, undefined, async (path, init) => {
    assert.equal(path, relay + 'models');
    assert.equal(new Headers(init.headers).get('X-Quicker-Profile'), first);
    assert.deepEqual(JSON.parse(init.body), {});
    return Response.json(await request(path, {}, first));
  });
  assert.deepEqual(models, [defaultModel]);
  await request(relay + 'messages', prompt, first, 409);
  await request(relay + 'models', {}, foreignId, 409);
  assert.deepEqual(calls, [['GET', 0]]);
  await request(relay + 'messages', prompt, second);
  await request(relay + 'models', {});
  await request(relay + 'messages', prompt);
  assert.deepEqual(calls.slice(1), [['POST', 1], ['GET', 1], ['POST', 1]]);
  await request(account + 'profile-select', { id: first });
  await request(relay + 'messages', prompt, second, 409);
  await request(relay + 'messages', prompt, first);
  assert.deepEqual(calls.slice(4), [['POST', 0]]);
});

test('已关联账号可在保存前试拉模型，密钥只发给固定服务且不会替换当前配置', async (t) => {
  const { request, save, calls } = await fixture(t);
  const preview = relay + 'preview-models';
  const input = { apiKey: keys[1] };
  const empty = { linked: true, configured: false, profiles: [] };
  assert.deepEqual((await request('/api/session')).agent, empty);
  assert.deepEqual(await request(preview, input), { data: [{ id: defaultModel }] });
  assert.deepEqual((await request('/api/session')).agent, empty);
  const current = await save('日常', { apiKey: keys[0] });
  await request(preview, input);
  assert.deepEqual(await request(account + 'status'), current);
  await request(relay + 'models', {});
  assert.deepEqual(calls, [['GET', 1], ['GET', 1], ['GET', 0]]);

  for (const data of [{ apiKey: 'short' }, { ...input, baseURL: 'https://other.example.invalid' },
    { ...input, profileId: current.profileId }, { ...input, model: defaultModel }]) {
    await request(preview, data, undefined, 400);
  }
  await request(preview, input, current.profileId, 403);
  await request(preview, input, undefined, 403, { Origin: 'https://other.example.invalid' });
  await request(preview, input, undefined, 401, { 'X-Quicker-Session': 'wrong-tab' });
  await request(preview, input, undefined, 401, { Cookie: '' });
  await request(account + 'unlink', {});
  await request(preview, input, undefined, 403);
  assert.equal(calls.length, 3);
});

test('同一模型可在两种协议和地址间切换，模型列表与真实 SDK 工具请求各自使用对应凭据', async (t) => {
  const calls = [];
  const proposal = { operation: 'new', title: '通知示例', steps: [{ runner: 'sys:notify', inputs: { msg: 'OK' } }] };
  const { request, tag } = await fixture(t, (url, init, headers) => {
    const body = init.body && JSON.parse(init.body);
    calls.push({ url, method: init.method, model: body?.model, stream: body?.stream ?? false,
      bearer: headers.get('authorization'), apiKey: headers.get('x-api-key'), version: headers.get('anthropic-version') });
    if (url.endsWith('/models')) return Response.json({ data: [{ id: model, debug: keys[0] }] });
    if (url.endsWith('/chat/completions')) {
      return Response.json({ id: 'chatcmpl_test', object: 'chat.completion', model, debug: keys[0],
        choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
          tool_calls: [{ type: 'function', id: 'call_1', function: { name: 'proposeAction', arguments: JSON.stringify(proposal) } }] } }] });
    }
    return Response.json({
      id: 'msg_test', type: 'message', role: 'assistant', model, debug: keys[1],
      content: [{ type: 'tool_use', id: 'toolu_1', name: 'proposeAction', input: proposal }],
      stop_reason: 'tool_use', usage: { input_tokens: 3, output_tokens: 2 },
    });
  });
  const first = await request(account + 'profile-save', { ...openai, apiKey: keys[0] });
  const second = await request(account + 'profile-save', { ...anthropic, apiKey: keys[1] });
  const sessions = [first, second];
  assert.deepEqual(second.profiles, [openai, anthropic].map((item, i) =>
    ({ ...item, id: sessions[i].profileId, name: model })));
  const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url)));
  for (const [index, selected] of sessions.entries()) {
    const { provider, baseURL, profileId } = selected;
    const config = { provider, baseURL, model, profileId, sessionTag: tag };
    const fetcher = (path, init) => {
      assert.ok([custom + 'messages', custom + 'models'].includes(path));
      assert.equal(init.credentials, 'same-origin');
      assert.equal(init.redirect, 'error');
      const headers = new Headers(init.headers);
      assert.equal(headers.get('x-quicker-session'), tag);
      assert.equal(headers.get('x-quicker-profile'), profileId);
      assert.equal(headers.has('authorization') || headers.has('x-api-key'), false);
      assert.ok([profileId, baseURL, tag, ...keys].every((value) => !init.body.includes(value)));
      return request(path, JSON.parse(init.body), profileId, 200, {}, true);
    };
    // 仅检查未激活项的模型列表，不应影响当前会话的选择。
    assert.deepEqual(await fetchModels(config, undefined, fetcher), [model]);
    assert.notEqual((await request('/api/session')).agent.profileId, profileId);
    await request(account + 'profile-select', { id: profileId });
    const { agent } = await request('/api/session');
    assert.deepEqual([agent.profileId, agent.provider, agent.baseURL, agent.model], [profileId, provider, baseURL, model]);
    for (const streaming of [false, true]) {
      const result = await writeAction({ config, catalog, mode: 'auto', allowedModes: ['new'], context: { variables: [] },
        prompt: '显示通知', streaming }, { fetcher });
      assert.equal(result.operation, 'new');
      assert.deepEqual(result.plan.steps, proposal.steps);
    }
    const expected = index === 0
      ? { bearer: 'Bearer ' + keys[0], apiKey: null, version: null }
      : { bearer: null, apiKey: keys[1], version: '2023-06-01' };
    assert.deepEqual(calls.splice(0), [
      { url: baseURL + '/models', method: 'GET', stream: false, model: undefined, ...expected },
      ...[false, true].map((stream) => ({ url: baseURL + (index === 0 ? '/chat/completions' : '/messages'),
        method: 'POST', stream, model, ...expected })),
    ]);
  }
});

test('自定义配置拒绝缺失、跨账号、失效 ID 和协议路由混用，预览不借用账号凭据', async (t) => {
  const calls = [];
  const { request, foreignId } = await fixture(t, (url, init, headers) => {
    calls.push([url, headers.get('authorization'), headers.get('x-api-key')]);
    return Response.json({ data: [{ id: model }] });
  });
  const { profileId: old } = await request(account + 'profile-save', { ...pingstream, model: defaultModel, apiKey: keys[0] });
  const { profileId: id } = await request(account + 'profile-save', { ...anthropic, apiKey: keys[1] });
  for (const route of ['models', 'messages']) {
    const data = route === 'models' ? {} : { ...prompt, model };
    await request(custom + route, data, undefined, 400);
    await request(custom + route, data, foreignId, 409);
    await request(custom + route, data, old, 409);
    await request(relay + route, data, id, 409);
    await request(relay + route, data, undefined, 409);
  }
  await request(custom + 'models', { baseURL: openai.baseURL }, id, 400);
  await request(custom + 'messages', { ...prompt, model, baseURL: openai.baseURL }, id, 400);
  await request(custom + 'messages', prompt, id, 400);
  const changed = await request(account + 'profile-save', { id, ...openai, apiKey: keys[1] });
  assert.notEqual(changed.profileId, id);
  await request(custom + 'models', {}, id, 409);
  await request(custom + 'messages', { ...prompt, model }, id, 409);
  await request(custom + 'preview-models', { baseURL: openai.baseURL }, changed.profileId, 403);
  assert.equal(calls.length, 0);
  await request(custom + 'preview-models', { baseURL: openai.baseURL });
  await request(custom + 'preview-models', { baseURL: anthropic.baseURL, provider: 'anthropic', apiKey: keys[0] });
  await request(custom + 'models', {}, changed.profileId);
  assert.deepEqual(calls, [
    [openai.baseURL + '/models', null, null],
    [anthropic.baseURL + '/models', null, keys[0]],
    [openai.baseURL + '/models', 'Bearer ' + keys[1], null],
  ]);
  assert.equal((await request('/api/session')).agent.profileId, changed.profileId);
  const alternate = 'https://models.example.com/alternate/v1';
  const noKey = await request(account + 'profile-save', { ...openai, baseURL: alternate, apiKey: '' });
  await request(custom + 'messages', { ...prompt, model }, changed.profileId, 409);
  await request(custom + 'models', {}, noKey.profileId);
  await request(custom + 'models', {}, changed.profileId);
  assert.deepEqual(calls.slice(3), [
    [alternate + '/models', null, null],
    [openai.baseURL + '/models', 'Bearer ' + keys[1], null],
  ]);
});
