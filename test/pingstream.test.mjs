import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createAnthropic } from '@ai-sdk/anthropic';
import { writeAction } from '../agent/engine.mjs';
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
  fetcher = async () => Response.json({ data: [{ id: model }] }), onWrite,
} = {}) {
  const request = Object.assign(Readable.from([Buffer.from(raw)]), {
    method, url, headers: { origin, host: 'studio.example', 'content-type': 'application/json', ...headers },
  });
  const result = { calls: [] };
  response.writeHead = (status, output) => Object.assign(result, { status, headers: output });
  response.write = (chunk) => {
    result.sse = (result.sse ?? '') + chunk;
    return onWrite?.(chunk);
  };
  response.end = (chunk) => {
    if (result.sse !== undefined) result.sse += chunk ?? '';
    else result.body = JSON.parse(chunk);
  };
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

test('检索后可以只提供 proposeAction，首轮和其他工具组合仍受原白名单限制', async () => {
  const [search, describe, propose] = tools;
  const final = { ...input, tools: [propose] };
  const proposal = { ...use, name: 'proposeAction', input: { title: '通知', steps: [{ runner: 'sys:notify' }] } };
  const result = await relay({
    path: messages, body: final, fetcher: async () => Response.json({ ...answer, content: [proposal] }),
  });
  assert.equal(result.status, 200);
  assert.equal(result.calls.length, 1);
  assert.deepEqual(JSON.parse(result.calls[0].options.body), final);
  assert.deepEqual(result.body.content, [proposal]);

  for (const change of [
    { messages: input.messages.slice(0, 1) }, { messages: input.messages.slice(0, 2) },
    { tools: [search] }, { tools: [describe] },
    { tools: [search, describe] }, { tools: [search, propose] }, { tools: [describe, propose] },
    { tools: [propose, propose, propose] }, { tools: [search, describe, describe] },
    { tools: [{ ...propose, name: 'unknown' }] }, { tools: [{ ...propose, type: 'web_search' }] },
    { tool_choice: { type: 'tool', name: 'proposeAction' } },
  ]) {
    const denied = await relay({ path: messages, body: { ...final, ...change } });
    assert.equal(denied.status, 400);
    assert.equal(denied.calls.length, 0);
  }
});

test('仅提交方案时，最近一轮工具调用和结果必须按 ID 一一对应，允许并行查阅与校验重试', async () => {
  const [prompt, assistant, response] = input.messages;
  const result = response.content[0];
  const parallel = { ...use, id: 'toolu_02', name: 'describeModules', input: { keys: ['sys:notify'] } };
  const calls = { role: 'assistant', content: [{ type: 'text', text: '查阅模块' }, use, parallel] };
  const output = { ...result, tool_use_id: parallel.id, content: [{ type: 'text', text: '通知' }] };
  const results = { role: 'user', content: [output, result] };
  const proposal = { ...use, name: 'proposeAction', id: 'toolu_03', input: { steps: [] } };
  const retry = { role: 'user', content: [{ ...result, tool_use_id: proposal.id, content: '{"valid":false}' }] };
  const send = (history) => relay({
    path: messages, body: { ...input, tools: [tools[2]], messages: history },
    fetcher: async () => Response.json({ ...answer, content: [{ ...proposal, id: 'toolu_04' }] }),
  });
  assert.equal((await send([prompt, calls, results])).status, 200);
  assert.equal((await send([prompt, calls, results, { role: 'assistant', content: [proposal] }, retry])).status, 200);
  const text = { role: 'assistant', content: '普通对话' };
  for (const history of [
    [prompt, text, prompt],
    [prompt, text, response],
    [prompt, assistant, prompt],
    [prompt, assistant, retry],
    [prompt, calls, response],
    [prompt, assistant, { role: 'user', content: [result, result] }],
    [prompt, { role: 'assistant', content: [use, use] }, response],
    [prompt, assistant, text, response],
    [prompt, assistant, response, assistant, response],
    [prompt, assistant, response, text, prompt],
    [prompt, assistant, retry, calls, results],
  ]) {
    const denied = await send(history);
    assert.equal(denied.status, 400);
    assert.equal(denied.calls.length, 0);
  }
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

test('拒绝切换账号配置模型、非法流式标志、非本地工具、远程内容块和嵌套的工具结果附件', async () => {
  const file = { type: 'document', source: { type: 'url', url: 'https://other.example' } };
  for (const change of [
    { model: 'claude-haiku-4-5' }, { model: 'claude-/bad' }, { stream: 'true' }, { stream: 1 }, { max_tokens: 8193 },
    { url: 'https://other.example' }, { mcp_servers: [] }, { tools: [] }, { tools: [...tools, { type: 'web_search' }] },
    { tools: [{ ...tools[0], type: 'web_search' }, ...tools.slice(1)] },
    { tools: [{ ...tools[0], eager_input_streaming: true }, ...tools.slice(1)] },
    { stream: true, tools: [{ ...tools[0], eager_input_streaming: 'true' }, ...tools.slice(1)] },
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

const begin = { type: 'message_start', message: { ...answer, content: [], stop_reason: null,
  usage: { input_tokens: 7, output_tokens: 0, trace: 'private-usage' }, trace: 'private-message' } };
const start = (index, content_block = { type: 'text', text: '' }) => ({ type: 'content_block_start', index, content_block });
const delta = (index, text) => ({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
const partial = (index, partial_json) => ({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json } });
const end = (index) => ({ type: 'content_block_stop', index });
const finish = (stop_reason = 'end_turn') => ({ type: 'message_delta',
  delta: { stop_reason, stop_sequence: 'private-stop' }, usage: { output_tokens: 13, trace: 'private-usage' } });
const stop = { type: 'message_stop' };
const frame = (event) => 'event: ' + event.type + '\r\ndata: ' + JSON.stringify(event) + '\r\n\r\n';
const sseResponse = (body) => new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
const streaming = (body, options) => relay({ path: messages, body: { ...input, stream: true },
  fetcher: async () => sseResponse(Array.isArray(body) ? body.map(frame).join('') : body), ...options });
const eventsOf = (sse) => sse.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)));

async function sdkParts(sse) {
  const provider = createAnthropic({ authToken: 'mock', baseURL: 'https://sdk.example.invalid/v1',
    fetch: async () => sseResponse(sse) });
  const { stream } = await provider(model).doStream({ prompt: [input.messages[0]] });
  return Array.fromAsync(stream);
}

test('PingStream 普通对话保留多轮文本和流式返回，未启用工具时不接受工具调用', async () => {
  const user = { role: 'user', content: '怎么用？' };
  const assistant = { role: 'assistant', content: [{ type: 'text', text: '先打开设置。' }] };
  const chat = { model, system: input.system, max_tokens: 4096, messages: [user, assistant, user] };
  const reply = { ...answer, content: [{ type: 'text', text: '选择模型。' }], stop_reason: 'end_turn' };
  const r = await relay({ path: messages, body: chat, fetcher: () => Response.json(reply) });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.calls[0].options.body), chat);
  assert.deepEqual(r.body, reply);
  const options = { body: { ...chat, stream: true } };
  const live = await streaming([begin, start(0), delta(0, '选择模型。'), end(0), finish(), stop], options);
  assert.match(live.sse, /选择模型。/);
  assert.match(live.sse, /message_stop/);

  for (const change of [
    { messages: [assistant] }, { messages: [user, assistant] }, { messages: [user, user, user] },
    { messages: input.messages }, { messages: [input.messages[2]] }, { system: [use] },
    { messages: [user, { ...assistant, content: [use] }, user] },
    { tool_choice: { type: 'auto' } }, { tools: [] }, { model: 'claude-other' }, { max_tokens: 8193 },
  ]) {
    const denied = await relay({ path: messages, body: { ...chat, ...change } });
    assert.equal(denied.status, 400);
    assert.equal(denied.calls.length, 0);
  }
  for (const invalid of [answer, { ...reply, stop_reason: 'tool_use' }]) {
    const denied = await relay({ path: messages, body: chat, fetcher: () => Response.json(invalid) });
    assert.equal(denied.status, 502);
  }
  const denied = await streaming([begin, start(0, use)], options);
  assert.match(denied.sse, /event: error/);
  assert.doesNotMatch(denied.sse, /searchModules|message_stop/);
});

test('上游仍在生成时即转发 UTF-8 增量，跳过推理和元数据，工具参数按块送入真实 SDK', { timeout: 5000 }, async () => {
  let controller;
  const source = new ReadableStream({ start(c) { controller = c; } });
  const first = Promise.withResolvers();
  const result = streaming(source, { onWrite(chunk) { if (chunk.includes('你好')) first.resolve(); } });
  const prefix = ': private-comment\r\n\r\n' + [
    begin, { type: 'ping', trace: 'private-ping' },
    start(0, { type: 'thinking', thinking: 'private-thought' }),
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'private-analysis' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'private-signature' } },
    end(0), start(1), { ...delta(1, '你好'), trace: 'private-text' },
  ].map(frame).join('');
  // 刻意把中文字符和 CRLF 拆散，后半段必须在收到第一条增量后才送出。
  for (const byte of Buffer.from(prefix)) controller.enqueue(Uint8Array.of(byte));
  await first.promise;
  controller.enqueue(Buffer.from([
    delta(1, '，世界'), end(1), start(2, { ...use, input: {}, trace: 'private-tool' }),
    partial(2, '{"query":'), partial(2, '"通知"}'), end(2), finish('tool_use'), stop,
  ].map(frame).join('').replaceAll('\r\n', '\n')));
  controller.close();
  const { status, sse, calls, headers } = await result;
  assert.equal(status, 200);
  assert.equal(headers['X-Accel-Buffering'], 'no');
  assert.match(headers['Content-Type'], /^text\/event-stream/);
  assert.equal(JSON.parse(calls[0].options.body).stream, true);
  assert.equal(calls[0].options.headers.Accept, 'text/event-stream');
  assert.doesNotMatch(sse, /private-|thinking|signature|trace/);
  const events = eventsOf(sse);
  assert.deepEqual(events.filter((e) => e.type === 'content_block_start').map((e) => e.index), [0, 1]);
  assert.deepEqual(events.filter((e) => e.delta?.partial_json).map((e) => e.delta.partial_json), ['{"query":', '"通知"}']);
  assert.deepEqual(events.at(-2).usage, { output_tokens: 13 });
  const parts = await sdkParts(sse);
  assert.deepEqual(parts.filter((p) => p.type === 'text-delta').map((p) => p.delta), ['你好', '，世界']);
  const call = parts.find((p) => p.type === 'tool-call');
  assert.equal(call.toolName, use.name);
  assert.deepEqual(JSON.parse(call.input), use.input);
  assert.equal(parts.at(-1).finishReason.unified, 'tool-calls');
});

test('上游返回 JSON 时只将已校验的正文与工具调用转换成标准 SSE', async () => {
  const json = { ...answer, content: [{ type: 'thinking', thinking: apiKey },
    { type: 'text', text: '查询中', trace: apiKey }, use], trace: apiKey };
  const { status, sse } = await streaming(null, { fetcher: async () => Response.json(json) });
  assert.equal(status, 200);
  assert.ok(!sse.includes(apiKey));
  const parts = await sdkParts(sse);
  assert.equal(parts.find((p) => p.type === 'text-delta').delta, '查询中');
  assert.deepEqual(JSON.parse(parts.find((p) => p.type === 'tool-call').input), use.input);
  assert.equal(parts.at(-1).type, 'finish');
  for (const status of [400, 422, 429, 500]) {
    const denied = await streaming(null, { fetcher: async () => Response.json({ message: apiKey }, { status }) });
    assert.equal(denied.status, status);
    assert.equal(denied.sse, undefined);
    assert.ok(!JSON.stringify(denied.body).includes(apiKey));
  }
});

test('流中断、乱序、错误事件和非法工具参数均终止为通用错误，不向 SDK 发送成功结束标记', async () => {
  const text = [begin, start(0), delta(0, '部分文字')];
  const tool = start(0, { ...use, input: {} });
  for (const body of [
    [...text, end(0), finish()], [...text, end(0), stop], [...text, finish(), stop],
    [...text, { type: 'error', error: { type: 'upstream', message: apiKey } }, end(0), finish(), stop],
    [begin, start(1)], [begin, tool, delta(0, 'private-mismatch')],
    [begin, tool, partial(0, '{"query":'), end(0), finish('tool_use'), stop],
    [begin, start(0, { ...use, name: 'remoteTool' })], [begin, start(0, { type: 'server_tool_use' })],
    [begin, start(0), delta(0, '<thi'), delta(0, 'nk>private-mismatch</think>')],
    [begin, start(0), partial(0, 'private-mismatch')], frame(begin) + 'event: error\ndata: {}\n\n',
    frame(begin) + 'data: malformed\n\n',
  ]) {
    const { sse } = await streaming(body);
    const events = eventsOf(sse);
    assert.equal(events.at(-1).type, 'error');
    assert.equal(events.at(-1).error.message, 'PingStream 请求失败。');
    assert.ok(!sse.includes(apiKey));
    assert.doesNotMatch(sse, /message_stop|message_delta|remoteTool|private-mismatch|malformed/);
  }
  const parts = await sdkParts((await streaming(text)).sse);
  assert.ok(parts.some((p) => p.type === 'error'));
  assert.ok(!parts.some((p) => p.type === 'finish'));
});

test('流式响应严格遵循本轮开放的工具名和总大小限制，跨块凭据不可回传', async () => {
  const restricted = { ...input, tools: [tools[2]], stream: true };
  const denied = await streaming([begin, start(0, use)], { body: restricted });
  assert.match(denied.sse, /event: error/);
  assert.doesNotMatch(denied.sse, /searchModules/);
  const fallback = await streaming(null, { body: restricted, fetcher: () => Response.json(answer) });
  assert.equal(fallback.status, 502);
  const oversized = await streaming('data: ' + 'a'.repeat(2_000_001));
  assert.equal(oversized.status, 502);
  for (const events of [
    [begin, start(0), delta(0, 'prefix sk-test-'), delta(0, 'server-only')],
    [begin, start(0, { ...use, input: {} }), partial(0, '{"query":"sk-te'), partial(0, 'st-server-only"}')],
    [begin, start(0, { ...use, input: {} }), partial(0, '{"query":"\\u0073k-test-server-only"}'), end(0)],
  ]) {
    const { sse } = await streaming(events);
    assert.match(sse, /event: error/);
    assert.doesNotMatch(sse, /sk-te|server-only|message_stop/);
  }
});

test('下游写入缓慢时等待 drain，上游超时或读流异常不回传内部错误', { timeout: 3000 }, async () => {
  const response = new EventEmitter();
  const first = Promise.withResolvers();
  let count = 0;
  const running = streaming([begin, start(0), delta(0, '可见'), end(0), finish(), stop], {
    response, onWrite() { if (++count === 1) { first.resolve(); return false; } },
  });
  await first.promise;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(count, 1);
  response.emit('drain');
  assert.equal(eventsOf((await running).sse).at(-1).type, 'message_stop');
  const failure = await streaming(null, { fetcher: () => { throw new DOMException(apiKey, 'TimeoutError'); } });
  assert.equal(failure.status, 504);
  assert.ok(!JSON.stringify(failure.body).includes(apiKey));
  let controller;
  const source = new ReadableStream({ start(c) { controller = c; c.enqueue(Buffer.from(frame(begin))); } });
  const broken = await streaming(source, { onWrite() { controller.error(new Error(apiKey)); } });
  assert.equal(eventsOf(broken.sse).at(-1).type, 'error');
  assert.ok(!broken.sse.includes(apiKey));
});

test('客户端在 SSE 期间断开后取消正在读取的上游', { timeout: 3000 }, async () => {
  const response = new EventEmitter();
  const cancelled = Promise.withResolvers();
  const source = new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from(frame(begin))); },
    cancel() { cancelled.resolve(); },
  });
  const { calls, sse } = await streaming(source, {
    response, onWrite() { response.destroyed = true; response.emit('close'); },
  });
  await cancelled.promise;
  assert.equal(calls[0].options.signal.aborted, true);
  assert.doesNotMatch(sse, /message_stop|event: error/);
});

test('账号模型返回 refusal 时不再请求模型，独立自由演示明确展示拒绝原因及本地来源', async () => {
  const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url)));
  const config = { provider: 'pingstream', model, sessionTag: 'a'.repeat(22), baseURL: 'https://api.pingstream.online' };
  for (const prompt of ['写个动作，随便写', '随便写个动作']) {
    const activity = [];
    let calls = 0;
    const result = await writeAction({ config, catalog, mode: 'auto', allowedModes: ['new'],
      context: { title: '', scope: '', variables: [], steps: [] }, streaming: true, prompt }, {
      activity: (event) => activity.push(event),
      fetcher: async (path, init) => {
        assert.equal(++calls, 1);
        const r = await relay({ path, body: JSON.parse(init.body),
          fetcher: () => sseResponse([begin, start(0), end(0), finish('refusal'), stop].map(frame).join('')) });
        return new Response(r.sse, { status: r.status, headers: r.headers });
      },
    });
    assert.equal(calls, 1);
    assert.equal(result.operation, 'new');
    assert.equal(result.localExample, true);
    assert.match(result.reply, /拒绝.*本地示例/);
    assert.equal(result.plan.steps.length, 1);
    assert.equal(result.plan.steps[0].runner, 'sys:notify');
    assert.ok(result.plan.steps[0].inputs.msg);
    assert.deepEqual(activity.map((e) => e.type), ['expert', 'hints', 'round', 'declined', 'validated']);
  }
});

test('账号流正常结束但文本为空时，保留原请求改用普通 JSON 编写，实际通知内容由模型给出', async () => {
  const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url)));
  const config = { provider: 'pingstream', model: 'claude-opus-5-5', sessionTag: 'a'.repeat(22), baseURL: 'https://api.pingstream.online' };
  const plan = { title: '午休', steps: [{ runner: 'sys:notify', inputs: { msg: '起来走一走' } }] };
  for (const blank of ['', '  \n']) {
    const calls = [], activity = [];
    const result = await writeAction({ config, catalog, mode: 'auto', context: {}, streaming: true,
      prompt: '写个动作，提醒我起来走一走' }, {
      activity: (event) => activity.push(event),
      fetcher: async (path, init) => {
        const body = JSON.parse(init.body);
        calls.push(body);
        assert.ok(calls.length <= 2);
        const upstream = calls.length === 1
          ? sseResponse([begin, start(0), delta(0, blank), end(0), finish(), stop].map(frame).join(''))
          : Response.json({ ...answer, stop_reason: 'end_turn',
            content: [{ type: 'text', text: JSON.stringify({ operation: 'new', ...plan }) }] });
        const r = await relay({ path, body, credentials: { apiKey, model: config.model }, fetcher: () => upstream });
        assert.equal(r.status, 200);
        return new Response(r.sse ?? JSON.stringify(r.body), { status: r.status, headers: r.headers });
      },
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].stream, true);
    assert.ok(calls[0].tools.length);
    assert.ok(!calls[1].stream && !calls[1].tools && !calls[1].tool_choice);
    assert.deepEqual(calls[1].messages, calls[0].messages);
    assert.deepEqual(result.plan, plan);
    assert.equal(result.operation, 'new');
    assert.equal(result.usage, 29);
    assert.deepEqual(activity.filter((e) => e.type === 'round').map((e) => e.round), [1, 2]);
    assert.ok(activity.some((e) => e.type === 'empty'));
    assert.ok(activity.some((e) => e.type === 'validated' && e.fromText));
    assert.doesNotMatch(JSON.stringify(activity), /起来走一走|sk-test-server-only/);
  }
});

test('真实工具循环仅在首轮 HTTP 400/422 时回退，工具块完成后断流也不应用或重放', async () => {
  const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url)));
  const config = { provider: 'pingstream', model, sessionTag: 'a'.repeat(22), baseURL: 'https://api.pingstream.online' };
  const tool = { ...use, name: 'proposeAction', input: { operation: 'new', title: '提醒',
    steps: [{ runner: 'sys:notify', inputs: { msg: 'OK' } }] } };
  for (const scenario of ['stream', 'truncated', 400, 422, 503]) {
    const calls = [];
    const fetcher = async (path, options) => {
      assert.equal(path, messages);
      const result = await relay({ path, body: JSON.parse(options.body), fetcher: (_, init) => {
        const request = JSON.parse(init.body);
        const streaming = request.stream === true;
        calls.push(streaming);
        if (!streaming) return Response.json({ ...answer, content: [tool] });
        if (typeof scenario === 'number') return Response.json({ error: apiKey }, { status: scenario });
        const current = scenario === 'stream' && calls.length <= 4
          ? { ...use, id: 'toolu_lookup_' + calls.length, name: 'describeModules', input: { keys: ['sys:notify'] } }
          : tool;
        if (calls.length === 5) assert.deepEqual(request.tools.map((t) => t.name), ['proposeAction']);
        const events = [begin, start(0, { ...current, input: {} }), partial(0, JSON.stringify(current.input)),
          end(0), finish('tool_use')];
        return sseResponse([...events, ...(scenario === 'stream' ? [stop] : [])].map(frame).join(''));
      } });
      return new Response(result.sse ?? JSON.stringify(result.body), { status: result.status, headers: result.headers });
    };
    const run = writeAction({ config, catalog, mode: 'auto', allowedModes: ['new'], context: { variables: [] },
      prompt: '显示通知', streaming: true }, { fetcher });
    if (scenario === 'truncated' || scenario === 503) await assert.rejects(run);
    else assert.equal((await run).plan.title, '提醒');
    assert.deepEqual(calls, scenario === 'stream' ? Array(5).fill(true)
      : [400, 422].includes(scenario) ? [true, false] : [true]);
  }
});
