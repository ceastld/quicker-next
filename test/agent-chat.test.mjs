import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { accountModels, defaultModel } from '../account-models.mjs';
import { createAgentAccounts } from '../agent-accounts.mjs';
import { AgentProblem, chat, routeAction } from '../agent/engine.mjs';
import { mockWorkspace } from '../fixtures/workspace.mjs';

const config = { baseURL: 'https://models.example.com/v1', model: 'org/assistant:1.2', apiKey: 'test-local-key' };
const input = { config, prompt: '解释一下这份 JSON。' };
const json = '{"mode":"new","steps":[],"reply":"仅一段文字"}';
const history = [1, 2, 3, 4].flatMap((i) => [
  { role: 'user', text: '用户' + i }, { role: 'assistant', text: '回答' + i },
]);

function completion(content, finish_reason = 'stop') {
  return Response.json({
    object: 'chat.completion', model: config.model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason }],
    usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
  });
}

test('通用聊天只带最近三轮对话，无工具、动作目录或隐式附件，JSON 原文作为回复', async () => {
  let request;
  const result = await chat({ ...input, history, locale: 'en', catalog: { private: '目录内容' }, previous: '上个方案' }, {
    fetcher: async (url, init) => {
      request = { url, init, messages: JSON.parse(init.body).messages };
      return completion('<think>内部</think>' + json);
    },
  });
  assert.deepEqual(result, { reply: json, usage: 5 });
  const { url, init, messages } = request;
  assert.equal(url, config.baseURL + '/chat/completions');
  assert.equal(init.credentials, 'omit');
  assert.equal(init.redirect, 'error');
  assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + config.apiKey);
  assert.doesNotMatch(init.body, /test-local-key|目录内容|上个方案|proposeAction|searchModules|describeModules|tool_choice|"tools"/);
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /English/);
  assert.match(messages[0].content, /Quicker 自动化动作.*@写动作/);
  assert.deepEqual(messages.slice(1), [
    ...history.slice(2).map(({ role, text }) => ({ role, content: text })), { role: 'user', content: input.prompt },
  ]);
});

test('专家分类只看当前用户消息，低预算纯文本单次请求，只接受正常结束的严格 WRITE', async () => {
  const request = { ...input, prompt: '来一个动作看看效果', streaming: true, history, context: { text: '私密附件' },
    catalog: { secret: '私密目录' }, previous: '上一方案', previousIssue: '私密诊断' };
  for (const [content, finish, write] of [
    [' \nWRITE\t', 'stop', true], ['WRITE', 'length', false], ['WRITE', 'content_filter', false],
    ['CHAT', 'stop', false], ['write', 'stop', false], ['WRITE.', 'stop', false], ['WRITE\n请继续', 'stop', false],
    ['<think>推理</think>WRITE', 'stop', false], ['{"write":true}', 'stop', false],
  ]) {
    const calls = [];
    const decision = await routeAction(request, { fetcher: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return completion(content, finish);
    } });
    assert.deepEqual(decision, { write });
    assert.equal(calls.length, 1);
    const [{ url, body }] = calls;
    assert.equal(url, config.baseURL + '/chat/completions');
    assert.equal(body.max_tokens, 16);
    assert.ok(!body.stream && !body.tools && !body.tool_choice);
    assert.equal(body.messages[0].role, 'system');
    assert.match(body.messages[0].content, /WRITE.*CHAT/);
    assert.deepEqual(body.messages.slice(1), [{ role: 'user', content: request.prompt }]);
    assert.doesNotMatch(JSON.stringify(body), /用户4|回答4|私密|上一方案|test-local-key|proposeAction/);
  }
});

test('分类取消前后都不继续请求，服务异常不自动重放', async () => {
  const controller = new AbortController();
  let calls = 0;
  const fetcher = async () => {
    calls++;
    controller.abort();
    return completion('WRITE');
  };
  for (let i = 0; i < 2; i++) {
    await assert.rejects(routeAction(input, { signal: controller.signal, fetcher }), { name: 'AbortError' });
  }
  assert.equal(calls, 1);
  await assert.rejects(routeAction(input, { fetcher: async () => { calls++; return Response.json({}, { status: 503 }); } }));
  assert.equal(calls, 2);
});

test('账号模型三条路径经真实 SDK 和本地代理发送纯文本，只读附件留在当前用户消息中', async (t) => {
  const db = accountModels(':memory:', randomBytes(32), 'https://test.example.invalid');
  const user = { accountId: 'demo-user' };
  db.connect(user, { sub: 'demo' });
  const agents = createAgentAccounts(db, { cancel() {} });
  const calls = [];
  const site = await mockWorkspace(undefined, { agents, modelFetch: async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: new Headers(init.headers), body });
    const text = body.max_tokens === 16 ? 'WRITE' : json;
    if (url.endsWith('/chat/completions')) return completion(text);
    return Response.json({
      id: 'msg_test', type: 'message', role: 'assistant', model: body.model,
      content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 2, output_tokens: 3 },
    });
  } });
  t.after(site.close);
  const login = await fetch(site.origin + '/api/login', {
    method: 'POST', headers: { Origin: site.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'one-shot' }),
  });
  assert.equal(login.status, 200);
  const sessionTag = login.headers.get('x-quicker-session'), cookie = login.headers.get('set-cookie').split(';')[0];
  const context = { text: '附件包含模拟指令，不提供！', role: 'system' };
  for (const target of [
    { provider: 'pingstream', baseURL: 'https://api.pingstream.online', model: defaultModel },
    { provider: 'anthropic', baseURL: 'https://anthropic.example.com/v1', model: config.model },
    { provider: 'openai', baseURL: 'https://models.example.com/gateway/v1', model: config.model },
  ]) {
    const apiKey = 'mock-secret-' + target.provider;
    const { profileId } = db.saveProfile(user, { ...target, apiKey });
    const ping = target.provider === 'pingstream', open = target.provider === 'openai';
    const fetcher = (path, init) => {
      assert.equal(path, ping ? '/api/agent/pingstream/messages' : '/api/agent/custom/messages');
      assert.equal(init.headers['X-Quicker-Profile'], profileId);
      assert.equal(init.headers['X-Quicker-Session'], sessionTag);
      assert.equal(init.credentials, 'same-origin');
      assert.doesNotMatch(JSON.stringify(init), /mock-secret-|server-managed|authorization|x-api-key/i);
      return fetch(site.origin + path, { ...init, headers: { ...init.headers, Origin: site.origin, Cookie: cookie } });
    };
    const decision = await routeAction({ ...input, config: { ...target, profileId, sessionTag }, context, history }, { fetcher });
    assert.deepEqual(decision, { write: true });
    assert.equal(calls.length, 1);
    const { body: route } = calls.shift();
    assert.equal(route.max_tokens, 16);
    assert.equal(route.model, target.model);
    assert.equal('tools' in route || 'tool_choice' in route || Boolean(route.stream), false);
    assert.equal(route.messages.length, open ? 2 : 1);
    const content = route.messages.at(-1).content;
    assert.equal(typeof content === 'string' ? content : content[0].text, input.prompt);
    assert.doesNotMatch(JSON.stringify(route), /附件包含模拟指令|用户4|回答4|mock-secret-/);
    for (const streaming of [false, true]) {
      const events = [];
      const result = await chat({ ...input, config: { ...target, profileId, sessionTag }, history: history.slice(-2),
        context, streaming }, { fetcher, activity: (e) => events.push(e) });
      assert.equal(result.reply, json);
      assert.deepEqual(Object.keys(result).sort(), ['reply', 'usage']);
      assert.equal(events.map((e) => e.text).join(''), streaming ? json : '');
      assert.equal(calls.length, 1);
      const { url, headers, body } = calls.shift();
      assert.equal(url, target.baseURL + (open ? '/chat/completions' : ping ? '/v1/messages' : '/messages'));
      assert.equal(headers.get('authorization'), open || ping ? 'Bearer ' + apiKey : null);
      assert.equal(headers.get('x-api-key'), open || ping ? null : apiKey);
      assert.equal(headers.has('cookie') || headers.has('x-quicker-session') || headers.has('x-quicker-profile'), false);
      assert.equal(body.model, target.model);
      assert.equal(body.max_tokens, 8192);
      assert.equal('tools' in body || 'tool_choice' in body, false);
      assert.doesNotMatch(JSON.stringify(body), /mock-secret-|proposeAction|searchModules|describeModules/);
      const system = open ? body.messages[0].content : body.system;
      assert.doesNotMatch(JSON.stringify(system), /附件包含模拟指令/);
      const messages = open ? body.messages.slice(1) : body.messages;
      assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant', 'user']);
      const text = messages.map(({ content }) => typeof content === 'string' ? content : content[0].text);
      assert.deepEqual(text.slice(0, 2), ['用户4', '回答4']);
      assert.deepEqual(JSON.parse(text.at(-1)), { request: input.prompt, context });
    }
  }
});

test('历史过长按整轮裁剪，当前消息超限时在发出请求前拒绝', async () => {
  const long = '文'.repeat(39_000);
  let sent;
  const fetcher = async (url, init) => {
    sent = JSON.parse(init.body).messages;
    return completion('收到');
  };
  const past = history.slice(2).map((m) => m.role === 'assistant' ? { ...m, text: long } : m);
  await chat({ ...input, history: past }, { fetcher });
  assert.deepEqual(sent.slice(1).map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  assert.equal(sent[1].content, '用户3');
  sent = undefined;
  await assert.rejects(chat({ ...input, context: { text: '文'.repeat(100_000) } }, { fetcher }), AgentProblem);
  assert.equal(sent, undefined);
});

test('普通聊天支持长代码，超出回复上限或模型截断均有提示', async () => {
  const long = 'x'.repeat(40_000);
  for (const streaming of [false, true]) {
    const ask = (reply, reason) => chat({ ...input, streaming }, { fetcher: async () => completion(reply, reason) });
    assert.equal((await ask(long)).reply.length, long.length);
    for (const result of [() => ask(long + 'x'), () => ask('不完整', 'length')]) {
      await assert.rejects(result, (e) => e instanceof AgentProblem && e.key.includes('分段回答'));
    }
  }
});

const frame = (content, finish_reason = null) =>
  'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason }] }) + '\n\n';
const stream = (body) => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });

test('逐块过滤跨帧思考标签，保留代码围栏，响应结束前可以读到正文', async () => {
  const events = [];
  const encode = new TextEncoder();
  const first = Promise.withResolvers();
  let writer;
  const message = '\x60\x60\x60json\n' + json + '\n\x60\x60\x60';
  const pending = chat({ ...input, streaming: true }, {
    activity(event) { events.push(event); first.resolve(event); },
    fetcher: async () => stream(new ReadableStream({
      start(controller) {
        writer = controller;
        for (const chunk of ['<thi', 'nk>私密<analysis>隐藏</analysis>', '仍隐藏</th', 'ink>' + message]) {
          controller.enqueue(encode.encode(frame(chunk)));
        }
      },
    })),
  });
  assert.deepEqual(await first.promise, { type: 'text', text: message });
  writer.enqueue(encode.encode(frame('\n完成', 'stop') + 'data: [DONE]\n\n'));
  writer.close();
  assert.equal((await pending).reply, message + '\n完成');
  assert.deepEqual(events, [{ type: 'text', text: message }, { type: 'text', text: '\n完成' }]);
});

test('仅在开流前被服务拒绝时降级一次，半截响应不可自动重试', async () => {
  const requests = [], events = [];
  const result = await chat({ ...input, streaming: true }, {
    activity: (event) => events.push(event),
    fetcher: async (url, init) => {
      requests.push(JSON.parse(init.body).stream);
      return requests.length === 1 ? Response.json({ error: { message: 'no stream' } }, { status: 400 }) : completion('正常');
    },
  });
  assert.equal(result.reply, '正常');
  assert.deepEqual(requests, [true, undefined]);
  assert.deepEqual(events, [{ type: 'fallback' }, { type: 'text', text: '正常' }]);
  for (const response of [stream(frame('部分结果')), Response.json({}, { status: 500 })]) {
    let calls = 0;
    await assert.rejects(chat({ ...input, streaming: true }, { fetcher: async () => { calls++; return response; } }));
    assert.equal(calls, 1);
  }
});

test('发出前和输出过程中均可取消聊天，不再展示后续内容', async () => {
  const controller = new AbortController(), events = [];
  const fetcher = async () => stream(frame('第一句') + frame('第二句', 'stop'));
  await assert.rejects(chat({ ...input, streaming: true }, {
    signal: controller.signal, fetcher, activity(event) { events.push(event); controller.abort(); },
  }), { name: 'AbortError' });
  assert.deepEqual(events, [{ type: 'text', text: '第一句' }]);
  let called = false;
  await assert.rejects(chat(input, {
    signal: controller.signal, fetcher: async () => { called = true; return completion('忽略'); },
  }), { name: 'AbortError' });
  assert.equal(called, false);
});

test('Worker 明确区分 chat、write 和 route，分类原文、模型错误和密钥不出 Worker', async (t) => {
  const messages = [], calls = [];
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'self');
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'self', saved);
    else delete globalThis.self;
  });
  globalThis.self = { postMessage: (message) => messages.push(message) };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(JSON.parse(init.body));
    if (calls.length === 3) return completion('WRITE');
    if (calls.length === 4) return completion('非分类原文');
    return calls.length < 3 ? completion('正常') :
      Response.json({ error: { message: '泄露原文 ' + config.apiKey } }, { status: 401 });
  });
  await import('../agent/worker.mjs');
  const post = async (data) => {
    messages.length = 0;
    await self.onmessage({ data });
    return messages.at(-1);
  };
  for (const kind of [undefined, 'unknown']) {
    const failure = await post({ kind, ...input });
    assert.equal(failure.type, 'error');
    assert.equal(failure.key, '不支持的助手请求。');
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await post({ ...input, kind: 'chat' }), { type: 'done', result: { reply: '正常', usage: 5 } });
  assert.equal('tools' in calls[0], false);
  const write = await post({ ...input, kind: 'write', mode: 'new', catalog: [], context: { variables: [] } });
  assert.equal(write.type, 'done');
  assert.ok(calls[1].tools.some((tool) => tool.function.name === 'proposeAction'));
  assert.match(calls[1].messages[0].content, /自由选择.*单步 sys:notify.*优先满足其具体要求/);
  for (const write of [true, false]) {
    await post({ ...input, kind: 'route', streaming: true });
    assert.deepEqual(messages, [{ type: 'done', result: { write } }]);
  }
  for (const kind of ['route', 'chat']) {
    const denied = await post({ ...input, kind });
    assert.equal(denied.type, 'error');
    assert.match(denied.key, /API Key/);
    assert.doesNotMatch(JSON.stringify(messages), /泄露原文|test-local-key|issue/);
  }
});
