import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { normalizeModelPlan, PlanIssue } from '../public/agent-contract.js';
import { compileProposal } from '../public/agent-plan.js';

const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url), 'utf8'));
const runner = 'sys:csscript';
const script = 'public static string Exec(Quicker.Public.IStepContext context) {\n  return context.GetVarValue<string>("输入");\n}';
const scriptForLp = 'public static string Exec(string paramValue) => paramValue;';
const scriptForAssembly = 'namespace Demo { public static class Example { } }';
const low = { mode: 'low_permission_roslyn', scriptForLp, paramValue: { var: '输入' } };
const assembly = { mode: 'generate_assembly', scriptForAssembly };
const output = { output: '结果' };
const cs = (inputs, outputs) => ({ runner, inputs, outputs });
const plan = (...steps) => ({
  title: '检查脚本绑定', steps,
  variables: [{ name: '输入', type: 'Text' }, { name: '结果', type: 'Text' },
    { name: '成功', type: 'Boolean' }, { name: '程序集', type: 'Object' }],
});
const compile = (step) => compileProposal(plan(step), catalog).steps[0];

function checkIssue(step, kind, field, direction, options = []) {
  assert.throws(() => compile(step), (error) => {
    assert.ok(error instanceof PlanIssue);
    const issue = error.issue;
    assert.equal(issue.path, '1');
    assert.equal(issue.runner, runner);
    assert.equal(issue.kind, kind);
    assert.equal(issue.field, field);
    assert.equal(issue.direction, direction);
    assert.deepEqual([...issue.options].sort(), [...options].sort());
    return true;
  });
}

test('仅为明确的 C# 模式修正模型 output，保留其他字段、变量绑定和源代码', () => {
  const source = plan({
    runner: 'sys:if', inputs: { condition: 'true' },
    ifSteps: [{ ...cs({ script }, { ...output, isSuccess: '成功' }), note: '保留\n备注' }],
    elseSteps: [{ runner: 'sys:delay' }, cs(low, output)],
  }, { runner: 'sys:getselectedtext', outputs: output });
  const original = structuredClone(source);
  const { plan: next, changes } = normalizeModelPlan(source, catalog);
  assert.deepEqual(changes, [
    { path: '1.1', mode: 'normal_roslyn', from: 'output', to: 'rtn' },
    { path: '1·否则.2', mode: 'low_permission_roslyn', from: 'output', to: 'resp' },
  ]);
  const expected = structuredClone(source);
  expected.steps[0].ifSteps[0].outputs = { rtn: '结果', isSuccess: '成功' };
  expected.steps[0].elseSteps[1].outputs = { resp: '结果' };
  assert.deepEqual(next, expected);
  assert.deepEqual(source, original);
  assert.deepEqual(normalizeModelPlan(next, catalog), { plan: next, changes: [] });
  const [branch] = compileProposal(next, catalog).steps;
  assert.equal(branch.ifSteps[0].inputParams.script.value, script);
  assert.equal(branch.elseSteps[1].inputParams.paramValue.varKey, '输入');
  assert.deepEqual(branch.ifSteps[0].outputParams, { rtn: '结果', isSuccess: '成功' });
  assert.deepEqual(branch.elseSteps[1].outputParams, { resp: '结果' });
});

test('遇到动态模式、脚本或输出冲突、重复键、非字符串和非目标模块时不猜测', () => {
  const source = plan(
    cs({ script, mode: { var: '输入' } }, output),
    cs({ script, mode: '$={输入}' }, output),
    cs({ script, mode: '$$模式{输入}' }, output),
    cs({ script, mode: 'future' }, output),
    cs({ script, mode: 'normal_roslyn', Mode: 'low_permission_roslyn' }, output),
    cs({ script, SCRIPT: 'return 2;' }, output),
    cs({ script, scriptForLp }, output),
    cs({ script, wrongInput: '未识别的参数' }, output),
    cs({ scriptForLp }, output),
    cs(assembly, output),
    cs({ ...low, waitResp: 'false' }, output),
    cs({ ...low, waitResp: '0' }, output),
    cs({ ...low, waitResp: { var: '成功' } }, output),
    cs({ ...low, waitResp: '$={成功}' }, output),
    cs({ script }, { ...output, Output: '输入' }),
    cs({ script }, { ...output, rtn: '输入' }),
    cs(low, { ...output, resp: '输入' }),
    cs({ script }, { ...output, unrelated: '输入' }),
    cs({ script }, { resp: '结果' }),
    cs({ script }, { output: { var: '结果' } }),
    cs({ script }, { output: 1 }),
    { runner: 'sys:runscript', inputs: { script }, outputs: output },
  );
  const original = structuredClone(source);
  const result = normalizeModelPlan(source, catalog);
  assert.deepEqual(result.changes, []);
  assert.deepEqual(result.plan, original);
  assert.deepEqual(source, original);
});

test('目录缺失、缺少目标键或已支持 output 时不改写未来模块契约', () => {
  const source = plan(cs({ script }, output));
  const original = catalog[runner];
  for (const defs of [[], [...original.outputDefinitions, { key: 'output', type: 'Text' }]]) {
    const custom = { [runner]: { ...original, outputDefinitions: defs } };
    assert.deepEqual(normalizeModelPlan(source, custom), { plan: source, changes: [] });
  }
  assert.deepEqual(normalizeModelPlan(source, {}), { plan: source, changes: [] });
});

test('普通模式的字符串返回值使用 rtn，编译器严格拒绝通用 output 和低权限字段', () => {
  const result = compile(cs({ script, runOnUiThread: 'sta', enableCache: 'false', stopIfFail: 'true',
    reference: 'Demo.dll' }, { rtn: '结果', isSuccess: '成功' }));
  assert.equal(result.inputParams.mode.value, 'normal_roslyn');
  assert.equal(result.inputParams.script.value, script);
  assert.equal(result.inputParams.waitMs, undefined);
  assert.deepEqual(result.outputParams, { rtn: '结果', isSuccess: '成功' });
  const inputs = ['mode', 'script', 'reference', 'enableCache', 'runOnUiThread', 'stopIfFail'];
  for (const field of ['paramValue', 'waitMs', 'waitResp', 'scriptForLp', 'scriptForAssembly']) {
    checkIssue(cs({ script, [field]: '1' }), 'mode', field, 'inputs', inputs);
  }
  checkIssue(cs({ script }, output), 'unknown', 'output', 'outputs', ['isSuccess', 'rtn']);
  checkIssue(cs({ script }, { resp: '结果' }), 'mode', 'resp', 'outputs', ['isSuccess', 'rtn']);
  checkIssue(cs({ script, code: '私有源码' }), 'unknown', 'code', 'inputs', inputs);
  checkIssue(cs({}), 'required', 'script', 'inputs');
});

test('低权限模式默认等待时间来自目录，等待时绑定 resp，关闭等待时只可绑定成功状态', () => {
  const result = compile(cs(low, { resp: '结果', isSuccess: '成功' }));
  assert.equal(result.inputParams.waitMs.value, '10000');
  assert.equal(result.inputParams.scriptForLp.value, scriptForLp);
  assert.equal(result.inputParams.script, undefined);
  assert.deepEqual(result.outputParams, { resp: '结果', isSuccess: '成功' });
  assert.equal(compile(cs({ ...low, waitMs: '2500', waitResp: 'true' }, { resp: '结果' })).inputParams.waitMs.value, '2500');
  for (const waitResp of ['false', 'FALSE', '0']) {
    const inputs = { ...low, waitResp };
    checkIssue(cs(inputs, { resp: '结果' }), 'noResponse', 'resp', 'outputs');
    assert.deepEqual(compile(cs(inputs, { isSuccess: '成功' })).outputParams, { isSuccess: '成功' });
  }
  checkIssue(cs(low, { rtn: '结果' }), 'mode', 'rtn', 'outputs', ['isSuccess', 'resp']);
  checkIssue(cs({ ...low, runOnUiThread: 'ui' }), 'mode', 'runOnUiThread', 'inputs',
    ['mode', 'scriptForLp', 'paramValue', 'reference', 'enableCache', 'waitResp', 'waitMs', 'stopIfFail']);
});

test('生成程序集只允许完整源码和公共输入，支持程序集、路径及成功状态输出', () => {
  const outputs = { rtnAssembly: '程序集', assemblyPath: '结果', isSuccess: '成功' };
  const result = compile(cs({ ...assembly, reference: 'Demo.dll', stopIfFail: 'true' }, outputs));
  assert.deepEqual(result.outputParams, outputs);
  assert.equal(result.inputParams.scriptForAssembly.value, scriptForAssembly);
  assert.equal(result.inputParams.waitMs, undefined);
  for (const key of ['rtn', 'resp']) {
    checkIssue(cs(assembly, { [key]: '结果' }), 'mode', key, 'outputs', Object.keys(outputs));
  }
  checkIssue(cs({ ...assembly, enableCache: 'true' }), 'mode', 'enableCache', 'inputs',
    ['mode', 'scriptForAssembly', 'reference', 'stopIfFail']);
});

test('重复参数和枚举诊断区分输入与输出，只列当前字段的合法选项', () => {
  checkIssue(cs({ script, Script: 'private' }), 'duplicate', 'Script', 'inputs');
  checkIssue(cs({ script }, { rtn: '结果', RTN: '输入' }), 'duplicate', 'RTN', 'outputs');
  checkIssue(cs({ script, mode: 'future' }), 'enum', 'mode', 'inputs',
    ['normal_roslyn', 'low_permission_roslyn', 'generate_assembly']);
  checkIssue(cs({ script, runOnUiThread: 'true' }), 'enum', 'runOnUiThread', 'inputs',
    ['auto', 'ui', 'background', 'sta', 'staLongRun']);
});

test('嵌套诊断路径精确落到否则分支内的步骤，不把脚本内容或绑定值带入诊断', () => {
  const source = plan({ runner: 'sys:delay' }, {
    runner: 'sys:if', inputs: { condition: 'true' },
    elseSteps: [{ runner: 'sys:group', ifSteps: [
      { runner: 'sys:delay' }, cs({ script }, { resp: '结果' }),
    ] }],
  });
  assert.throws(() => compileProposal(source, catalog), (error) => {
    assert.ok(error instanceof PlanIssue);
    const { issue } = error;
    assert.equal(issue.path, '2·否则.1.2');
    assert.equal(issue.runner, runner);
    assert.equal(issue.kind, 'mode');
    assert.equal(issue.mode, 'normal_roslyn');
    assert.equal(issue.direction, 'outputs');
    assert.equal(issue.field, 'resp');
    assert.deepEqual(issue.options, ['isSuccess', 'rtn']);
    assert.doesNotMatch(JSON.stringify(issue) + error.message, /GetVarValue|IStepContext|结果/);
    return true;
  });
});
