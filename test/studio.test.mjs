import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { actionContent, flowContent, programContent } from '../fixtures/quicker.mjs';
import { prepareProgram } from '../program-service.mjs';
import { compileProposal } from '../public/agent-plan.js';
import { field, resolveStepTarget } from '../public/model.js';
import {
  branches, canCreateAccountAction, duplicateStep, moveStep, newAction, newStep, openDocument,
  put, restoreDocument, setParam, setVariable,
} from '../public/studio-model.js';

const catalog = JSON.parse(readFileSync(new URL('../public/assets/step-catalog.json', import.meta.url)));
const open = (source) => openDocument(source, null, catalog);

test('手动新建、Agent 提议和重新打开的本机草稿均可首次保存到账号，无需继续编辑', () => {
  const raw = newAction();
  assert.equal(canCreateAccountAction(open(JSON.stringify(raw)), {}, []), true);
  const proposal = compileProposal({
    title: '提醒', steps: [{ runner: 'sys:notify', inputs: { msg: '完成' } }],
  }, catalog, {});
  raw.presentation.title = proposal.title;
  raw.operationPayload.steps = proposal.steps;
  raw.options = { doNotClosePanel: true };
  raw.settings = { skipCheckUpdate: false };
  const doc = open(JSON.stringify(raw));
  assert.equal(canCreateAccountAction(doc, { dirty: true }, []), true);
  const reopened = open(doc.serialize());
  assert.equal(canCreateAccountAction(reopened, { stored: true, dirty: false }, []), true);
  assert.equal(canCreateAccountAction(reopened, {}, [{ type: 1, id: raw.id }]), false);
  assert.equal(canCreateAccountAction(reopened, {}, [{ type: 2, id: raw.id }]), true);
});

test('示例、导入、云端条目及其草稿，以及已有分享身份的动作不可当作首次创建', () => {
  const raw = newAction();
  const doc = open(JSON.stringify(raw));
  for (const session of [{ sample: true }, { cloud: true }, { imported: true, stored: true }]) {
    assert.equal(canCreateAccountAction(doc, session, []), false);
  }
  const draft = openDocument(doc.serialize(), { type: 1, id: raw.id }, catalog);
  assert.equal(canCreateAccountAction(draft, { stored: true }, []), false);
  for (const change of [
    { metadata: {} }, { sharedActionInfo: {} }, { useSource: true }, { isProtected: true },
    { id: 'invalid' }, { operationType: 'Input.SendText' }, { presentation: { title: ' ' } },
    { operationPayload: { ...raw.operationPayload, steps: undefined } },
  ]) assert.equal(canCreateAccountAction(open(JSON.stringify({ ...raw, ...change })), {}, []), false);
  assert.equal(canCreateAccountAction(open(programContent), {}, []), false);
});

test('首次保存后撤销本地编辑保留云端身份、创建时间和分享绑定，后续可按原账号动作保存', () => {
  const raw = newAction();
  const before = JSON.stringify(raw);
  const entry = { type: 1, id: raw.id, title: '保存后', revision: 1, sync: { ItemMetadata: '{}' } };
  raw.presentation.title = entry.title;
  raw.metadata = { createTimeUtc: '2025-01-01T00:00:00Z', lastEditTimeUtc: '2025-01-02T00:00:00Z' };
  raw.sharedActionInfo = { sharedActionId: crypto.randomUUID(), sharedActionRevision: 1 };
  const content = JSON.stringify(raw);
  const cloud = openDocument(content, entry, catalog);
  const undo = restoreDocument(before, cloud, catalog);
  assert.equal(undo.item, entry);
  assert.equal(canCreateAccountAction(undo, {}, []), false);
  assert.equal(undo.root.presentation.title, JSON.parse(before).presentation.title);
  const result = prepareProgram(entry, content, undo.serialize());
  const saved = JSON.parse(result.raw);
  assert.equal(saved.id, raw.id);
  assert.deepEqual(saved.sharedActionInfo, raw.sharedActionInfo);
  assert.equal(saved.metadata.createTimeUtc, raw.metadata.createTimeUtc);
  assert.deepEqual(result.preview.changes, ['presentation']);
  assert.equal(restoreDocument(content, undo, catalog).serialize(), content);
});

test('普通步骤的空列表不产生分支，未知模块保留真实子步骤且不改原文', () => {
  const leaf = { StepRunnerKey: 'sys:assign', IfSteps: [], ElseSteps: [] };
  const source = JSON.stringify({ Steps: [
    leaf, { Key: 'sys:loopCounter', IfSteps: [], ElseSteps: [] },
    { Key: 'sys:ifCustom', IfSteps: [leaf], ElseSteps: [leaf] },
    { Key: 'custom:extra', IfSteps: [], ElseSteps: [leaf] },
  ] });
  const doc = open(source);
  const steps = doc.model().scopes[0].steps;
  const expected = [[], [], [['ifSteps', '子步骤'], ['elseSteps', '否则']], [['elseSteps', '否则']]];
  assert.deepEqual(steps.map(branches), expected);
  assert.deepEqual(steps.map((step) => step.branches.map((branch) => branch.name)),
    expected.map((parts) => parts.map(([, name]) => name)));
  assert.equal(steps[2].branches[1].steps[0].path, '3·否则.1');
  assert.equal(doc.serialize(), source);
});

test('步骤组、单条件、双分支和循环按模块区分，空容器保留编辑入口', () => {
  const condition = [['ifSteps', '条件成立']];
  const both = [...condition, ['elseSteps', '否则']];
  const loop = [['ifSteps', '循环体']];
  const cases = [
    ['SYS:Group', [['ifSteps', '组内步骤']]], ['sys:SimpleIf', condition], ['IF-ONLY', condition],
    ['sys:If', both], ['IF', both], ['sys:each', loop], ['SYS:Repeat', loop], ['LOOP', loop],
  ];
  for (const [key, expected] of cases) {
    const fresh = newStep(key, catalog[key.toLowerCase()]);
    assert.deepEqual(Object.keys(fresh).filter((name) => name.endsWith('Steps')), expected.map(([name]) => name), key);
    for (const modules of [catalog, {}]) {
      const step = { StepRunnerKey: key };
      const source = JSON.stringify({ Steps: [step] });
      const doc = openDocument(source, null, modules);
      assert.deepEqual(branches(doc.model().scopes[0].steps[0]), expected, key);
      assert.equal(doc.serialize(), source);
      step.IfSteps = [{ StepRunnerKey: 'sys:delay' }];
      step.ElseSteps = expected.length === 2 ? step.IfSteps : [];
      const shown = openDocument(JSON.stringify({ Steps: [step] }), null, modules).model().scopes[0].steps[0];
      assert.deepEqual(branches(shown), expected, key);
      assert.deepEqual(shown.branches.map((branch) => branch.name), expected.map(([, name]) => name), key);
    }
  }
  assert.deepEqual(branches({ key: 'custom:condition', runner: { StepType: 'IF' } }), both);
  assert.deepEqual(branches({ key: 'custom:loop', runner: { stepType: 'loop' } }), loop);
});

test('组合动作的分支插入、跨分支移动、复制和独立子程序可重新打开', () => {
  const doc = open(flowContent);
  const main = doc.model().scopes[0];
  const branch = main.steps[0].data;
  const delay = newStep('sys:delay', catalog['sys:delay']);
  branch.ifSteps.push(delay);
  setParam(delay, 'input', 'delayMs', 'value', '700');
  moveStep(branch.ifSteps, delay, branch.elseSteps, 0);
  assert.throws(() => moveStep(main.data.steps, branch, branch.ifSteps, 0), /自己的分支/);
  const copy = duplicateStep(branch);
  copy.elseSteps[0].note = '副本';
  assert.equal(delay.note, undefined);
  const reopened = open(doc.serialize()).model();
  assert.equal(reopened.scopes[0].steps[0].branches[1].steps[0].inputs[0].value, '700');
  assert.equal(reopened.scopes[1].name, '清理文本');
  assert.equal(open(programContent).type, 2);
  const empty = open(programContent);
  empty.root.steps.push(delay);
  assert.equal(open(empty.serialize()).model().scopes[0].steps[0].name, '等待时间');
});

test('变量改名同步更新当前作用域的输入、输出和表达式，保留子程序的局部名称', () => {
  const doc = open(JSON.stringify(newAction(true)));
  const main = doc.model().scopes[0];
  const old = main.variables[1].data;
  assert.throws(() => setVariable(main, old, { key: '选中文本' }), /同名/);
  setVariable(main, old, { ...old, key: '修剪结果' });
  setVariable(main, main.variables[0].data, { key: '选区', type: 0 });
  const model = open(doc.serialize()).model();
  const condition = model.scopes[0].steps[1];
  assert.match(condition.inputs[0].value, /\{选区\}/);
  const [call, write] = condition.branches[0].steps;
  assert.equal(write.inputs[0].variable, '修剪结果');
  assert.equal(call.outputs[0].variable, '修剪结果');
  assert.equal(call.outputs[0].key, 'var:结果');
  assert.equal(resolveStepTarget(call, model.scopes[0], model, []).scope, 'main/0');
  assert.equal(model.scopes[1].variables[1].name, '结果');
  const sub = model.scopes[1];
  const output = sub.variables[1].data;
  setVariable(sub, output, { ...output, key: '处理后' }, model);
  assert.equal(call.data.outputParams['var:处理后'], '修剪结果');
  assert.equal(call.data.outputParams['var:结果'], undefined);
});

test('编辑并导出时保留旧版嵌套字符串、字段大小写、大整数和未知字段', () => {
  const doc = open(actionContent);
  put(doc.payload, 'text', '编辑');
  assert.match(doc.serialize(), /"number":9007199254740993/);
  const legacy = open(JSON.stringify({ OperationType: 'xAction', OperationPayload: JSON.stringify({
    Data: JSON.stringify({ Steps: [{ StepRunnerKey: 'sys:assign', InputParams: { input: { Value: '旧值', Extra: 42 } } }] }),
  }) }));
  const step = legacy.model().scopes[0].steps[0].data;
  setParam(step, 'input', 'input', 'variable', 'a');
  setParam(step, 'input', 'input', 'value', '新值');
  const raw = JSON.parse(legacy.serialize());
  const stored = JSON.parse(JSON.parse(raw.OperationPayload).Data).Steps[0];
  assert.equal(field(stored.InputParams.input, 'value'), '新值');
  assert.equal(stored.InputParams.input.Extra, 42);
  assert.equal(field(stored.InputParams.input, 'varKey'), undefined);
  assert.throws(() => open('{"name":"无效"}'), /请选择/);
});

test('紧凑格式绑定切换、原始字典键及受保护子程序处理', () => {
  const step = { Inputs: { 'input.var': 'a' }, Outputs: {} };
  setParam(step, 'input', 'input', 'value', 'b');
  assert.deepEqual(step.Inputs, { input: 'b' });
  setParam(step, 'input', '__proto__', 'variable', 'b');
  assert.equal(step.Inputs['__proto__.var'], 'b');
  assert.throws(() => open('{"name":"子程序","isProtected":true,"steps":[]}'), /仅支持查看/);
});
