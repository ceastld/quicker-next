import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { beforeEach, test } from 'node:test';
import { AgentProblem, errorMessage, fetchModels, writeAction } from '../agent/engine.mjs';
import { modelFixture, lookupFixture } from '../fixtures/agent.mjs';
import { clipboardPlan, clipboardPrompt } from '../fixtures/clipboard-urls.mjs';
import { cleanPlan, cleanPrompt } from '../fixtures/clean-selection.mjs';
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

test('剪贴板网址去重连续检索四轮后仍有提交机会，首轮已包含去重操作及其参数', async () => {
  const { run, calls, events } = mockChat(lookupFixture);
  const result = await run({ mode: 'auto', prompt: clipboardPrompt });
  assert.equal(calls.length, 5);
  const system = calls[0].request.messages.find((m) => m.role === 'system').content;
  assert.match(system, /sys:listoperations/);
  assert.match(system, /type=distinct/);
  assert.match(system, /sys:joinlist/);
  const last = calls.at(-1).request;
  assert.deepEqual(last.tools.map((tool) => tool.function.name), ['proposeAction']);
  assert.match(last.messages.find((m) => m.role === 'system').content, /检索已经结束/);
  assert.ok(events.some((event) => event.includes('正在根据已查阅的模块编写方案')));
  assert.equal(result.operation, 'new');
  assert.deepEqual(result.plan, clipboardPlan);
  assert.equal(compileProposal(result.plan, catalog).steps[2].ifSteps.length, 4);
});

function propose(request, turn, plan) {
  return assistant(request, null, [{
    id: 'proposal-' + turn, type: 'function',
    function: { name: 'proposeAction', arguments: JSON.stringify({ operation: 'new', ...plan }) },
  }]);
}

test('优化上一版时查完模块只回复进度，补交仍沿用原方案、替换范围和已查到的参数', async () => {
  const previous = { title: '提醒', steps: [{ runner: 'sys:notify', inputs: { msg: '处理已经全部完成' } }] };
  const updated = { title: '提醒', steps: [{ runner: 'sys:notify', inputs: { msg: '完成' } }] };
  const prompt = '把通知改成“完成”';
  const context = { scope: '主程序', selected: { runner: 'sys:notify' } };
  const { run, calls } = mockChat((request, turn) => {
    if (turn === 1) return assistant(request, null, [{
      id: 'lookup', type: 'function', function: { name: 'describeModules', arguments: '{"keys":["sys:notify"]}' },
    }]);
    if (turn === 2) return assistant(request, '我会把提示语缩短，保留其他步骤。现在提交修改。');
    return propose(request, turn, { ...updated, operation: 'replace' });
  });
  const result = await run({ mode: 'auto', allowedModes: ['replace'], context, previous, previousOperation: 'replace', prompt });
  assert.equal(result.operation, 'replace');
  assert.deepEqual(result.plan, updated);
  assert.equal(result.usage, 45);
  assert.equal(calls.length, 3);
  const { messages, tools } = calls[2].request;
  assert.deepEqual(JSON.parse(messages.find((m) => m.role === 'user').content),
    { mode: 'auto', allowedModes: ['replace'], context, previous, previousOperation: 'replace', request: prompt });
  assert.equal(JSON.parse(messages.find((m) => m.role === 'tool').content)[0].key, 'sys:notify');
  assert.deepEqual(tools.find((t) => t.function.name === 'proposeAction').function.parameters.properties.operation.enum, ['replace']);
});

test('补交仍需校验，不能把选区替换改成新建，纠正后才返回可用方案', async () => {
  const plan = { title: '等待', steps: [{ runner: 'sys:delay' }] };
  const { run, calls } = mockChat((request, turn) => turn === 1 ? assistant(request, '好的，马上改。')
    : propose(request, turn, { ...plan, operation: turn === 2 ? 'new' : 'replace' }));
  const result = await run({ prompt: '替换选中的步骤为等待', mode: 'auto', allowedModes: ['replace'],
    context: { selected: { runner: 'sys:notify' } } });
  assert.deepEqual(result.plan, plan);
  assert.equal(result.operation, 'replace');
  assert.equal(calls.length, 3);
  // operation 不在枚举内时，SDK 会在进入本地编译前拦截这次调用。
  const feedback = calls[2].request.messages.at(-1);
  assert.equal(feedback.tool_call_id, 'proposal-2');
  assert.match(feedback.content, /operation/);
});

test('用户明确让专家自由演示，两次正常结束仍无方案时标明本地示例并按真实目录校验', async () => {
  for (const prompt of ['随便写个动作', '随便写个测试动作', '帮我随便写一个 Quicker 动作看看效果']) {
    const activity = [];
    let calls = 0;
    const result = await writeAction({ ...input, mode: 'auto', prompt }, {
      activity: (event) => activity.push(event),
      fetcher: async (_, init) => {
        calls++;
        return Response.json(assistant(JSON.parse(init.body), ''));
      },
    });
    assert.equal(calls, 2);
    assert.equal(result.operation, 'new');
    assert.match(result.reply, /本地示例/);
    assert.ok(activity.some((e) => e.type === 'validated' && e.fromText));
    const preview = compileProposal(result.plan, catalog);
    assert.equal(preview.steps.length, 1);
    assert.equal(preview.steps[0].stepRunnerKey, 'sys:notify');
    assert.ok(preview.steps[0].inputParams.msg.value);
    assert.deepEqual(preview.variables, []);
    assert.deepEqual(preview.warnings, []);
  }
});

test('具体功能、修改上版、编辑器目标、缺失模块时，空响应不能被本地示例掩盖', async () => {
  for (const overrides of [
    { prompt: '随便写个动作，内容是提取链接' },
    { prompt: '给我写一个随机数动作' },
    { previous: cleanPlan, previousOperation: 'new' },
    { context: { title: '我的流程' }, allowedModes: ['append'] },
    { context: { selected: { runner: 'sys:notify' } }, allowedModes: ['replace'] },
    { catalog: {} },
  ]) {
    const { run, calls } = mockChat((request) => assistant(request, ''));
    await assert.rejects(run({ mode: 'auto', prompt: '随便写个动作', ...overrides }), /没有提交方案|未返回可用内容/);
    assert.equal(calls.length, 2);
  }
});

test('工具调用参数始终缺少必填字段时，报告格式问题，不谎称模型没有输出', async () => {
  const { run, calls } = mockChat((request, turn) => assistant(request, null, [{
    id: 'bad-' + turn, type: 'function', function: { name: 'proposeAction', arguments: '{}' },
  }]));
  await assert.rejects(run({ mode: 'auto', prompt: '随便写个动作' }), /工具参数/);
  assert.ok(calls.length <= 7);
});

test('用完七轮仍只有进度时保留校验诊断，不发第八次请求', async () => {
  const { run, calls } = mockChat((request, turn) => turn === 7 ? assistant(request, '这就提交提议。')
    : propose(request, turn, { title: '测试', steps: [{ runner: 'sys:notify', inputs: { ['wrong' + turn]: 'x' } }] }));
  await assert.rejects(run({ mode: 'auto', prompt: '写个通知动作' }), (error) => error.issue?.field === 'wrong6');
  assert.equal(calls.length, 7);
});

test('真正缺少用户输入或显式请专家解释时保留文本答复，无需再要方案', async () => {
  for (const [prompt, reply] of [
    ['写个提醒动作', '请补充提醒时间和内容。'],
    ['修改这个动作', '请先添加要修改的动作。'],
    ['解释一下这个动作为什么弹两次提示', '流程中有两个通知步骤，都会显示提示。'],
    ['解释一下写动作专家如何工作', '专家会先查阅模块，最后提交方案给你检查。'],
    ['这个步骤会覆盖剪贴板吗？', '这个步骤只读取剪贴板。'],
    ['Does this action change the original file?', 'It only displays the filename.'],
  ]) {
    const { run, calls } = mockChat((request) => assistant(request, reply));
    assert.deepEqual(await run({ prompt, mode: 'auto' }), { reply, usage: 15 });
    assert.equal(calls.length, 1);
  }
});

test('手选专家省略“动作”或用问句请人编写，只有进度时支持补交完整 JSON', async () => {
  for (const [prompt, reply] of [
    [cleanPrompt, '好的，马上处理。'],
    ['能帮我写个清理选中文本的动作吗？', '我已提交方案，请确认。'],
  ]) {
    const { run, calls } = mockChat((request, turn) => assistant(request,
      turn === 1 ? reply : JSON.stringify({ operation: 'new', ...cleanPlan })));
    const result = await run({ mode: 'auto', prompt });
    assert.deepEqual(result.plan, cleanPlan);
    assert.equal(calls.length, 2);
  }
});

const checks = ['选中「  A  」和「 B 」两行，中间留一空行，运行后应只剩 A 和 B 两行。', '仅选中空白时保留原文。'];

function scriptPlan(key) {
  // 复现模型对第二步输出键的误判。这里只传递脚本文本，绝不执行。
  const script = 'public static string Exec(Quicker.Public.IStepContext context) {\n'
    + '  // private-script-marker\n'
    + '  var lines = context.GetVarValue<string>("选中文本").Split(\'\\n\');\n'
    + '  return string.Join("\\r\\n", lines.Select(s => s.Trim()).Where(s => s.Length > 0));\n}';
  return {
    title: cleanPlan.title, description: cleanPlan.description, checks,
    variables: cleanPlan.variables.filter((v) => v.type === 'Text'),
    steps: [
      cleanPlan.steps[0],
      { runner: 'sys:csscript', inputs: { mode: 'normal_roslyn', script }, outputs: { [key]: '清理结果' } },
      cleanPlan.steps[2].ifSteps[1],
    ],
  };
}

test('按原句清理选中文本，首轮提示含读取、逐行处理和粘贴，手动检查不进入可执行步骤', async () => {
  const candidate = { ...cleanPlan, checks };
  const { run, calls } = mockChat((request, turn) => propose(request, turn, candidate));
  const result = await run({ mode: 'auto', prompt: cleanPrompt });
  assert.equal(calls.length, 1);
  const { messages, tools } = calls[0].request;
  assert.equal(JSON.parse(messages.find((m) => m.role === 'user').content).request, cleanPrompt);
  const system = messages.find((m) => m.role === 'system').content;
  for (const hint of ['sys:getselectedtext', 'removeEmptyLine', 'sys:outputtext', 'method=paste']) {
    assert.ok(system.includes(hint), hint);
  }
  const schema = tools.find((tool) => tool.function.name === 'proposeAction').function.parameters;
  assert.equal(schema.properties.checks.type, 'array');
  assert.equal(schema.properties.checks.items.type, 'string');
  assert.equal(result.operation, 'new');
  assert.deepEqual(result.plan, candidate);
  assert.equal(result.changes, undefined);
  const compiled = compileProposal(result.plan, catalog);
  const baseline = compileProposal(cleanPlan, catalog);
  assert.deepEqual(compiled.checks, checks);
  assert.deepEqual(compiled.steps, baseline.steps);
  assert.deepEqual(compiled.variables, baseline.variables);
});

test('普通 C# 步骤把字符串写到 output 时只纠正该键并记录变化，不追加模型请求', async () => {
  const source = scriptPlan('output');
  const { run, calls, events } = mockChat((request, turn) => propose(request, turn, source));
  const result = await run({ mode: 'auto', prompt: cleanPrompt });
  assert.equal(calls.length, 1);
  assert.deepEqual(result.changes, [{ path: '2', mode: 'normal_roslyn', from: 'output', to: 'rtn' }]);
  assert.deepEqual(result.plan, scriptPlan('rtn'));
  const { steps } = compileProposal(result.plan, catalog);
  assert.equal(steps[0].outputParams.output, '选中文本');
  assert.equal(steps[1].inputParams.script.value, source.steps[1].inputs.script);
  assert.deepEqual(steps[1].outputParams, { rtn: '清理结果' });
  assert.equal(steps[2].inputParams.content.varKey, '清理结果');
  assert.ok(events.some((event) => /第 2 步.*output.*rtn/.test(event)));
  assert.match(events.at(-1), /校验通过/);
});

test('嵌套 C# 错用 resp 时只反馈当前模式的端口和正确路径，模型下一轮可据此修复', async () => {
  function branch(key) {
    const plan = scriptPlan(key);
    const [read, runScript, paste] = plan.steps;
    return { ...plan, steps: [read, {
      runner: 'sys:if', inputs: { condition: '$=string.IsNullOrEmpty({选中文本})' },
      elseSteps: [runScript, paste],
    }] };
  }
  const { run, calls, events } = mockChat((request, turn) => {
    if (turn === 1) return propose(request, turn, branch('resp'));
    const feedback = JSON.parse(request.messages.at(-1).content);
    return propose(request, turn, branch(feedback.module.mode.result));
  });
  const result = await run({ mode: 'auto', prompt: cleanPrompt });
  assert.equal(calls.length, 2);
  const tool = calls[1].request.messages.at(-1);
  assert.equal(tool.role, 'tool');
  assert.equal(tool.tool_call_id, 'proposal-1');
  const feedback = JSON.parse(tool.content);
  assert.equal(feedback.valid, false);
  assert.equal(feedback.issue.path, '2·否则.1');
  assert.equal(feedback.issue.runner, 'sys:csscript');
  assert.equal(feedback.issue.kind, 'mode');
  assert.equal(feedback.issue.field, 'resp');
  assert.equal(feedback.issue.direction, 'outputs');
  assert.deepEqual(feedback.issue.options, ['isSuccess', 'rtn']);
  assert.deepEqual(feedback.module, {
    key: 'sys:csscript', mode: { name: 'normal_roslyn', script: 'script', result: 'rtn' },
    inputs: { mode: 'Enum', script: 'Text', reference: 'Text', enableCache: 'Boolean', runOnUiThread: 'Enum', stopIfFail: 'Boolean' },
    outputs: { isSuccess: 'Boolean', rtn: 'Any' },
  });
  assert.doesNotMatch(tool.content + events.join(' '),
    /private-script-marker|IStepContext|GetVarValue|清理结果|test-model-key|scriptForLp|waitMs|rtnAssembly/);
  assert.ok(events.some((event) => /2·否则\.1.*resp.*rtn/.test(event)));
  assert.deepEqual(result.plan, branch('rtn'));
  assert.equal(result.changes, undefined);
  assert.equal(compileProposal(result.plan, catalog).steps[1].elseSteps[0].outputParams.rtn, '清理结果');
});

test('同一 C# 输出问题连续出现三次即停止，保留诊断且不泄漏源码', async () => {
  const { run, calls, events } = mockChat((request, turn) => propose(request, turn, scriptPlan('resp')));
  await assert.rejects(run({ mode: 'auto', prompt: cleanPrompt }), (error) => {
    assert.ok(error instanceof AgentProblem);
    assert.equal(error.repeated, 3);
    assert.equal(error.issue.path, '2');
    assert.equal(error.issue.field, 'resp');
    assert.deepEqual(error.issue.options, ['isSuccess', 'rtn']);
    assert.doesNotMatch(errorMessage(error) + JSON.stringify(error), /private-script-marker|GetVarValue|清理结果/);
    return true;
  });
  assert.equal(calls.length, 3);
  const feedback = JSON.parse(calls.at(-1).request.messages.at(-1).content);
  assert.equal(feedback.repeated, 2);
  assert.ok(feedback.next);
  assert.match(events.at(-1), /3 次.*停止/);
});

test('手动检查超限会退回模型修正，允许缺省并过滤空白项', async () => {
  const { run, calls } = mockChat((request, turn) => propose(request, turn, {
    ...cleanPlan, checks: turn === 1 ? Array(5).fill('手动检查') : ['  ', ...checks],
  }));
  const result = await run({ mode: 'auto', prompt: cleanPrompt });
  assert.equal(calls.length, 2);
  const feedback = JSON.parse(calls[1].request.messages.at(-1).content);
  assert.equal(feedback.valid, false);
  assert.match(feedback.error, /检查方法.*4/);
  assert.deepEqual(compileProposal(result.plan, catalog).checks, checks);
  assert.deepEqual(compileProposal(cleanPlan, catalog).checks, []);
  assert.throws(() => compileProposal({ ...cleanPlan, checks: ['字'.repeat(401)] }, catalog), /400/);
});

test('限制连续模型轮数及同轮工具总量，预算耗尽不产生伪方案', async () => {
  for (const [batch, rounds, executions] of [[1, 7, 4], [21, 7, 12]]) {
    const { calls, events, run } = mockChat((request, turn) => assistant(request, null,
      Array.from({ length: batch }, (_, i) => ({
        id: 'call-' + turn + '-' + i, type: 'function',
        function: { name: 'searchModules', arguments: JSON.stringify({ query: '剪贴板' }) },
      }))));
    await assert.rejects(run(), (e) => e instanceof AgentProblem && /模型查阅了模块，但没有提交方案/.test(errorMessage(e)));
    assert.deepEqual(calls.at(-1).request.tools.map((tool) => tool.function.name), ['proposeAction']);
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
  assert.equal(calls.length, 4);
  const lastFeedback = JSON.parse(calls.at(-1).request.messages.at(-1).content);
  assert.equal(lastFeedback.repeated, 2);
  assert.equal(lastFeedback.issue.path, '1');
  assert.equal(lastFeedback.module.inputs.msg, 'Text');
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
  const { run, calls } = mockChat((request) => assistant(request, '整理后要如何提示？'));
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

test('指定插入点只允许 append，主列表和嵌套分支均能使用同一作用域的已有变量', async () => {
  const plan = { title: '插入步骤', steps: [
    { runner: 'sys:delay' }, { runner: 'sys:notify', inputs: { msg: { var: '已有' } } },
  ] };
  for (const insertion of [
    { path: '', branch: 'steps', index: 0 },
    { path: '2.1', branch: 'elseSteps', index: 1 },
    { path: '2·否则.3', branch: 'ifSteps', index: 0 },
  ]) {
    const context = { scope: '子程序', insertion, variables: [{ name: '已有', type: 'Text' }] };
    const { calls, run } = mockChat((request) => assistant(request, null, [{
      id: 'insert', type: 'function',
      function: { name: 'proposeAction', arguments: JSON.stringify({ operation: 'append', ...plan }) },
    }]));
    const result = await run({ mode: 'auto', allowedModes: ['append'], context });
    assert.equal(result.operation, 'append');
    assert.deepEqual(result.plan, plan);
    const { messages, tools } = calls[0].request;
    const system = messages.find((m) => m.role === 'system').content;
    assert.match(system, /context\.insertion\.path/);
    assert.match(system, /"operation":"append"/);
    assert.doesNotMatch(system, /末尾|"operation":"new"/);
    assert.deepEqual(JSON.parse(messages.find((m) => m.role === 'user').content).context, context);
    const schema = tools.find((tool) => tool.function.name === 'proposeAction').function.parameters;
    assert.deepEqual(schema.properties.operation.enum, ['append']);
    assert.equal(schema.properties.insertion, undefined);
    safeRequest(calls[0].options, config.apiKey);
  }
});

test('错误插入位置、额外原文或混合操作在发送前拒绝，不降级为末尾追加', async () => {
  const { run, calls } = mockChat();
  const insertion = { path: '1', branch: 'ifSteps', index: 0 };
  const attempt = (point, overrides) => run({ mode: 'auto', allowedModes: ['append'],
    context: { title: '当前动作', insertion: point }, ...overrides });
  for (const changes of [
    { path: '' }, { path: '1:原始正文' }, { branch: 'steps' }, { branch: 'variables' },
    { index: -1 }, { index: 1.5 }, { index: '1' }, { index: 2 ** 53 }, { parent: { data: 'private' } },
  ]) await assert.rejects(attempt({ ...insertion, ...changes }), /不支持/);
  for (const overrides of [
    { mode: 'append' }, { mode: 'replace' }, { allowedModes: ['new', 'append'] },
    { allowedModes: ['append', 'replace'] }, { allowedModes: ['replace'] },
  ]) await assert.rejects(attempt(insertion, overrides), /不支持/);
  assert.equal(calls.length, 0);
});

test('仅指定替换时限定 replace，普通追加仍指向末尾，JSON 回退不能扩大允许范围或改写位置', async () => {
  const plan = { title: '提议', steps: [{ runner: 'sys:delay' }] };
  const testMode = (operation, context, patch) => {
    const { run, calls } = mockChat((request) => assistant(request, JSON.stringify({ ...plan, operation, ...patch })));
    return { calls, result: run({ mode: 'auto', allowedModes: [operation], context }) };
  };
  const selected = { title: '动作', selected: { runner: 'sys:notify' } };
  const replace = testMode('replace', selected);
  assert.equal((await replace.result).operation, 'replace');
  assert.match(replace.calls[0].request.messages.find((m) => m.role === 'system').content, /"operation":"replace"/);
  const append = testMode('append', { scope: '当前流程' });
  assert.equal((await append.result).operation, 'append');
  assert.match(append.calls[0].request.messages.find((m) => m.role === 'system').content, /作用域末尾/);
  const point = { ...selected, insertion: { path: '', branch: 'steps', index: 0 } };
  await assert.rejects(testMode('replace', selected, { operation: 'append' }).result, /不支持/);
  for (const patch of [{ operation: 'replace' }, { operation: 'new' }, { insertion: { index: 1 } },
    { steps: [{ runner: 'sys:invalid_example' }] }]) {
    await assert.rejects(testMode('append', point, patch).result, /方案未通过校验/);
  }
});
