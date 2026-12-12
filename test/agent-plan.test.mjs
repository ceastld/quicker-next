import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { compileProposal } from '../public/agent-plan.js';
import { setLocale } from '../public/i18n.js';
import { newAction, openDocument } from '../public/studio-model.js';

const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url), 'utf8'));
const delay = { runner: 'sys:delay' };
const plan = (steps, variables = []) => ({ title: '测试动作', steps, variables });
const build = (step, variables, context) => compileProposal(plan([step], variables), catalog, context);
const textVar = { name: '结果', type: 'Text' };

test('语言切换只翻译风险提示和校验错误，保留中文类型、标识和原始文案', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    '文本': 'Text', '标题不能为空。': 'Enter a title.', '运行时可能读取或改写剪贴板。': 'Clipboard warning',
  }));
  t.after(() => setLocale('zh-CN'));
  const proposal = { title: '文本', variables: [{ name: '文本', type: '文本' }], steps: [
    { runner: 'sys:getselectedtext', outputs: { output: '文本' } },
    { runner: 'sys:notify', inputs: { msg: '文本' } },
  ] };
  const before = compileProposal(proposal, catalog);
  await setLocale('en');
  const after = compileProposal(proposal, catalog);
  assert.deepEqual(after, { ...before, warnings: ['Clipboard warning'] });
  assert.throws(() => compileProposal({ ...proposal, title: '' }, catalog), /Enter a title/);
});

test('编译成设计器可打开的 v2 数据，复用已存在的变量并保留输入原文', () => {
  const raw = plan([
    { runner: 'sys:getselectedtext', outputs: { output: '选文' } },
    { runner: 'sys:if', note: '忽略空文本', inputs: { condition: '$=!string.IsNullOrEmpty({选文})' },
      ifSteps: [
        { runner: 'sys:assign', inputs: { input: '$={选文}.Trim()' }, outputs: { output: '结果' } },
        { runner: 'sys:writeclipboard', inputs: { input: { var: '结果' } } },
      ], elseSteps: [{ runner: 'sys:notify', inputs: { msg: '  请先选择  ' } }] },
  ], [{ ...textVar, description: '清理后的文本', defaultValue: '' }]);
  const context = { variables: [{ name: '选文', type: '文本' }] };
  const before = JSON.stringify([raw, context]);
  const result = compileProposal(raw, catalog, context);
  assert.deepEqual(result.variables, [{ key: '结果', type: 0, desc: '清理后的文本', defaultValue: '' }]);
  assert.equal(result.steps[1].note, '忽略空文本');
  assert.equal(result.steps[1].ifSteps[0].outputParams.output, '结果');
  assert.deepEqual(result.steps[1].ifSteps[1].inputParams.input, { varKey: '结果' });
  assert.equal(result.steps[1].elseSteps[0].inputParams.msg.value, '  请先选择  ');
  assert.ok(result.warnings.some((s) => s.includes('剪贴板')));
  assert.equal(JSON.stringify([raw, context]), before);
  assert.deepEqual(result, compileProposal(raw, catalog, context));
  const action = newAction();
  action.operationPayload.variables.push({ key: '选文', type: 0 }, ...result.variables);
  action.operationPayload.steps.push(...result.steps);
  const doc = openDocument(JSON.stringify(action), { type: 1 }, catalog);
  assert.equal(doc.model().scopes[0].steps[1].branches.length, 2);
});

test('类型接受数字、英文、中文，参数按目录还原大小写，表达式只检查带前缀的值', () => {
  const vars = [textVar, { name: '次数', type: '整数' }, { name: '允许', type: 2 }];
  const { steps, variables } = compileProposal(plan([
    { runner: 'sys:delay', inputs: { delayms: { var: '次数' } } },
    { runner: 'sys:notify', inputs: { type: 'info', msg: '$$文件 {结果}' } },
    { runner: 'sys:simpleIf', inputs: { condition: { var: '允许' } },
      ifSteps: [{ runner: 'sys:notify', inputs: { msg: '{普通文本}' } }] },
  ], vars), catalog);
  assert.deepEqual(variables.map((v) => v.type), [0, 12, 2]);
  assert.deepEqual(steps[0].inputParams.delayMs, { varKey: '次数' });
  assert.equal(steps[1].inputParams.type.value, 'Info');
  assert.equal(steps[2].elseSteps, undefined);
  assert.equal(build(delay).steps[0].inputParams.delayMs.value, '100');
});

test('拒绝目录外模块、展示别名、虚构输入输出名和多余的属性', () => {
  for (const runner of ['if', 'if-only', 'loop', 'sys:no-such-runner', 'constructor']) {
    assert.throws(() => build({ runner }), /未知模块/);
  }
  assert.throws(() => build({ ...delay, inputs: { seconds: '5' } }), /seconds/);
  assert.throws(() => build({ ...delay, inputs: { delayMs: '5', delayms: '6' } }), /重复/);
  assert.throws(() => build({ ...delay, outputs: { output: '结果' } }, [textVar]), /参数/);
  assert.throws(() => build({ ...delay, inputParams: {} }), /字段/);
  assert.throws(() => build({ ...delay, inputs: { delayMs: 2 } }), /字符串/);
  assert.throws(() => build({ ...delay, inputs: { delayMs: 'abc' } }), /整数/);
  assert.throws(() => build({ runner: 'sys:notify', inputs: { type: 'x' } }), /选项/);
});

test('拒绝危险键、非法变量名、重名和不存在的类型', () => {
  for (const name of ['constructor', 'prototype', '__proto__', '2X', 'a b', '{值}']) {
    assert.throws(() => build(delay, [{ name, type: 0 }]), /变量名/);
  }
  for (const key of ['__proto__', 'prototype', 'constructor']) {
    assert.throws(() => build({ ...delay, inputs: { [key]: '123' } }), /非法/);
  }
  assert.throws(() => build({ ...delay, inputs: Object.create({ delayMs: '100' }) }), /普通对象/);
  assert.throws(() => build(delay, [textVar, textVar]), /重名/);
  assert.throws(() => build(delay, [{ name: 'test', type: 0 }], { variables: [{ name: 'Test', type: 0 }] }), /重名/);
  assert.throws(() => build(delay, [{ name: '变量', type: 'NotReal' }]), /类型/);
});

test('递归检查变量绑定、插值、默认值与类型冲突', () => {
  const assign = (input) => ({ runner: 'sys:assign', inputs: { input } });
  for (const input of [{ var: '缺失' }, '$={缺失}.Trim()', '$$值\n{缺失}']) {
    assert.throws(() => build({ runner: 'sys:group', ifSteps: [assign(input)] }), /未声明/);
  }
  assert.throws(() => build(assign({ var: '结果', value: 'x' }), [textVar]), /字段/);
  assert.throws(() => build(assign('$=')), /表达式/);
  assert.throws(() => build(delay, [{ ...textVar, defaultValue: '$={缺失}' }]), /未声明/);
  assert.throws(() => build({ ...assign('x'), outputs: { output: '缺失' } }), /未声明/);
  assert.throws(() => build({ ...delay, inputs: { delayMs: { var: '结果' } } }, [textVar]), /类型不匹配/);
  assert.throws(() => build({ runner: 'sys:getselectedtext', outputs: { isSuccess: '结果' } }, [textVar]), /类型不匹配/);
});

test('校验分支和必填项，同时允许只填写已选模式的参数', () => {
  assert.throws(() => build({ ...delay, ifSteps: [] }), /分支/);
  assert.throws(() => build({ runner: 'sys:repeat', elseSteps: [] }), /分支/);
  assert.throws(() => build({ runner: 'sys:if', inputs: { condition: ' ' } }), /condition/);
  assert.throws(() => build({ runner: 'sys:simpleif' }), /condition/);
  assert.throws(() => build({ runner: 'sys:assign' }), /input/);
  assert.throws(() => build({ runner: 'sys:openurl', inputs: { browser: 'custom', url: 'https://example.org' } }), /exePath/);
  const copy = build({ runner: 'sys:writeclipboard', inputs: { text: '消息' } });
  assert.equal(copy.steps[0].inputParams.type.value, 'text');
  assert.doesNotThrow(() => build({ runner: 'sys:writeclipboard', inputs: { type: 'clear' } }));
  assert.doesNotThrow(() => build({ runner: 'sys:strreplace', inputs: { input: 'abc', old: 'b', new: '' } }));
});

test('只生成用户给出的脚本，不加入其他模式示例，标记脚本、网络、文件和命令副作用', () => {
  const script = 'return "hello";';
  const result = compileProposal(plan([
    { runner: 'sys:csscript', inputs: { script } },
    { runner: 'sys:http', inputs: { url: 'https://example.org' } },
    { runner: 'sys:readfile', inputs: { path: '示例.txt' } },
    { runner: 'sys:run', inputs: { path: 'notepad.exe' } },
  ]), catalog);
  assert.equal(result.steps[0].inputParams.script.value, script);
  assert.equal(result.steps[0].inputParams.scriptForLp, undefined);
  assert.equal(result.steps[0].inputParams.scriptForAssembly, undefined);
  for (const label of ['脚本', '网络', '文件', '命令']) assert.ok(result.warnings.some((s) => s.includes(label)));
  assert.throws(() => build({ runner: 'sys:csscript' }), /script/);
  assert.throws(() => build({ runner: 'sys:csscript', inputs: { script, scriptForLp: script } }), /当前模式/);
});

test('总量限制覆盖共享分支、 UTF-8 字节数和极端嵌套', () => {
  const nest = (n) => n === 1 ? delay : { runner: 'sys:group', ifSteps: [nest(n - 1)] };
  assert.doesNotThrow(() => build(nest(8)));
  assert.throws(() => build(nest(9)), /8 层/);
  assert.doesNotThrow(() => compileProposal(plan(Array(80).fill(delay)), catalog));
  assert.throws(() => build({ runner: 'sys:group', ifSteps: Array(80).fill(delay) }), /80/);
  assert.throws(() => build(delay, Array(41).fill(textVar)), /40/);
  assert.throws(() => build({ runner: 'sys:notify', inputs: { msg: '字'.repeat(45000) } }), /128 KiB/);
  assert.throws(() => compileProposal(plan([]), catalog), /至少/);
  assert.throws(() => compileProposal({ ...plan([delay]), title: '  ' }, catalog), /标题/);
});
