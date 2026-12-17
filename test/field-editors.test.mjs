import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepEditorType, stepInputEditor, stepInputPreview } from '../public/field-editors.js';
import { keyDraft, keyOperationPreview, keyPreview } from '../public/key-editor.js';
import { createSubprogramLoader, subprogramTarget } from '../public/subprogram-target.js';
import { parameterFields } from '../public/parameter-fields.js';
import { makeViewer, normalizeSteps } from '../public/model.js';
import { cloudKey } from '../public/sync.js';
import { setParam } from '../public/studio-model.js';
import '../public/command-form.js';
import '../public/operation-form.js';
import '../public/designer.js';

test('步骤属性按模块与字段匹配，不接管普通字符串、字典键和动态值', () => {
  assert.equal(stepEditorType('sys:dictoperations', 'key'), null);
  assert.equal(stepEditorType('sys:subprogram', 'var:key'), null);
  assert.equal(stepEditorType('sys:KEYOPERATION', 'Key').mode, 'single');
  assert.equal(stepEditorType('sys:activateprocessmainwindow', 'Hotkey').mode, 'sendkeys');
  assert.equal(stepEditorType('sys:GetWindowTitle', 'procIdOrName').kind, 'nameOrPid');
  assert.equal(stepEditorType('sys:WaitWindow', 'processName').kind, 'name');
  assert.equal(stepEditorType('sys:chromecontrol', 'mainProcessId').kind, 'pid');
  for (const value of ['$$foo', '$={key}', { data: 1 }]) {
    assert.equal(stepInputEditor({ runner: 'sys:keyinput', key: 'keys', value }), null);
  }
});

test('点选修饰键、添加序列和移除时以打开前快照判断变化，取消时不写回', () => {
  const original = { CtrlKeys: [17], Keys: [75], Extension: 'kept' };
  const draft = keyDraft('sequence', original);
  const { state } = draft;
  assert.equal(draft.changed(state), false);
  state.ctrlKeys.push(16);
  state.keys.push(67);
  assert.equal(draft.changed(state), true);
  assert.deepEqual(original.Keys, [75]);
  assert.deepEqual(original.CtrlKeys, [17]);
  assert.deepEqual(JSON.parse(draft.encode(state)), { CtrlKeys: [17, 16], Keys: [75, 67], Extension: 'kept' });
  state.ctrlKeys.pop();
  state.keys.pop();
  assert.equal(draft.changed(state), false);
  const mods = keyDraft('modifiers', '');
  mods.state.ctrlKeys.push(17, 18);
  assert.equal(mods.changed(mods.state), true);
  assert.equal(mods.encode(mods.state), 'ctrl,alt');
  const list = keyDraft('list', 'F3');
  list.state.keys.push(115);
  assert.equal(list.changed(list.state), true);
  assert.equal(list.encode(list.state), 'F3,F4');
});

test('步骤和基本操作显示人可读的摘要，不改写混合 SendKeys 文本', () => {
  assert.equal(keyOperationPreview('Input.KeyInput', { CtrlKeys: [17], Keys: [75, 67] }), 'Ctrl + K → C');
  assert.equal(keyOperationPreview('Input.Hotkey', { Data: '2|67' }), 'Ctrl + C');
  assert.equal(keyPreview('sendkeys', '^a^c{ENTER 2}'), '^a^c{ENTER 2}');
  assert.equal(stepInputPreview({ key: 'sys:waitkeyboard', inputs: [
    { key: 'operation', value: 'waitKeyDown' }, { key: 'waitingKeys', value: 'A,F2' }, { key: 'modifierKeys', value: 'ctrl' },
  ] }), 'Ctrl + A / F2');
  assert.equal(stepInputPreview({ key: 'sys:activateprocessmainwindow', inputs: [
    { key: 'process', variable: '目标' }, { key: 'hotkey', value: '%{F4}' },
  ] }), '{目标} · Alt + F4');
});

const item = { key: '2:abc', type: 2, id: 'abc', title: '公共工具', etag: 'v1' };
const stateFor = () => ({ items: [item], cache: new Map(), documents: new Map(), user: {}, session: 'first' });
const body = (name) => ({ content: JSON.stringify({ Variables: [
  { Key: 'cmd', ParamName: name, IsInput: true },
  { Key: 'handleActionParam', ParamName: '处理参数', Type: 2, IsInput: true },
  { Key: 'host_backend', ParamName: '后端', IsInput: true,
    InputParamInfo: { SelectionItems: '本机|rust\n远程|remote', OnlyUseSelect: true } },
] }) });

test('延迟加载公共子程序时合并并发请求，变量别名、布尔与选项均保留原始参数键', async () => {
  const state = stateFor();
  let requests = 0;
  const loadSubprogram = createSubprogramLoader(state, async () => { requests++; return body('命令'); });
  const data = { StepRunnerKey: 'sys:subprogram', InputParams: {
    subProgram: { Value: '%%abc' }, summary: { Value: 'clip toggle' }, 'var:cmd': { Value: 'clip toggle' },
    'var:handleActionParam': { Value: 'true' }, 'var:host_backend': { Value: 'rust' },
  } };
  const [step] = normalizeSteps([data], {}, { remaining: 3 });
  const target = subprogramTarget({ step, items: state.items, loadSubprogram });
  assert.equal(target, loadSubprogram(item.key));
  const metadata = await target;
  assert.equal(loadSubprogram(item.key), metadata);
  assert.equal(requests, 1);
  const defs = parameterFields(step, 'input', metadata);
  assert.deepEqual(defs.filter((d) => d.key.startsWith('var:')).map((d) => d.name), ['命令', '处理参数', '后端']);
  assert.equal(defs.some((d) => d.key === 'summary'), false);
  assert.equal(defs.find((d) => d.name === '处理参数').type, 'Boolean');
  const backend = defs.find((d) => d.name === '后端');
  assert.deepEqual(backend.choices[1], ['remote', '远程']);
  setParam(data, 'input', backend.key, 'value', 'remote');
  assert.equal(data.InputParams['var:host_backend'].Value, 'remote');
  assert.equal(data.InputParams.summary.Value, 'clip toggle');
  state.documents.set(cloudKey(item), body('本地编辑'));
  assert.equal(loadSubprogram(item.key).variables[0].data.ParamName, '本地编辑');
  assert.equal(loadSubprogram(item.key, false).variables[0].data.ParamName, '命令');
});

test('版本或账号改变后丢弃迟到的子程序响应，离线与内部调用不请求云端', async () => {
  const state = stateFor();
  const loader = createSubprogramLoader(state, async () => { state.session = 'next'; return body('旧版'); });
  assert.equal(await loader(item.key), null);
  assert.equal(state.cache.size, 0);
  state.offline = true;
  assert.equal(loader(item.key), null);
  const model = makeViewer({ type: 2 }, { SubPrograms: [JSON.parse(body('局部').content)],
    Steps: [{ StepRunnerKey: 'sys:subprogram', InputParams: { subProgram: { Value: 'inner' } } }] });
  const [scope, target] = model.scopes;
  target.name = 'inner';
  assert.equal(subprogramTarget({ step: scope.steps[0], scope, model, items: [], loadSubprogram: assert.fail }), target);
});
