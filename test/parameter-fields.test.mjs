import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { makeViewer } from '../public/model.js';
import { parameterFields } from '../public/parameter-fields.js';
import { setParam } from '../public/studio-model.js';

const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url), 'utf8'));

function fields(params, variables, direction = 'input') {
  const data = { stepRunnerKey: 'sys:subProgram', ...params };
  const model = makeViewer({ type: 1 }, { steps: [data], subPrograms: [{ name: '任务', variables }] }, catalog);
  const [main, target] = model.scopes;
  const step = main.steps[0];
  return { data, step, definitions: parameterFields(step, direction, variables && target) };
}

test('v2 原生子程序显示 ParamName，回落到 Key，保留绑定、顺序、原键和内部数据', () => {
  const params = {
    InputParams: {
      SubProgram: { Value: '任务' }, Summary: { Value: '内部摘要' },
      'var:cmd': { Value: 'a', Extra: 'preserve' }, 'var:handleActionParam': { VarKey: '输入' },
    },
  };
  const original = structuredClone(params);
  const { data, step, definitions } = fields(params, [
    { Key: 'cmd', ParamName: '命令', Desc: '每行一个', IsInput: true, Type: 0, DefaultValue: 'help',
      InputParamInfo: { MultiLine: true } },
    { Key: 'handleActionParam', ParamName: '接收参数', Type: 2, IsInput: true },
    { Key: 'host_backend', ParamName: '', Type: 'Integer', IsInput: true, DefaultValue: 0 },
    { Key: 'returnValue', IsOutput: true },
  ]);
  assert.deepEqual(definitions.map((d) => d.key),
    ['subProgram', 'var:cmd', 'var:handleActionParam', 'var:host_backend', 'skipDebugOutput', 'stopIfFail']);
  const [, cmd, flag, host] = definitions;
  assert.equal(cmd.param, step.inputs[2]);
  assert.deepEqual([cmd.name, cmd.description, cmd.multiLine, cmd.defaultValue, cmd.type],
    ['命令', '每行一个', true, 'help', 'Text']);
  assert.deepEqual([flag.name, flag.type, flag.param.variable], ['接收参数', 'Boolean', '输入']);
  assert.deepEqual([host.name, host.type, host.defaultValue, host.param], ['host_backend', 'Integer', 0, undefined]);
  assert.deepEqual(params, original);
  setParam(data, 'input', cmd.key, 'value', 'new');
  setParam(data, 'input', host.key, 'variable', '端口');
  assert.deepEqual(data.InputParams['var:cmd'], { Value: 'new', Extra: 'preserve' });
  assert.deepEqual(data.InputParams['var:host_backend'], { varKey: '端口' });
  assert.equal(data.InputParams.Summary.Value, '内部摘要');
});

test('紧凑格式保留原键大小写，重复键优先原生 var:，缺少参数定义也不展示协议前缀', () => {
  const params = { inputs: { 'Cmd.var': '值', mode: 'legacy', 'VAR:Mode': 'active', summary: '隐藏', extra: 'text' } };
  const { data, definitions } = fields(params, [
    { name: 'cmd', paramName: '指令', isInput: true }, { key: 'mode', isInput: true },
  ]);
  const dynamic = definitions.slice(1, 3);
  assert.deepEqual(dynamic.map((d) => [d.key, d.name]), [['Cmd', '指令'], ['VAR:Mode', 'mode']]);
  assert.equal(dynamic[0].param.variable, '值');
  assert.equal(dynamic[1].param.value, 'active');
  assert.deepEqual(definitions.slice(5).map((d) => d.name), ['extra']);
  const missing = fields(params).definitions;
  assert.deepEqual(missing.slice(3).map((d) => [d.key, d.name]), [['Cmd', 'Cmd'], ['VAR:Mode', 'Mode'], ['extra', 'extra']]);
  setParam(data, 'input', dynamic[0].key, 'value', 'new');
  assert.equal(data.inputs.Cmd, 'new');
  assert.equal(Object.hasOwn(data.inputs, 'Cmd.var'), false);
  assert.equal(Object.hasOwn(data.inputs, 'var:cmd'), false);
});

test('输出变量保留绑定与类型，静态成功标记和用户定义同名字段独立', () => {
  const { definitions, data } = fields({ outputParams: { isSuccess: '状态', 'var:isSuccess': '用户状态', result: '值' } }, [
    { key: 'input', isInput: true },
    { key: 'isSuccess', isOutput: true, paramName: '子程序状态', type: 'Boolean' },
    { key: 'result', isOutput: true, paramName: '结果', varType: 12, description: '总数' },
    { key: 'other', isInput: true, isOutput: true, type: 97, customType: 'MyType' },
  ], 'output');
  assert.deepEqual(definitions.map((d) => [d.key, d.name, d.type, d.param?.variable]), [
    ['var:isSuccess', '子程序状态', 'Boolean', '用户状态'], ['result', '结果', 'Integer', '值'],
    ['var:other', 'other', 'Any', undefined], ['isSuccess', '是否成功', 'Boolean', '状态'],
  ]);
  assert.equal(definitions[1].description, '总数');
  setParam(data, 'output', definitions[2].key, 'variable', '其他');
  assert.equal(data.outputParams['var:other'], '其他');
});

test('输入选项保留值和空格，识别注释、自定义分隔符、图标提示及布尔自定义选项', () => {
  const { definitions } = fields({}, [
    { key: 'flag', isInput: true, type: 'boolean', inputParamInfo: {
      onlyUseSelect: true, selectionItems: '//// 说明\r\n[fa:Solid_Check]开启(提示(说明))|true\r\n关闭|false' } },
    { key: 'mode', isInput: true, inputParamInfo: {
      selectionItems: '\n|=::\n中文|名称::a::b  \nplain\n空::\n//// 注释' } },
    { key: 'invalid', isInput: true, inputParamInfo: { onlyUseSelect: true, selectionItems: '|=\ninvalid' } },
  ]);
  const [, flag, mode, invalid] = definitions;
  assert.equal(flag.type, 'Boolean');
  assert.equal(flag.onlyUseSelect, true);
  assert.deepEqual(flag.choices, [['true', '开启'], ['false', '关闭']]);
  assert.equal(mode.onlyUseSelect, false);
  assert.deepEqual(mode.choices, [['a::b  ', '中文|名称'], ['plain', 'plain'], ['', '空']]);
  assert.equal(invalid.choices, undefined);
  assert.equal(invalid.onlyUseSelect, false);
});

test('内部 summary 和显示参数 var:summary 互不影响，普通步骤的 summary、var: 字段均原样展示', () => {
  const { definitions } = fields({ inputs: { summary: '隐藏', 'var:summary': '内容' } }, [
    { key: 'summary', isInput: true, paramName: '摘要' },
  ]);
  assert.equal(definitions[1].name, '摘要');
  assert.equal(definitions[1].param.value, '内容');
  const step = { key: 'sys:example', inputs: [{ key: 'NAME' }, { key: 'summary' }, { key: 'var:cmd' }],
    runner: { inputDefinitions: [{ key: 'name', name: '名称', type: 'Text' }] } };
  const ordinary = parameterFields(step, 'input');
  assert.deepEqual(ordinary.map((d) => d.name), ['名称', 'summary', 'var:cmd']);
  assert.equal(ordinary[0].param, step.inputs[0]);
});
