import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { writeAction } from '../agent/engine.mjs';
import { relayCustomModel } from '../custom-model-relay.mjs';

const origin = 'https://studio.example.com';
const apiKey = 'sk-test-server-only';
const model = 'org/model-v2:1';
const baseURL = 'https://models.example.com/team/v1';
const saved = { provider: 'openai', baseURL, model, apiKey };
const account = { provider: 'openai', baseURL, model, sessionTag: 's'.repeat(22), profileId: 'p'.repeat(22) };
const tools = ['searchModules', 'describeModules', 'proposeAction'].map((name) => ({
  type: 'function', function: { name, description: name, parameters: { type: 'object' } },
}));
const input = { model, tools, tool_choice: 'auto',
  messages: [{ role: 'system', content: '编写助手' }, { role: 'user', content: '显示通知' }] };
const completion = (content) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] });
const frame = (delta, finish_reason = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
const events = (...frames) => new Response(frames.map((f) => 'data: ' + (f ? JSON.stringify(f) : '[DONE]') + '\r\n\r\n').join(''),
  { headers: { 'Content-Type': 'text/event-stream' } });

async function relay(route, body, credentials = saved, upstream, headers = {}) {
  const url = '/api/agent/custom/' + route;
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: 'POST', url, headers: { origin, host: 'studio.example.com', 'content-type': 'application/json',
      cookie: 'quicker_session=browser', authorization: 'Bearer browser', 'x-api-key': 'browser',
      'x-quicker-session': 'private', 'x-quicker-profile': 'profile', ...headers },
  });
  const result = { out: '', calls: [] };
  const response = Object.assign(new EventEmitter(), {
    writeHead(status, headers) { Object.assign(result, { status, headers }); },
    write(chunk) { result.out += chunk; },
    end(chunk = '') { result.out += chunk; },
  });
  await relayCustomModel(request, response, url, origin, credentials, (endpoint, init) => {
    result.calls.push({ endpoint, init });
    return upstream ?? Response.json({ data: [{ id: model, debug: apiKey }, { id: 'bad\n' }, null] });
  });
  return result;
}

test('账号列表按配置的模型服务寻址，只传相应协议的鉴权头，保留用户路径', async () => {
  for (const [provider, apiKey, headers] of [
    ['openai', saved.apiKey, { Authorization: 'Bearer ' + saved.apiKey }],
    ['anthropic', saved.apiKey, { 'x-api-key': saved.apiKey, 'anthropic-version': '2023-06-01' }],
    ['openai', '', {}],
  ]) {
    const { status, out, calls } = await relay('models', {}, { ...saved, provider, apiKey });
    assert.equal(status, 200);
    assert.deepEqual(JSON.parse(out), { data: [{ id: model }] });
    const [{ endpoint, init }] = calls;
    assert.equal(endpoint, baseURL + '/models');
    assert.equal(init.method, 'GET');
    assert.equal(init.body, undefined);
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.deepEqual(init.headers, headers);
  }
});

test('短密钥只匹配上游提供的内容，不会因 data 或 assistant 固定字段误拒绝', async () => {
  const short = { ...saved, apiKey: 'a' };
  assert.equal((await relay('models', {}, short)).status, 200);
  assert.equal((await relay('messages', input, short, Response.json(completion('好的')))).status, 200);
  assert.equal((await relay('messages', input, short, Response.json(completion('a')))).status, 502);
});

test('新服务预览不借用保存的凭据，模型查询不接受浏览器替换地址、模型或密钥', async () => {
  const preview = { preview: true };
  const body = { baseURL: baseURL + '/chat/completions/' };
  const { calls, status } = await relay('preview-models', body, preview);
  assert.equal(status, 200);
  assert.equal(calls[0].endpoint, baseURL + '/models');
  assert.deepEqual(calls[0].init.headers, {});
  const next = await relay('preview-models', { provider: 'anthropic', baseURL: baseURL + '/messages', apiKey: 'new' }, preview);
  assert.equal(next.calls[0].endpoint, baseURL + '/models');
  assert.equal(next.calls[0].init.headers['x-api-key'], 'new');
  for (const args of [
    ['models', body], ['models', { apiKey }], ['models', {}, { ...saved, provider: 'pingstream' }],
    ['models', {}, saved, null, { origin: 'https://other.example.com' }],
    ['preview-models', body, saved], ['preview-models', { ...body, model }, preview],
    ['preview-models', { baseURL: 'https://127.0.0.1/v1' }, preview],
    ['preview-models', { ...body, apiKey: 'abc\r\ndef' }, preview],
    ['messages', { ...input, model: 'other' }], ['messages', { ...input, apiKey }],
    ['messages', { ...input, tools: [tools.at(-1)] }], ['messages', { ...input, stream: 1 }],
    ['messages', { ...input, max_tokens: 20000 }], ['messages', { ...input, tools: [{ type: 'web_search' }] }],
  ]) {
    const rejected = await relay(...args);
    assert.ok(rejected.status >= 400);
    assert.equal(rejected.calls.length, 0);
  }
});

test('DeepSeek 官方工具调用及短分类使用非思考模式，续轮不转发推理内容，普通聊天和第三方不变', async () => {
  const model = 'deepseek-flash';
  const call = { type: 'function', id: 'call_1', function: { name: 'searchModules', arguments: '{}' } };
  const first = { ...input, model };
  const next = { ...first, messages: [...input.messages, { role: 'assistant', content: null, tool_calls: [call] },
    { role: 'tool', tool_call_id: call.id, content: '[]' }] };
  const chat = { model, messages: input.messages };
  for (const baseURL of ['https://api.deepseek.com', 'https://api.deepseek.com/v1', 'https://api.deepseek.com.example.com']) {
    const profile = { ...saved, baseURL, model };
    for (const body of [first, next, { ...chat, max_tokens: 16 }, chat]) {
      const result = await relay('messages', body, profile, Response.json(completion('好的')));
      assert.equal(result.status, 200);
      const disabled = new URL(baseURL).hostname === 'api.deepseek.com' && body !== chat;
      assert.deepEqual(JSON.parse(result.calls[0].init.body), disabled ? { ...body, thinking: { type: 'disabled' } } : body);
    }
    assert.equal((await relay('messages', { ...first, thinking: { type: 'disabled' } }, profile)).status, 400);
  }
});

test('自定义服务的纯文本对话支持多轮，未启用工具时双向拒绝工具调用', async () => {
  const [system, user] = input.messages;
  const assistant = { role: 'assistant', content: '你想了解什么？' };
  const messages = [user, assistant, { role: 'user', content: '如何切换模型？' }];
  const openai = { model, messages: [system, ...messages] };
  const plain = await relay('messages', openai, saved, Response.json(completion('打开模型设置。')));
  assert.equal(plain.status, 200);
  assert.deepEqual(JSON.parse(plain.calls[0].init.body), openai);
  const stream = { ...openai, stream: true };
  const live = await relay('messages', stream, saved, events(frame({ content: '打开模型设置。' }, 'stop'), null));
  assert.equal(live.status, 200);
  assert.match(live.out, /打开模型设置。/);
  assert.match(live.out, /\[DONE\]/);
  const anthropic = { model, max_tokens: 4096, system: system.content, messages, stream: true };
  const reply = Response.json({ model, id: 'msg_01', type: 'message', role: 'assistant',
    content: [{ type: 'text', text: '打开模型设置。' }], usage: { input_tokens: 2, output_tokens: 3 }, stop_reason: 'end_turn' });
  const result = await relay('messages', anthropic, { ...saved, provider: 'anthropic' }, reply);
  assert.equal(result.status, 200);
  assert.match(result.out, /message_stop/);

  const call = { type: 'function', id: 'call_1', function: { name: 'searchModules', arguments: '{}' } };
  const withCall = { role: 'assistant', content: null, tool_calls: [call] };
  for (const change of [
    { messages }, { messages: [system, user, assistant] }, { messages: [system, user, user, user] },
    { messages: [system, user, withCall, { role: 'tool', tool_call_id: call.id, content: '[]' }] },
    { messages: [system, user, { ...assistant, tool_calls: [call] }, user] },
    { messages: [system, { role: 'user', content: [{ type: 'image_url', image_url: {} }] }] },
    { tool_choice: 'auto' }, { tools: [] }, { model: 'other' }, { max_tokens: 8193 },
  ]) {
    const denied = await relay('messages', { ...openai, ...change });
    assert.equal(denied.status, 400);
    assert.equal(denied.calls.length, 0);
  }
  const denied = await relay('messages', openai, saved,
    Response.json({ choices: [{ message: withCall, finish_reason: 'tool_calls' }] }));
  assert.equal(denied.status, 502);
  const blocked = await relay('messages', stream, saved, events(frame({ content: '开头' }),
    frame({ tool_calls: [{ ...call, index: 0 }] }, 'tool_calls'), null));
  assert.match(blocked.out, /event: error/);
  assert.doesNotMatch(blocked.out, /searchModules|\[DONE\]/);
});

test('Anthropic 自定义模型名、空密钥和 JSON 转 SSE 均使用同一套消息校验', async () => {
  const query = { model, stream: true, max_tokens: 8192, system: '助手', messages: input.messages.slice(1),
    tools: tools.map(({ function: { name } }) => ({ name, description: name, input_schema: { type: 'object' } })) };
  const upstream = Response.json({ model, id: 'msg_01', type: 'message', role: 'assistant',
    content: [{ type: 'text', text: '好的' }], usage: { input_tokens: 2, output_tokens: 3 }, stop_reason: 'end_turn' });
  const r = await relay('messages', query, { ...saved, provider: 'anthropic', apiKey: '' }, upstream);
  assert.equal(r.status, 200);
  assert.equal(r.calls[0].endpoint, baseURL + '/messages');
  assert.deepEqual(r.calls[0].init.headers, {
    'Content-Type': 'application/json', 'anthropic-version': '2023-06-01', Accept: 'text/event-stream',
  });
  assert.match(r.out, /好的/);
  assert.match(r.out, /event: message_stop/);
});

test('OpenAI 只返回有效对话字段，不透传错误、超限正文、密钥或推理元数据', async () => {
  const reply = completion('好的');
  reply.choices[0].message.reasoning_content = apiKey;
  const r = await relay('messages', input, saved, Response.json(reply));
  assert.equal(r.status, 200);
  assert.equal(r.calls[0].endpoint, baseURL + '/chat/completions');
  assert.deepEqual(JSON.parse(r.calls[0].init.body), input);
  assert.deepEqual(JSON.parse(r.out).choices[0].message, { role: 'assistant', content: '好的' });
  for (const upstream of [
    Response.json({ error: apiKey }, { status: 429 }), Response.json({ error: apiKey }),
    Response.json(completion(apiKey)), Response.json(completion('x'.repeat(2_000_000))),
    Response.json({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', tool_calls: [{
      id: 'call_1', type: 'function', function: { name: 'proposeAction', arguments: '{"title":"\\u0073k-test-server-only"}' },
    }] } }] }),
  ]) {
    const result = await relay('messages', input, saved, upstream);
    assert.ok([429, 502].includes(result.status));
    assert.ok(!result.out.includes(apiKey));
  }
});

test('OpenAI 流忽略私有字段，拦截跨事件的密钥，截断或非法工具不得完成', async () => {
  const stream = { ...input, stream: true };
  const result = await relay('messages', stream, saved,
    events(frame({ role: 'assistant', reasoning_content: apiKey }), frame({ content: '你好' }), frame({}, 'stop'), null));
  assert.equal(result.status, 200);
  assert.ok(!result.out.includes(apiKey));
  assert.match(result.out, /你好/);
  assert.match(result.out, /data: \[DONE\]/);
  for (const upstream of [
    events(frame({ content: '前言sk-test-' }), frame({ content: 'server-only' }), frame({}, 'stop'), null),
    events(frame({ content: '前言' }), frame({}, 'stop')),
    events(frame({ content: '前言' }), frame({ tool_calls: [{ index: 0, type: 'function', id: 'call_1',
      function: { name: 'other', arguments: '{}' } }] }, 'tool_calls'), null),
  ]) {
    const r = await relay('messages', stream, saved, upstream);
    assert.match(r.out, /event: error/);
    assert.doesNotMatch(r.out, /sk-test|server-only|\[DONE\]|"other"/);
  }
});

test('真实 OpenAI SDK 通过模拟代理完成多轮工具调用，支持增量、普通 JSON 和忽略 stream 的网关', async () => {
  for (const kind of ['sse', 'json', 'fallback']) {
    let count = 0;
    const call = { type: 'function', id: 'call_1', function: { name: 'searchModules', arguments: '{"query":"通知"}' } };
    const result = await writeAction({
      config: account, catalog: {}, mode: 'auto', context: {}, prompt: '测试', streaming: kind !== 'json',
    }, { fetcher: async (path, init) => {
      assert.equal(path, '/api/agent/custom/messages');
      assert.equal(init.headers['X-Quicker-Profile'], account.profileId);
      const request = JSON.parse(init.body);
      count++;
      const upstream = count === 1 ? (kind === 'sse' ? events(
        frame({ tool_calls: [{ ...call, index: 0, function: { name: 'searchModules', arguments: '{"query":' } }] }),
        frame({ tool_calls: [{ index: 0, function: { arguments: '"通知"}' } }] }, 'tool_calls'), null)
        : Response.json({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', tool_calls: [call] } }] }))
        : Response.json(completion('请补充具体内容'));
      const result = await relay('messages', request, saved, upstream);
      assert.equal(result.status, 200, result.out);
      return new Response(result.out, { status: result.status, headers: result.headers });
    } });
    assert.equal(result.reply, '请补充具体内容');
    assert.equal(count, 2);
  }
});

test('账号模型只回进度后，OpenAI 和 Anthropic 均能通过原代理补交，不回传进度或私密推理', async () => {
  const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url)));
  const plan = { title: '通知', steps: [{ runner: 'sys:notify', inputs: { msg: '你好' } }] };
  const proposal = { operation: 'new', ...plan };
  const progress = '现在提交提议供你检查。';
  function upstream(provider, first) {
    if (provider === 'openai') {
      if (first) return completion(progress);
      const call = { type: 'function', id: 'p1', function: { name: 'proposeAction', arguments: JSON.stringify(proposal) } };
      return { choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', tool_calls: [call] } }] };
    }
    return { model, id: 'msg_01', type: 'message', role: 'assistant', usage: { input_tokens: 2, output_tokens: 3 },
      stop_reason: first ? 'end_turn' : 'tool_use', content: first ? [{ type: 'thinking', thinking: '私密片段' },
        { type: 'text', text: progress }] : [{ type: 'tool_use', id: 'p1', name: 'proposeAction', input: proposal }] };
  }
  for (const provider of ['openai', 'anthropic']) {
    const calls = [];
    const result = await writeAction({
      config: { ...account, provider }, catalog, mode: 'auto', context: {}, prompt: '随便写个动作', streaming: true,
    }, { fetcher: async (path, init) => {
      const request = JSON.parse(init.body);
      calls.push(request);
      assert.ok(calls.length <= 2);
      const response = upstream(provider, calls.length === 1);
      const r = await relay('messages', request, { ...saved, provider }, Response.json(response));
      assert.equal(r.status, 200, r.out);
      return new Response(r.out, { status: r.status, headers: r.headers });
    } });
    assert.deepEqual(result.plan, plan, provider);
    assert.equal(calls.length, 2);
    assert.doesNotMatch(JSON.stringify(calls[1]), /私密片段|现在提交提议供你检查/);
  }
});

test('真实 Anthropic SDK 用配置指定的模型和路径，兼容普通与流式返回', async () => {
  for (const streaming of [false, true]) {
    const provider = 'anthropic';
    const result = await writeAction({
      config: { ...account, provider }, catalog: {}, mode: 'auto', context: {}, prompt: '测试', streaming,
    }, { fetcher: async (path, init) => {
      assert.equal(path, '/api/agent/custom/messages');
      const upstream = Response.json({ model, id: 'msg_01', type: 'message', role: 'assistant',
        content: [{ type: 'text', text: '请补充具体内容' }], usage: { input_tokens: 2, output_tokens: 3 }, stop_reason: 'end_turn' });
      const r = await relay('messages', JSON.parse(init.body), { ...saved, provider }, upstream);
      assert.equal(r.status, 200, r.out);
      assert.equal(r.calls[0].endpoint, baseURL + '/messages');
      assert.equal(r.calls[0].init.headers['x-api-key'], apiKey);
      return new Response(r.out, { status: r.status, headers: r.headers });
    } });
    assert.equal(result.reply, '请补充具体内容');
  }
});
