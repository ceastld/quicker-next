import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { beforeEach, test } from 'node:test';
import { AgentProblem, errorMessage, fetchModels, writeAction } from '../agent/engine.mjs';
import { modelFixture } from '../fixtures/agent.mjs';
import { compileProposal } from '../public/agent-plan.js';

const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url), 'utf8'));
const prefix = 'https://models.example.invalid/gateway/v1';
const config = { baseURL: prefix + '/chat/completions/', apiKey: 'test-model-key', model: 'fixture-model' };
const input = { config, catalog, mode: 'new', context: { variables: [] }, prompt: '整理选中文本并提示' };

// 只模拟 HTTP 传输，保留真实的 SDK、工具调度、参数校验和后续模型轮次。
beforeEach((t) => {
  t.mock.method(globalThis, 'fetch', async () => assert.fail('测试不得使用默认网络传输'));
});

function mockChat(reply = modelFixture) {
  const calls = [];
  const events = [];
  async function fetcher(url, options) {
    const request = JSON.parse(options.body);
    calls.push({ url, options, request });
    const output = reply(request, calls.length);
    return output instanceof Response ? output : Response.json(output);
  }
  return {
    calls, events,
    run: (overrides, signal) => writeAction({ ...input, ...overrides }, {
      fetcher, signal, progress: (text) => events.push(text),
    }),
  };
}

function assistant(request, content, toolCalls) {
  const response = modelFixture(request);
  response.choices[0] = {
    index: 0, message: { role: 'assistant', content, tool_calls: toolCalls },
    finish_reason: toolCalls ? 'tool_calls' : 'stop',
  };
  return response;
}

function safeRequest(options, key) {
  assert.equal(options.credentials, 'omit');
  assert.equal(options.referrerPolicy, 'no-referrer');
  assert.equal(options.redirect, 'error');
  assert.equal(options.cache, 'no-store');
  const headers = new Headers(options.headers);
  assert.equal(headers.get('authorization'), key ? 'Bearer ' + key : null);
  assert.equal(headers.has('cookie'), false);
  assert.equal(options.body?.includes(config.apiKey) ?? false, false);
}

test('工具循环实际查目录、读参数、纠正不存在的模块并在有效方案处结束', async () => {
  const { calls, events, run } = mockChat();
  const result = await run();
  assert.equal(calls.length, 4);
  for (const { url, options, request } of calls) {
    assert.equal(url, prefix + '/chat/completions');
    safeRequest(options, config.apiKey);
    assert.equal(request.model, config.model);
    assert.deepEqual(request.tools.map((t) => t.function.name).sort(), ['describeModules', 'proposeAction', 'searchModules']);
  }
  const [matches, modules, failure] = calls.slice(1).map(({ request }, index) => {
    const last = request.messages.at(-1);
    assert.equal(last.role, 'tool');
    assert.equal(last.tool_call_id, 'c_' + index);
    return JSON.parse(last.content);
  });
  assert.ok(matches.some((m) => m.key === 'sys:getselectedtext'));
  assert.ok(matches.length <= 16 && matches.every((m) => m.key.startsWith('sys:')));
  assert.ok(modules.find((m) => m.key === 'sys:notify').inputs.find((p) => p.key === 'type').options.includes('Info'));
  assert.ok(modules.find((m) => m.key === 'sys:assign').outputs.some((p) => p.key === 'output'));
  assert.equal(failure.valid, false);
  assert.match(failure.error, /sys:invalid_example/);
  assert.ok(events.some((text) => text.includes('修正')));
  assert.match(events.at(-1), /校验通过/);
  assert.equal(result.usage, 60);
  assert.equal(result.plan.title, '整理选中文本');
  assert.equal(compileProposal(result.plan, catalog).steps.length, 4);
});

test('多轮修改携带上一份计划和限定历史，追加与替换模式传递当前作用域', async () => {
  const { plan: previous } = await mockChat().run();
  const history = [{ role: 'user', text: input.prompt }, { role: 'assistant', text: '已生成 ' + previous.title }];
  const { run, calls } = mockChat();
  const prompt = '不要最后的通知';
  const { plan } = await run({ previous, history, prompt });
  const payload = (req) => JSON.parse(req.messages.find((m) => m.role === 'user').content);
  assert.deepEqual(payload(calls[0].request), { mode: 'new', context: input.context, request: prompt, previous, history });
  assert.equal(previous.steps.length, 4);
  assert.deepEqual(plan.steps, previous.steps.slice(0, -1));
  for (const mode of ['append', 'replace']) {
    const context = { variables: [{ name: '已有文本', type: '文本' }] };
    const turn = mockChat();
    const result = await turn.run({ mode, context });
    assert.deepEqual(payload(turn.calls[0].request), { mode, context, request: input.prompt });
    assert.deepEqual(result.plan.steps, [{ runner: 'sys:notify', inputs: { msg: '任务完成' } }]);
  }
});

test('限制连续模型轮数及同轮工具总量，预算耗尽不产生伪方案', async () => {
  for (const [batch, rounds, executions] of [[1, 7, 7], [21, 1, 18]]) {
    const { calls, events, run } = mockChat((request, turn) => assistant(request, null,
      Array.from({ length: batch }, (_, i) => ({
        id: 'call-' + turn + '-' + i, type: 'function',
        function: { name: 'searchModules', arguments: JSON.stringify({ query: '剪贴板' }) },
      }))));
    await assert.rejects(run(), (e) => e instanceof AgentProblem && /没有取得可用方案/.test(errorMessage(e)));
    assert.equal(calls.length, rounds);
    assert.equal(events.filter((v) => v.startsWith('搜索模块')).length, executions);
  }
});

test('查阅工具报告缺失模块且不发送长脚本模板，持续提交无效方案时返回校验错误', async () => {
  const { calls, run } = mockChat((request, turn) => {
    const first = turn === 1;
    return assistant(request, null, [{
      id: 'retry-' + turn, type: 'function',
      function: {
        name: first ? 'describeModules' : 'proposeAction',
        arguments: JSON.stringify(first ? { keys: ['csscript', 'unknown'] } :
          { title: '非法方案', steps: [{ runner: 'sys:notify', inputs: { msg: { var: '缺失的变量' } } }] }),
      },
    }]);
  });
  await assert.rejects(run(), (error) => error instanceof AgentProblem && /未通过校验.*未声明/.test(errorMessage(error)));
  const [script, missing] = JSON.parse(calls[1].request.messages.at(-1).content);
  assert.equal(script.key, 'sys:csscript');
  assert.equal(script.inputs.find((item) => item.key === 'script').defaultValue, undefined);
  assert.match(missing.error, /重新搜索/);
  assert.equal(calls.length, 7);
});

test('文本回退仍经过同一套提议校验，普通追问不会被解释成可应用方案', async () => {
  const asText = (reply) => mockChat((request) => assistant(request, reply)).run();
  const plan = { title: '等待片刻', steps: [{ runner: 'sys:delay' }] };
  const fence = '\x60\x60\x60';
  const success = await asText(fence + 'json\n' + JSON.stringify(plan) + '\n' + fence);
  assert.deepEqual(success.plan, plan);
  await assert.rejects(asText('{"title":"出错","steps":[{"runner":"sys:invented"}]}'), /未通过校验.*sys:invented/);
  await assert.rejects(asText('{"title":"未结束"'), /不完整的 JSON/);
  assert.deepEqual(await asText('处理后需要保留原文吗？'), { reply: '处理后需要保留原文吗？', usage: 15 });
});

test('无密钥本机服务不带鉴权，危险地址或过长上下文在请求前被拒绝', async () => {
  const { run, calls } = mockChat((request) => assistant(request, '已收到'));
  await run({ config: { ...config, baseURL: 'http://127.0.0.1:11434/v1/', apiKey: '' } });
  assert.equal(calls[0].url, 'http://127.0.0.1:11434/v1/chat/completions');
  safeRequest(calls[0].options, '');
  for (const baseURL of ['http://models.example.invalid', prefix + '?key=ignored', 'https://user@models.example.invalid']) {
    await assert.rejects(run({ config: { ...config, baseURL } }), TypeError);
  }
  await assert.rejects(run({ prompt: '长'.repeat(100001) }), /上下文过长/);
  assert.equal(calls.length, 1);
});

test('模型接口沿用配置的路径前缀和凭据策略，过滤、去重、排序并限制列表大小', async () => {
  const controller = new AbortController();
  const ids = await fetchModels(config, controller.signal, async (url, options) => {
    assert.equal(url, prefix + '/models');
    assert.equal(options.signal, controller.signal);
    safeRequest(options, config.apiKey);
    return Response.json({ data: [null, {}, { id: 2 }, { id: '' }, { id: 'a'.repeat(181) },
      { id: 'beta' }, { id: 'alpha' }, { id: 'beta' }] });
  });
  assert.deepEqual(ids, ['alpha', 'beta']);
  const many = await fetchModels({ ...config, apiKey: '' }, undefined, async (_, options) => {
    safeRequest(options, '');
    return Response.json({ data: Array.from({ length: 1600 }, (_, i) => ({ id: 'model-' + i })) });
  });
  assert.equal(many.length, 1500);
  await assert.rejects(fetchModels(config, undefined, async () => Response.json({ data: [] })), /未返回可用模型/);
});

test('模型请求失败不自动重发，不向界面回显原始异常正文、提示词或凭据', async () => {
  const privateText = 'mock-private-detail ' + config.apiKey + ' ' + input.prompt;
  const safeError = (pattern) => (error) => {
    const message = errorMessage(error);
    assert.match(message, pattern);
    for (const value of ['mock-private-detail', config.apiKey, input.prompt]) assert.ok(!message.includes(value));
    return true;
  };
  for (const [status, expected] of [[400, /工具调用/], [401, /访问权限/], [403, /访问权限/], [404, /地址/],
    [422, /工具调用/], [429, /限流/], [503, /暂时不可用/]]) {
    const failure = () => Response.json({ error: { message: privateText } }, { status });
    const { run, calls } = mockChat(failure);
    await assert.rejects(run(), safeError(expected));
    assert.equal(calls.length, 1);
    await assert.rejects(fetchModels(config, undefined, async () => failure()), safeError(expected));
  }
  await assert.rejects(mockChat(() => { throw new Error(privateText); }).run(), safeError(/跨域/));
  await assert.rejects(mockChat(() => new Response('x'.repeat(2000001))).run(), safeError(/跨域/));
  await assert.rejects(fetchModels(config, undefined, async () => new Response(privateText)), safeError(/跨域/));
});

test('生成过程中取消或超时只提示停止，且不再进入后续工具轮次', async () => {
  for (const reason of ['AbortError', 'TimeoutError']) {
    const controller = new AbortController();
    let count = 0;
    await assert.rejects(writeAction(input, { signal: controller.signal, fetcher: async (_, options) => {
      count++;
      controller.abort(new DOMException('mock-private-detail', reason));
      throw options.signal.reason;
    } }), (e) => /停止或超时/.test(errorMessage(e)) && !errorMessage(e).includes('mock-private-detail'));
    assert.equal(count, 1);
  }
});

test('自动写入由模型选择可用操作，方案不携带 operation，提示语言随当前界面', async () => {
  const context = { title: '原动作', scope: '主程序', selected: { runner: 'sys:notify' }, variables: [] };
  const allowedModes = ['new', 'append', 'replace'];
  for (const [operation, language, expected] of [['new', 'en', 'English'], ['append', 'ja', '日本語'], ['replace', 'ko', '한국어']]) {
    const plan = { title: '用户指定的标题', steps: [{ runner: 'sys:delay' }] };
    const { run, calls } = mockChat((request) => assistant(request, null, [{
      id: 'auto', type: 'function', function: { name: 'proposeAction', arguments: JSON.stringify({ operation, ...plan }) },
    }]));
    const result = await run({ mode: 'auto', locale: language, context, allowedModes, previousOperation: operation });
    assert.deepEqual(result.plan, plan);
    assert.equal(result.operation, operation);
    const { messages, tools } = calls[0].request;
    assert.ok(messages.find((m) => m.role === 'system').content.includes(expected));
    const request = JSON.parse(messages.find((m) => m.role === 'user').content);
    assert.deepEqual(request.allowedModes, allowedModes);
    assert.equal(request.previousOperation, operation);
    const schema = tools.find((tool) => tool.function.name === 'proposeAction').function.parameters;
    assert.deepEqual(schema.properties.operation.enum, allowedModes);
    assert.ok(schema.required.includes('operation'));
  }
});

test('自动写入约束同样适用于 JSON 回退，新动作不得引用当前编辑器的变量', async () => {
  const step = { runner: 'sys:notify', inputs: { msg: { var: '已有' } } };
  const context = { title: '原动作', variables: [{ name: '已有', type: 'Text' }] };
  const plan = { title: '提示', steps: [step] };
  const automatic = (operation, overrides) => mockChat((request) =>
    assistant(request, JSON.stringify({ operation, ...plan }))).run({
    mode: 'auto', allowedModes: ['new', 'append', 'replace'], context, ...overrides,
  });
  assert.deepEqual((await automatic('append')).plan, plan);
  await assert.rejects(automatic('new'), /未声明/);
  await assert.rejects(automatic('replace'), /不支持/);
  await assert.rejects(automatic('append', { context: null }), /不支持/);
  await assert.rejects(automatic('append', { allowedModes: ['new'] }), /不支持/);
  await assert.rejects(automatic(undefined), /不支持/);
});

test('未指定编辑目标时只提供新建，模型可直接追问，不默认改写动作', async () => {
  const question = '希望修改哪一步？';
  const { run, calls } = mockChat((request) => assistant(request, question));
  const result = await run({ mode: 'auto', allowedModes: ['new', 'append', 'replace'], context: {} });
  assert.equal(result.reply, question);
  assert.equal(result.plan, undefined);
  const payload = JSON.parse(calls[0].request.messages.find((m) => m.role === 'user').content);
  assert.deepEqual(payload.allowedModes, ['new']);
});
