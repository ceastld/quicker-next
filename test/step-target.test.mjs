import assert from 'node:assert/strict';
import { test } from 'node:test';
import { field, normalizeSteps } from '../public/model.js';
import { openDocument } from '../public/studio-model.js';
import { captureInsertion, insertAt, insertionCurrent, insertionLabel } from '../public/step-target.js';

const step = (note) => ({ stepRunnerKey: 'sys:notify', note });
const scopeOf = (data) => ({
  data, steps: normalizeSteps(field(data, 'steps'), {}, { remaining: 100 }),
});
const at = (scope, parent, key, index) => captureInsertion(scope, null, false, { parent, key, index });

function rejectInsertion(scope, point) {
  const before = JSON.stringify(scope.data);
  assert.equal(insertionCurrent(scope, point), false);
  assert.throws(() => insertAt(scope, point, [step('不会插入')]), /重新生成/);
  assert.equal(JSON.stringify(scope.data), before);
}

test('主列表默认追加，按原对象定位所选步骤前后，显式位置优先', () => {
  const left = step('重复');
  const right = step('重复');
  const scope = scopeOf({ Steps: [left, right] });
  const before = captureInsertion(scope, right, true);
  const after = captureInsertion(scope, left, false);
  assert.deepEqual(before.address, { path: '', branch: 'steps', index: 1 });
  assert.deepEqual(before.address, after.address);
  assert.equal(before.left, left);
  assert.equal(before.right, right);
  assert.equal(captureInsertion(scope).address.index, 2);
  assert.equal(captureInsertion(scope, left, true).address.index, 0);
  assert.equal(captureInsertion(scope, right, false).address.index, 2);
  const explicit = captureInsertion(scope, right, false, { parent: scope.data, key: 'steps', index: 0 });
  assert.equal(explicit.address.index, 0);
  assert.equal(insertionLabel('主流程', before.address), '在「主流程」第 2 位插入');
  insertAt(scope, before, [step('甲'), step('乙')]);
  assert.deepEqual(scope.data.Steps, [left, step('甲'), step('乙'), right]);
  assert.equal(scope.data.steps, undefined);
  rejectInsertion(scope, before);
  rejectInsertion(scope, after);
});

test('空主流程和未创建的 if/else 分支在确认之前不写入，地址只包含路径、分支和下标', () => {
  const main = scopeOf({ variables: [] });
  const tail = captureInsertion(main);
  assert.deepEqual(tail.address, { path: '', branch: 'steps', index: 0 });
  assert.equal(Object.hasOwn(main.data, 'steps'), false);
  insertAt(main, tail, [step('首步')]);
  assert.deepEqual(main.data.steps, [step('首步')]);
  rejectInsertion(main, tail);

  for (const key of ['ifSteps', 'elseSteps']) {
    const owner = { StepRunnerKey: 'sys:if', InputParams: { condition: { value: '私有参数' } } };
    const scope = scopeOf({ steps: [owner] });
    const original = JSON.stringify(scope.data);
    const point = at(scope, owner, key, 0);
    assert.equal(insertionCurrent(scope, point), true);
    assert.deepEqual(point.address, { path: '1', branch: key, index: 0 });
    assert.ok(Object.isFrozen(point.address));
    assert.doesNotMatch(JSON.stringify(point.address), /私有参数|InputParams|stepRunnerKey/i);
    assert.equal(JSON.stringify(scope.data), original);
    insertAt(scope, point, [step('新增')]);
    assert.deepEqual(owner[key], [step('新增')]);
    assert.equal(Object.hasOwn(owner, key === 'ifSteps' ? 'elseSteps' : 'ifSteps'), false);
    rejectInsertion(scope, point);
  }
});

test('嵌套否则分支使用父步骤路径，子步骤与否则插入彼此独立', () => {
  const a = step('原条件成立');
  const b = step('原否则');
  const inner = { StepRunnerKey: 'sys:if', IfSteps: [a], ElseSteps: [b] };
  const outer = { stepRunnerKey: 'sys:if', elseSteps: [step('前项'), inner] };
  const scope = scopeOf({ steps: [outer] });
  const yes = captureInsertion(scope, a, true);
  const no = captureInsertion(scope, b, false);
  assert.deepEqual(yes.address, { path: '1·否则.2', branch: 'ifSteps', index: 0 });
  assert.deepEqual(no.address, { path: '1·否则.2', branch: 'elseSteps', index: 1 });
  assert.equal(insertionLabel('主流程', yes.address), '在「步骤 1·否则.2 的子步骤」第 1 位插入');
  assert.equal(insertionLabel('主流程', no.address), '在「步骤 1·否则.2 的否则分支」第 2 位插入');
  insertAt(scope, yes, [step('条件成立')]);
  insertAt(scopeOf(scope.data), no, [step('否则甲'), step('否则乙')]);
  assert.deepEqual(inner.IfSteps, [step('条件成立'), a]);
  assert.deepEqual(inner.ElseSteps, [b, step('否则甲'), step('否则乙')]);
  assert.equal(outer.elseSteps[1], inner);
});

test('主程序和子程序即使路径、步骤内容相同也不能跨作用域定位或提交', () => {
  const steps = [{ stepRunnerKey: 'sys:if', ifSteps: [step('相同')] }];
  const doc = openDocument(JSON.stringify({ steps, subPrograms: [{ name: '子程序', steps }] }), null, {});
  const [main, sub] = doc.model().scopes;
  const child = sub.data.steps[0];
  assert.equal(captureInsertion(main, child.ifSteps[0], true), null);
  assert.equal(at(main, child, 'ifSteps', 0), null);
  assert.equal(at(main, sub.data, 'steps', 0), null);
  const point = at(sub, child, 'ifSteps', 1);
  rejectInsertion(main, point);
  rejectInsertion(sub, captureInsertion(main));
  insertAt(sub, point, [step('子程序新步骤')]);
  assert.deepEqual(main.data.steps, steps);
  assert.deepEqual(child.ifSteps.map((entry) => entry.note), ['相同', '子程序新步骤']);
});

test('相邻对象替换、列表换引用或长度变化均令原位置过期', () => {
  for (const change of [
    (data) => { data.steps[0] = { ...data.steps[0] }; },
    (data) => { data.steps[1] = { ...data.steps[1] }; },
    (data) => { data.steps = [...data.steps]; },
    (data) => { data.steps.push(step('尾部')); },
  ]) {
    const scope = scopeOf({ steps: [step('左'), step('右')] });
    const point = at(scope, scope.data, 'steps', 1);
    change(scope.data);
    rejectInsertion(scopeOf(scope.data), point);
  }
});

test('父步骤改位、移除或分支类型改变后不能向原列表写入', () => {
  for (const change of [
    (data) => { data.steps.unshift(step('前置')); },
    (data) => { data.steps.length = 0; },
    (data) => { data.steps[0].stepRunnerKey = 'sys:group'; },
  ]) {
    const parent = { stepRunnerKey: 'sys:if', elseSteps: [] };
    const data = { steps: [parent] };
    const point = at(scopeOf(data), parent, 'elseSteps', 0);
    change(data);
    rejectInsertion(scopeOf(data), point);
    assert.deepEqual(parent.elseSteps, []);
  }
});

test('按设计器的序列化快照撤销和重做，恢复后的同名位置拒绝旧引用', () => {
  const source = JSON.stringify({ operationType: 'xAction', operationPayload: JSON.stringify({
    steps: [{ stepRunnerKey: 'sys:if', ifSteps: [step('已有')] }], extension: '保留',
  }) });
  const doc = openDocument(source, null, {});
  const scope = doc.model().scopes[0];
  const point = at(scope, scope.data.steps[0], 'elseSteps', 0);
  const before = doc.serialize();
  assert.equal(before, source);
  insertAt(scope, point, [step('第一步'), step('第二步')]);
  const after = doc.serialize();
  const undone = openDocument(before, doc.item, {});
  assert.equal(undone.serialize(), source);
  const restored = undone.model().scopes[0];
  assert.equal(Object.hasOwn(restored.data.steps[0], 'elseSteps'), false);
  rejectInsertion(restored, point);
  const redone = openDocument(after, doc.item, {}).model().scopes[0];
  assert.deepEqual(redone.data.steps[0].elseSteps.map((entry) => entry.note), ['第一步', '第二步']);
  assert.equal(redone.data.extension, '保留');
});

test('拒绝越界、非整数、未知字段、错误列表及不支持的分支', () => {
  const leaf = step('无分支');
  const loop = { stepRunnerKey: 'sys:loop', ifSteps: [] };
  const broken = { stepRunnerKey: 'sys:if', ifSteps: {} };
  const scope = scopeOf({ steps: [leaf, loop, broken] });
  const before = JSON.stringify(scope.data);
  for (const index of [-1, 4, 1.2, '1', null, undefined, NaN, Infinity]) {
    assert.equal(at(scope, scope.data, 'steps', index), null);
  }
  assert.equal(at(scope, scope.data, 'variables', 0), null);
  assert.equal(at(scope, leaf, 'ifSteps', 0), null);
  assert.equal(at(scope, loop, 'elseSteps', 0), null);
  assert.equal(at(scope, broken, 'ifSteps', 0), null);
  assert.equal(at(scope, loop, 'ifSteps', 0).address.path, '2');
  assert.equal(captureInsertion(null), null);
  assert.equal(insertionCurrent(null, captureInsertion(scope)), false);
  rejectInsertion(scope, null);
  assert.equal(JSON.stringify(scope.data), before);
});

test('提交时重新校验点位结构，即使空表没有相邻步骤也不接受伪造的地址', () => {
  const scope = scopeOf({ variables: [] });
  const point = captureInsertion(scope);
  for (const candidate of [{}, { address: null }, { address: point.address }, { ...point, parent: null }]) {
    rejectInsertion(scope, candidate);
  }
  for (const override of [
    { index: 800 }, { index: -1 }, { index: 0.5 }, { index: '0' },
    { index: undefined }, { branch: 'variables' }, { branch: 'ifSteps' }, { path: '1' },
  ]) {
    rejectInsertion(scope, { ...point, address: { ...point.address, ...override } });
  }
  assert.equal(Object.hasOwn(scope.data, 'steps'), false);
});

test('视图尚未重建时也拒绝原始树上已脱离、换位或迁入另一分支的父步骤', () => {
  for (const change of [
    (data) => { data.steps.length = 0; },
    (data) => { data.steps[0].elseSteps.reverse(); },
    (data) => {
      const parent = data.steps[0];
      parent.ifSteps = parent.elseSteps;
      delete parent.elseSteps;
    },
  ]) {
    const inner = { stepRunnerKey: 'sys:if' };
    const data = { steps: [{ stepRunnerKey: 'sys:if', elseSteps: [step('前置'), inner] }] };
    const staleScope = scopeOf(data);
    const point = at(staleScope, inner, 'ifSteps', 0);
    assert.equal(insertionCurrent(staleScope, point), true);
    change(data);
    rejectInsertion(staleScope, point);
    assert.equal(Object.hasOwn(inner, 'ifSteps'), false);
  }
});
