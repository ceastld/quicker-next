import test from 'node:test';
import assert from 'node:assert/strict';
import { newAction, openDocument, setVariable } from '../public/studio-model.js';

function scenario(steps, variables, body = []) {
  const root = {
    steps,
    subPrograms: [
      { id: 'child', name: '目标', variables, steps: body },
      { id: 'other', name: '其他', variables: [], steps: [] },
    ],
  };
  const doc = openDocument(JSON.stringify(root));
  const model = doc.model();
  const scope = model.scopes[1];
  return {
    doc,
    rename(index, key) {
      const original = scope.variables[index].data;
      setVariable(scope, original, { ...original, key }, model);
    },
  };
}

const both = { key: 'cmd', isInput: true, isOutput: true, paramName: '命令行', extra: 9 };
const call = (inputs, outputs = {}) => ({
  stepRunnerKey: 'sys:subprogram', inputParams: { subProgram: { value: 'child' }, ...inputs }, outputParams: outputs,
});

test('示例包含可读的参数显示名，调用步骤使用 v2 的 var: 原生键', () => {
  const doc = openDocument(JSON.stringify(newAction(true)));
  const [main, sub] = doc.model().scopes;
  assert.deepEqual(sub.variables.map(({ data }) => data.paramName), ['选中的文本', '结果文本']);
  const step = main.data.steps[1].ifSteps[0];
  assert.deepEqual(step.inputParams, { subProgram: { value: sub.id }, 'var:原文': { varKey: '选中文本' } });
  assert.deepEqual(step.outputParams, { 'var:结果': '结果' });
});

test('按目标子程序更新分支中的输入输出，保留元数据、紧凑写法、旧裸键和原大小写', () => {
  const input = { VarKey: 'outer', Value: '原始值', Extra: { keep: true } };
  const output = { VarKey: 'result', Extra: 42 };
  const other = call({ subProgram: { value: 'other' }, 'var:cmd': input }, { 'var:cmd': output });
  const external = call({ subProgram: { value: '%%child' }, 'var:cmd': input });
  const { doc, rename } = scenario([
    { stepRunnerKey: 'sys:if', ifSteps: [call({ 'var:cmd': input }, { 'var:cmd': output })],
      elseSteps: [{ Key: 'SYS:SubProgram', Inputs: { subProgram: '目标', 'VAR:Cmd.VAR': 'outer' },
        Outputs: { 'var:cmd.var': 'result' } }] },
    call({ cmd: input }, { cmd: 'result' }),
    { key: 'sys:subprogram', inputs: { subProgram: 'child', 'cmd.var': 'outer' }, outputs: { cmd: 'result' } },
    other, external,
  ], [both]);
  rename(0, 'command');
  const [branch, bare, compact, sameName, global] = JSON.parse(doc.serialize()).steps;
  assert.deepEqual(branch.ifSteps[0], call({ 'var:command': input }, { 'var:command': output }));
  assert.deepEqual(branch.elseSteps[0].Inputs, { subProgram: '目标', 'VAR:command.VAR': 'outer' });
  assert.deepEqual(branch.elseSteps[0].Outputs, { 'var:command.var': 'result' });
  assert.deepEqual(bare, call({ command: input }, { command: 'result' }));
  assert.deepEqual(compact.inputs, { subProgram: 'child', 'command.var': 'outer' });
  assert.deepEqual(compact.outputs, { command: 'result' });
  assert.deepEqual(sameName, other);
  assert.deepEqual(global, external);
  assert.deepEqual(doc.root.subPrograms[0].variables[0], { ...both, key: 'command' });
});

test('只调整声明的方向，保留内置参数，旧裸键改为内置名称时使用原生前缀', () => {
  for (const key of ['subProgram', 'summary', 'stopIfFail', 'skipDebugOutput', 'isSuccess']) {
    const input = key !== 'isSuccess';
    const reserved = input ? { [key]: { value: key === 'subProgram' ? 'child' : 'meta' } } : {};
    const outputs = input ? {} : { isSuccess: 'success' };
    const variable = { key, isInput: input, isOutput: !input };
    const { doc, rename } = scenario([call({ ...reserved, ['var:' + key]: { value: 'in' } },
      { ...outputs, ['var:' + key]: 'out' })], [variable]);
    rename(0, 'next');
    assert.deepEqual(doc.root.steps[0], call({ ...reserved, ['var:' + (input ? 'next' : key)]: { value: 'in' } },
      { ...outputs, ['var:' + (input ? key : 'next')]: 'out' }));
  }
  const { doc, rename } = scenario([call({ cmd: { value: 'input' }, summary: { value: 'meta' } })], [both]);
  rename(0, 'summary');
  assert.deepEqual(doc.root.steps[0], call({ 'var:summary': { value: 'input' }, summary: { value: 'meta' } }));
});

test('后续调用存在冲突时，之前的调用、局部变量和表达式均保持原样', () => {
  for (const alias of ['next', 'VAR:next', 'next.var', 'var:Next.VAR']) {
    const { doc, rename } = scenario([
      call({ 'var:cmd': { value: 'first' } }),
      call({ cmd: { value: 'second' } }, { 'var:cmd': 'result', [alias]: 'taken' }),
    ], [both], [{ key: 'sys:assign', inputs: { input: '$={cmd}' } }]);
    const original = doc.serialize();
    assert.throws(() => rename(0, 'next'), /同名参数/);
    assert.equal(doc.serialize(), original);
  }
});

test('递归调用的变量名和绑定键可同步改大小写，紧凑后缀和旧值保留', () => {
  const { doc, rename } = scenario([], [both], [
    call({ 'var:cmd': { VarKey: 'cmd', Value: '备用', Extra: 1 } }, { 'var:cmd': 'cmd' }),
    { key: 'sys:subprogram', inputs: { subProgram: 'child', 'var:cmd.var': 'cmd' }, outputs: { 'var:cmd.var': 'cmd' } },
    { key: 'sys:assign', inputs: { input: '$={cmd}.Trim()' } },
  ]);
  rename(0, 'CMD');
  const [native, compact, assign] = doc.root.subPrograms[0].steps;
  assert.deepEqual(native, call({ 'var:CMD': { VarKey: 'CMD', Value: '备用', Extra: 1 } }, { 'var:CMD': 'CMD' }));
  assert.deepEqual(compact.inputs, { subProgram: 'child', 'var:CMD.var': 'CMD' });
  assert.deepEqual(compact.outputs, { 'var:CMD.var': 'CMD' });
  assert.equal(assign.inputs.input, '$={CMD}.Trim()');
});
