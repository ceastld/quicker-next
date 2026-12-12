import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { relayPingStream } from '../pingstream.mjs';

const origin = 'https://studio.example';
const models = '/api/agent/pingstream/models';
const messages = '/api/agent/pingstream/messages';
const model = 'claude-sonnet-4-6';
const apiKey = 'sk-test-server-only';
const use = { type: 'tool_use', id: 'toolu_01', name: 'searchModules', input: { query: '通知' } };
const tools = ['searchModules', 'describeModules', 'proposeAction'].map((name) => ({
  name, description: name, input_schema: { type: 'object', properties: {} },
}));
const input = {
  model, max_tokens: 8192, system: [{ type: 'text', text: '编写助手' }], tools, tool_choice: { type: 'auto' },
  messages: [
    { role: 'user', content: [{ type: 'text', text: '显示通知' }] },
    { role: 'assistant', content: [use] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: '[]' }] },
  ],
};
const answer = {
  id: 'msg_01', model, type: 'message', role: 'assistant', content: [use],
  stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: 7, output_tokens: 2 },
};

// 只走内存中的请求流，所有测试均注入模拟上游。
async function relay({
  path = models, url = path, method = 'POST', body = {}, raw = JSON.stringify(body), headers,
  credentials = { apiKey, model }, response = new EventEmitter(),
  fetcher = async () => Response.json({ data: [{ id: model }] }),
} = {}) {
  const request = Object.assign(Readable.from([Buffer.from(raw)]), {
    method, url, headers: { origin, host: 'studio.example', 'content-type': 'application/json', ...headers },
  });
  const result = { calls: [] };
  response.writeHead = (status, output) => Object.assign(result, { status, headers: output });
  response.end = (json) => { result.body = JSON.parse(json); };
  await relayPingStream(request, response, path, origin, credentials, (endpoint, options) => {
    result.calls.push({ endpoint, options });
    return fetcher(endpoint, options);
  });
  return result;
}

test('模型列表仅使用服务器解密的凭据，过滤非 Claude、非法 ID 和额外字段', async () => {
  const { status, calls, headers, body } = await relay({
    headers: {
      authorization: 'Bearer browser', cookie: 'quicker_session=fake', 'x-quicker-session': 'tab',
      'x-api-key': 'browser', 'anthropic-beta': 'untrusted', 'anthropic-version': 'untrusted',
    },
    fetcher: async () => Response.json({
      data: [{ id: model, debug: apiKey }, { id: 'claude-../x' }, { id: 'claude-x\n' }, { id: 'other' }, null],
    }, { headers: { 'set-cookie': 'untrusted=1' } }),
  });
  assert.equal(status, 200);
  assert.deepEqual(body, { data: [{ id: model }] });
  assert.deepEqual(headers, { 'Content-Type': 'application/json; charset=utf-8' });
  assert.equal(calls.length, 1);
  const [{ endpoint, options }] = calls;
  assert.equal(endpoint, 'https://api.pingstream.online/v1/models');
  assert.equal(options.method, 'GET');
  assert.equal(options.body, undefined);
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'error');
  assert.deepEqual(options.headers, { Authorization: 'Bearer ' + apiKey, 'anthropic-version': '2023-06-01' });
});

test('消息仅向固定接口转发本账号的文本和工具交互，清理响应元数据', async () => {
  const { status, calls, body } = await relay({
    path: messages, body: input, headers: { 'content-type': 'application/json; charset=utf-8' },
    fetcher: async () => Response.json({ ...answer, trace: apiKey, usage: { ...answer.usage, trace: apiKey } }),
  });
  assert.equal(status, 200);
  assert.deepEqual(body, answer);
  const [{ endpoint, options }] = calls;
  assert.equal(endpoint, 'https://api.pingstream.online/v1/messages');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.equal(options.signal.aborted, false);
  assert.deepEqual(JSON.parse(options.body), input);
  assert.deepEqual(options.headers, {
    Authorization: 'Bearer ' + apiKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json',
  });
});

test('拒绝非同源、替代路径、客户端提供的凭据和配置、错误或超限的 JSON', async () => {
  for (const [args, expected] of [
    [{ method: 'GET' }, 405], [{ path: models + '/extra' }, 404], [{ url: models + '?url=elsewhere' }, 404],
    [{ headers: { origin: 'https://other.example' } }, 403], [{ headers: { host: 'other.example' } }, 403],
    [{ credentials: null, headers: { authorization: 'Bearer browser' } }, 401],
    [{ credentials: { apiKey: 'value\nInjected: header' } }, 401],
    [{ headers: { 'content-type': 'text/plain' } }, 415], [{ headers: { 'content-encoding': 'gzip' } }, 415],
    [{ raw: '{' }, 400], [{ body: [] }, 400], [{ body: { baseURL: 'https://other.example' } }, 400],
    [{ raw: ' '.repeat(1025) }, 413], [{ path: messages, headers: { 'content-length': '1048577' } }, 413],
  ]) {
    const result = await relay(args);
    assert.equal(result.status, expected);
    assert.equal(result.calls.length, 0);
    assert.equal(result.body.type, 'error');
  }
});

test('拒绝切换账号配置模型、流式、非本地工具、远程内容块和嵌套的工具结果附件', async () => {
  const file = { type: 'document', source: { type: 'url', url: 'https://other.example' } };
  for (const change of [
    { model: 'claude-haiku-4-5' }, { model: 'claude-/bad' }, { stream: true }, { max_tokens: 8193 },
    { url: 'https://other.example' }, { mcp_servers: [] }, { tools: [] }, { tools: [...tools, { type: 'web_search' }] },
    { tools: [{ ...tools[0], type: 'web_search' }, ...tools.slice(1)] },
    { tools: [{ ...tools[0], input_schema: { type: 'object', $ref: file.source.url } }, ...tools.slice(1)] },
    { messages: [{ role: 'user', content: [file] }] },
    { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: [file] }] }] },
    { messages: [...input.messages, { role: 'assistant', content: [{ ...use, name: 'unknown' }] }] },
  ]) {
    const result = await relay({ path: messages, body: { ...input, ...change } });
    assert.equal(result.status, 400);
    assert.equal(result.calls.length, 0);
  }
});

test('转发器不透传上游错误、重定向、超限、异常或成功消息中的密钥', async () => {
  for (const [fetcher, expected] of [
    [() => Response.json({ error: apiKey }, { status: 403 }), 403],
    [() => Response.json({ error: apiKey }, { status: 429 }), 429],
    [() => Response.redirect('https://other.example'), 502],
    [() => Response.json({ type: 'error', error: { message: apiKey } }), 502],
    [() => Response.json({ ...answer, content: [{ type: 'text', text: 'Bearer ' + apiKey }] }), 502],
    [() => Response.json({ ...answer, content: [{ ...use, input: { query: apiKey } }] }), 502],
    [() => Response.json({ ...answer, id: 'msg/invalid' }), 502],
    [() => Response.json({ ...answer, debug: 'x'.repeat(2_000_001) }), 502],
    [() => new Response(apiKey, { headers: { 'content-type': 'text/event-stream' } }), 502],
    [() => { throw new Error(apiKey); }, 502],
    [() => { throw new DOMException(apiKey, 'TimeoutError'); }, 504],
  ]) {
    const result = await relay({ path: messages, body: input, fetcher });
    assert.equal(result.status, expected);
    assert.equal(result.calls.length, 1);
    assert.equal(result.body.type, 'error');
    assert.equal(result.body.error.message, 'PingStream 请求失败。');
    assert.equal(JSON.stringify(result.body).includes(apiKey), false);
  }
});

test('并发满时不访问上游，断开连接后取消上游并释放名额', async () => {
  const connections = Array.from({ length: 12 }, () => new EventEmitter());
  const pending = connections.map((response) => relay({
    response, fetcher: (_, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  }));
  await new Promise((resolve) => setImmediate(resolve));
  try {
    const result = await relay();
    assert.equal(result.status, 429);
    assert.equal(result.calls.length, 0);
  } finally {
    for (const connection of connections) connection.emit('close');
    await Promise.all(pending);
  }
  assert.equal((await relay()).status, 200);
});
