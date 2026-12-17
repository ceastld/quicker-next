import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { beforeEach, test } from 'node:test';
import { errorMessage, writeAction } from '../agent/engine.mjs';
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

function runChat(streams) {
  const activity = [], progress = [], requests = [];
  const firstText = Promise.withResolvers();
  const result = writeAction(input, {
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
  const chat = runChat([stream]);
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
    assert.equal(visibleText(chat.activity).trim(), '');
    checkPrivacy(chat);
  }
});
