import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { beforeEach, test } from 'node:test';
import { errorMessage, writeAction } from '../agent/engine.mjs';
import { decideTurn, resolveIntent } from '../public/agent-intent.js';
import { compileProposal } from '../public/agent-plan.js';

const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url), 'utf8'));
const config = { baseURL: 'https://models.example.invalid/v1', model: 'mock-stream', apiKey: 'private-token-marker' };
const input = { config, catalog, mode: 'auto', context: { variables: [] }, streaming: true, prompt: '提示我休息' };
const plan = { title: '休息提醒', steps: [{ runner: 'sys:notify', inputs: { msg: 'private-tool-argument' } }] };
const proposal = { operation: 'new', ...plan };
const encoder = new TextEncoder();

beforeEach((t) => {
  t.mock.method(globalThis, 'fetch', async () => assert.fail('流式测试只允许使用模拟传输'));
});

// 只替代传输，保留 AI SDK 的 SSE 解码、工具调用、校验、修复及终止条件。
function chatStream() {
  let controller;
  const body = new ReadableStream({ start(value) { controller = value; } });
  const response = new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
  const chunk = (value) => {
    const data = { id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1720000000, model: config.model, ...value };
    controller.enqueue(encoder.encode('data: ' + JSON.stringify(data) + '\n\n'));
  };
  const delta = (value, finish = null) => chunk({ choices: [{ index: 0, delta: value, finish_reason: finish }] });
  function tool(payload, id = 'proposal-1') {
    const args = JSON.stringify(payload);
    delta({ tool_calls: [{ index: 0, id, type: 'function', function: {
      name: 'proposeAction', arguments: args.slice(0, 10),
    } }] });
    delta({ tool_calls: [{ index: 0, function: { arguments: args.slice(10) } }] });
  }
  function finish(reason = 'stop') {
    delta({}, reason);
    chunk({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
    controller.enqueue(encoder.encode('data: [DONE]\n\n'));
    controller.close();
  }
  return { response, delta, tool, finish, drop() { controller.close(); },
    fail(message) { chunk({ error: { message } }); controller.close(); } };
}

function runChat(streams, overrides = {}) {
  const activity = [], progress = [], requests = [];
  const firstText = Promise.withResolvers();
  const result = writeAction({ ...input, ...overrides }, {
    fetcher: async (url, options) => {
      assert.equal(url, config.baseURL + '/chat/completions');
      const request = JSON.parse(options.body);
      assert.equal(request.stream, true);
      const stream = streams[requests.length];
      assert.ok(stream, '产生了额外的模型请求');
      requests.push(request);
      return stream.response;
    },
    progress: (message) => progress.push(message),
    activity(event) {
      activity.push(event);
      if (event.type === 'text' && event.text?.trim()) firstText.resolve(event);
    },
  });
  return { result, requests, progress, activity, firstText: firstText.promise };
}

function visibleText(events) {
  return events.filter((event) => event.type === 'text').map((event) => event.text).join('');
}

function checkPrivacy({ activity, progress }) {
  assert.doesNotMatch(JSON.stringify({ activity, progress }),
    /private-reasoning|private-tool-argument|private-token-marker|reasoning_content|tool_calls/);
}

test('「随便写个测试动作」在模型首字前已展示专家和实际提供给模型的通知参数', async () => {
  const events = [];
  const stream = chatStream();
  stream.tool(proposal);
  stream.finish('tool_calls');
  const result = await writeAction({ ...input, prompt: '随便写个测试动作' }, {
    activity: (event) => events.push(event),
    fetcher: async (_, options) => {
      assert.deepEqual(events.map((e) => e.type), ['expert', 'hints', 'round']);
      assert.equal(events[0].count, Object.keys(catalog).length);
      const [item] = events[1].items;
      assert.equal(item.name, catalog['sys:notify'].name);
      assert.ok(item.inputs.includes('msg'));
      const system = JSON.parse(options.body).messages[0].content;
      assert.ok(system.includes('"key":"sys:notify"') && system.includes('"msg":"Text"'));
      assert.match(system, /进展说明.*同一轮调用/);
      assert.doesNotMatch(system, /不要先发进度说明/);
      assert.doesNotMatch(JSON.stringify(events), /private-tool-argument|private-token-marker|随便写个测试动作/);
      return stream.response;
    },
  });
  assert.deepEqual(result.plan, plan);
});

test('连接尚未结束时已能看到公开文字，工具参数分片仅显示工具活动，最终提议通过校验', async () => {
  const stream = chatStream();
  const chat = runChat([stream]);
  stream.delta({ role: 'assistant', reasoning_content: 'private-reasoning' });
  const first = '我会添加一个休息提醒。';
  stream.delta({ content: first });
  // 服务端先不发剩余内容。若读完整个响应才交付首段，这里会超时。
  let timer;
  try {
    const event = await Promise.race([chat.firstText, chat.result.then(() => assert.fail('首段文字迟于最终结果')),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('等待首段文字超时')), 3000); })]);
    assert.ok(first.includes(event.text));
    assert.equal(visibleText(chat.activity), first);
    checkPrivacy(chat);
  } finally {
    clearTimeout(timer);
    stream.delta({ content: '请确认提示内容。' });
    stream.tool(proposal);
    stream.finish('tool_calls');
  }
  const result = await chat.result;
  assert.equal(chat.requests.length, 1);
  assert.equal(visibleText(chat.activity), first + '请确认提示内容。');
  assert.deepEqual(chat.activity.filter((event) => event.type === 'tool').map((event) => event.name), ['proposeAction']);
  assert.equal(result.operation, 'new');
  assert.deepEqual(result.plan, plan);
  assert.equal(compileProposal(result.plan, catalog).steps[0].inputParams.msg.value, 'private-tool-argument');
  assert.equal(result.usage, 15);
  checkPrivacy(chat);
});

test('首页「随便写个动作」自动选中专家，模型只说“现在提交”就结束时继续拿到可预览的通知', async () => {
  const prompt = '随便写个动作';
  const turn = await decideTurn(resolveIntent(prompt), config, new AbortController().signal, assert.fail);
  assert.deepEqual(turn, { kind: 'write', prompt });
  const first = chatStream(), second = chatStream();
  first.delta({ content: '好的，我给你一个最简单的通知示例动作：触发后弹出一条提示。' });
  first.delta({ content: '现在提交提议供你检查。' });
  first.finish('stop');
  second.tool(proposal);
  second.finish('tool_calls');

  const chat = runChat([first, second], { ...turn, allowedModes: ['new'] });
  const result = await chat.result;
  assert.equal(chat.requests.length, 2, '只有进度文字，不能当作编写成功');
  for (const request of chat.requests) {
    assert.ok(request.tools.some((tool) => tool.function.name === 'proposeAction'));
    const data = JSON.parse(request.messages.find((m) => m.role === 'user').content);
    assert.equal(data.request, prompt);
    assert.deepEqual(data.allowedModes, ['new']);
  }
  assert.notDeepEqual(chat.requests[1].messages, chat.requests[0].messages, '需要明确补交方案，不能原样重发');
  assert.doesNotMatch(chat.requests[1].messages[0].content, /调用工具前用一句/);
  assert.deepEqual(chat.activity.filter((e) => e.type === 'round').map((e) => e.round), [1, 2]);
  const resume = chat.activity.findIndex((e) => e.type === 'resubmit');
  assert.ok(resume > 0);
  assert.equal(chat.activity[resume + 1].round, 2);
  assert.equal(chat.activity[resume + 1].type, 'round');
  assert.equal(chat.activity.filter((e) => e.type === 'validated').length, 1);
  assert.equal(result.operation, 'new');
  assert.equal(result.reply, undefined, '第一轮进度只留在工作过程');
  assert.equal(result.usage, 30);
  const preview = compileProposal(result.plan, catalog);
  assert.equal(preview.steps.length, 1);
  assert.equal(preview.steps[0].stepRunnerKey, 'sys:notify');
  assert.equal(preview.steps[0].inputParams.msg.value, 'private-tool-argument');
  checkPrivacy(chat);
});

test('具体需求连续两次只返回口头承诺，明确报错且不生成无关示例', async () => {
  const streams = ['我先查一下适合的模块。', '已为你写好动作，见下方。'].map((content) => {
    const stream = chatStream();
    stream.delta({ content });
    stream.finish();
    return stream;
  });
  const chat = runChat(streams, { prompt: '写个动作，读取选中的文本并去掉空行' });
  await assert.rejects(chat.result, /没有提交方案|未提交方案/);
  assert.equal(chat.requests.length, 2);
  assert.ok(!chat.activity.some((e) => e.type === 'validated'));
  assert.equal(chat.activity.at(-1).type, 'incomplete');
});

test('输出截断不能触发补交，也不能把进度当成完成的方案', async () => {
  const stream = chatStream();
  stream.delta({ content: '我会提交一个完整方案。' });
  stream.finish('length');
  const chat = runChat([stream], { prompt: '写一个休息提醒动作' });
  await assert.rejects(chat.result, /截断/);
  assert.equal(chat.requests.length, 1);
});

test('「写个动作，随便写」把真实通知参数交给专家，优先使用模型提交的方案', async () => {
  const stream = chatStream();
  stream.tool(proposal);
  stream.finish('tool_calls');
  const chat = runChat([stream], resolveIntent('写个动作，随便写'));
  const result = await chat.result;
  assert.deepEqual(result.plan, plan);
  assert.equal(result.localExample, undefined);
  assert.equal(chat.requests.length, 1);
  assert.match(chat.requests[0].messages[0].content, /"key":"sys:notify"/);
  assert.equal(JSON.parse(chat.requests[0].messages[1].content).request, '写个动作，随便写');
  assert.ok(chat.activity.some((e) => e.type === 'hints' && e.items[0].key === 'sys:notify'));
});

test('具体功能、已有方案和绑定的编辑目标遇到拒绝时只提示一次，不补发、不展示示例', async () => {
  for (const overrides of [
    { prompt: '写个动作，随便写，要复制当前网址' },
    { prompt: '随便写个动作', previous: plan, previousOperation: 'new' },
    { prompt: '写个动作，随便写', context: { title: '原文档' }, allowedModes: ['new', 'append'] },
    { prompt: '随便写个动作', context: { selected: { runner: 'sys:delay' } }, allowedModes: ['replace'] },
    { prompt: '写个动作，随便写', catalog: {} },
  ]) {
    const stream = chatStream();
    stream.finish('content_filter');
    const chat = runChat([stream], overrides);
    await assert.rejects(chat.result, /拒绝生成/);
    assert.equal(chat.requests.length, 1);
    assert.ok(!chat.activity.some((e) => e.type === 'validated' || e.type === 'resubmit' || e.type === 'empty'));
  }
});

test('空流后普通响应仍需遵守编辑器的替换范围，不能借回退新建动作', async () => {
  const stream = chatStream();
  stream.finish();
  let calls = 0;
  const run = writeAction({ ...input, context: { selected: { runner: 'sys:delay' } },
    allowedModes: ['replace'], prompt: '替换选中的步骤为提示' }, {
    fetcher: async (_, options) => {
      if (++calls === 1) return stream.response;
      const request = JSON.parse(options.body);
      assert.deepEqual(JSON.parse(request.messages[1].content).allowedModes, ['replace']);
      return Response.json({ choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(proposal) }, finish_reason: 'stop' }] });
    },
  });
  await assert.rejects(run, /不支持这项操作/);
  assert.equal(calls, 2);
});

test('真实流中诊断和输出改动精确配对，不把候选方案正文和变量名发到进度区', async () => {
  const first = chatStream(), second = chatStream();
  const version = (field) => ({ ...proposal, variables: [{ name: '隐藏列表', type: 'List' }],
    steps: [{ runner: 'sys:regexextract', inputs: { data: 'private-data', pattern: 'private-pattern' },
      outputs: { [field]: '隐藏列表' } }] });
  first.tool(version('output'));
  first.finish('tool_calls');
  second.tool(version('matches'), 'proposal-2');
  second.finish('tool_calls');
  const chat = runChat([first, second]);
  await chat.result;
  const rows = chat.activity.filter((e) => e.type === 'repair' || e.type === 'corrected');
  assert.equal(rows[0].issue.field, 'output');
  assert.deepEqual(rows[1], { type: 'corrected', path: '1', from: 'output', to: 'matches', round: 2 });
  assert.doesNotMatch(JSON.stringify(chat.activity), /隐藏列表|private-data|private-pattern/);
});

test('直连 SSE 在正文分片之后意外关闭，不把部分文字当成完整回复', async () => {
  const stream = chatStream();
  stream.delta({ content: '仅一部分' });
  stream.drop();
  const chat = runChat([stream]);
  await assert.rejects(chat.result);
  assert.equal(chat.requests.length, 1);
});

test('一次 finish-step 不终止校验纠错，下一轮工具调用可修正方案并累计用量', async () => {
  const first = chatStream();
  const second = chatStream();
  first.tool({ ...proposal, steps: [{ runner: 'sys:notify', inputs: { wrongField: 'private-tool-argument' } }] });
  first.finish('tool_calls');
  second.delta({ reasoning: 'private-reasoning' });
  second.tool(proposal, 'proposal-2');
  second.finish('tool_calls');
  const chat = runChat([first, second]);
  const result = await chat.result;
  assert.equal(chat.requests.length, 2);
  const feedback = JSON.parse(chat.requests[1].messages.at(-1).content);
  assert.equal(feedback.valid, false);
  assert.equal(feedback.issue.field, 'wrongField');
  assert.deepEqual(chat.activity.filter((event) => event.type === 'tool').map((event) => event.round), [1, 2]);
  assert.equal(result.usage, 30);
  assert.deepEqual(result.plan, plan);
  assert.equal(visibleText(chat.activity), '');
  checkPrivacy(chat);
});

test('纯文本回复按顺序拼接，独立的私密推理分片不会成为回答', async () => {
  const stream = chatStream();
  stream.delta({ role: 'assistant', reasoning_content: 'private-reasoning' });
  stream.delta({ content: '希望在' });
  stream.delta({ content: '多久后提醒？' });
  stream.finish();
  const chat = runChat([stream]);
  const result = await chat.result;
  assert.equal(result.reply, '希望在多久后提醒？');
  assert.equal(visibleText(chat.activity), result.reply);
  assert.equal(result.plan, undefined);
  checkPrivacy(chat);
});

test('公开内容中夹带的思考标签即使拆成多段也不展示，保留标签前后的正常文字', async () => {
  const stream = chatStream();
  for (const content of ['准备', '<thi', 'nk>private-reasoning', '</th', 'ink>好了。', '<ana',
    'lysis>private-reasoning</analysis>', '下一步？']) stream.delta({ content });
  stream.finish();
  const chat = runChat([stream]);
  const result = await chat.result;
  assert.equal(visibleText(chat.activity), '准备好了。下一步？');
  assert.equal(result.reply, '准备好了。下一步？');
  checkPrivacy(chat);
});

test('同名和异名思考标签逐层关闭，标签内的说明及未关闭的尾部不进入预览和最终答复', async () => {
  const stream = chatStream();
  const chunks = [
    '条件 1 < 2。<TH', 'INK>private-reasoning-A<think>private-reasoning-B</thi', 'nk>private-reasoning-C',
    '<Analysis>private-reasoning-D</analysis>private-reasoning-E</THINK>继续。',
    '<thinking><reason', 'ing>private-reasoning-F</reasoning>private-reasoning-G</thinking>完成。',
    '<analysis>private-reasoning-H</think>private-reasoning-I',
  ];
  for (const content of chunks) stream.delta({ content });
  stream.finish();
  const chat = runChat([stream], { prompt: '解释一下这个条件。' });
  const result = await chat.result;
  assert.equal(visibleText(chat.activity), '条件 1 < 2。继续。完成。');
  assert.equal(result.reply, '条件 1 < 2。继续。完成。');
  checkPrivacy(chat);
});

test('接口忽略 stream 并直接返回完整工具调用时，复用原响应，不二次请求', async () => {
  const response = Response.json({
    id: 'chatcmpl-normal', object: 'chat.completion', model: config.model, created: 1720000000,
    choices: [{ index: 0, finish_reason: 'tool_calls', message: {
      role: 'assistant', content: null, reasoning_content: 'private-reasoning',
      tool_calls: [{ id: 'normal-1', type: 'function', function: {
        name: 'proposeAction', arguments: JSON.stringify(proposal),
      } }],
    } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });
  const chat = runChat([{ response }]);
  const result = await chat.result;
  assert.equal(chat.requests.length, 1);
  assert.deepEqual(result.plan, plan);
  assert.equal(result.usage, 15);
  checkPrivacy(chat);
});

test('模型中途返回错误时不重放请求，不把错误正文或半截回复当成结果', async () => {
  const stream = chatStream();
  stream.delta({ content: '未完成的片段' });
  stream.fail('private-token-marker');
  const chat = runChat([stream]);
  await assert.rejects(chat.result, (error) => {
    assert.doesNotMatch(errorMessage(error), /private-token-marker|未完成的片段/);
    return true;
  });
  assert.equal(chat.requests.length, 1);
  checkPrivacy(chat);
});

test('普通和代码围栏包裹的 JSON 回退提议即使跨分片也不在对话中闪现', async () => {
  const tagged = { ...proposal, description: '保留参数中的字面文本 <think>示例</think>' };
  const raw = JSON.stringify(tagged);
  const fence = '`'.repeat(3);
  for (const fragments of [
    ['  \n<thi', 'nk>private-reasoning</think> ', '{', raw.slice(1, 20), raw.slice(20)],
    ['\n', '`', '`', '`js', 'on\n', raw.slice(0, 24), raw.slice(24), '\n' + fence, '<think>private-reasoning</think>'],
  ]) {
    const stream = chatStream();
    for (const content of fragments) stream.delta({ content });
    stream.finish();
    const chat = runChat([stream]);
    const result = await chat.result;
    assert.equal(result.operation, 'new');
    assert.deepEqual(result.plan, { ...plan, description: tagged.description });
    assert.equal(result.reply, undefined);
    assert.ok(chat.activity.some((event) => event.type === 'validated' && event.fromText));
    assert.equal(visibleText(chat.activity).trim(), '');
    checkPrivacy(chat);
  }
});
