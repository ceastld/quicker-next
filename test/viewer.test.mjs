import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { flowContent, programId, pageId, actionId, actionContent } from '../fixtures/quicker.mjs';
import { icon, iconChoices, imageSrc, loadIconAssets } from '../public/icons.js';
import { field, flattenSteps, makeViewer, resolveStepTarget } from '../public/model.js';
import { callPresentation, previewTree, searchPreview } from '../public/flow-preview.js';
import { createSubprogramLoader } from '../public/subprogram-target.js';
import { parameterFields } from '../public/parameter-fields.js';

const catalog = JSON.parse(readFileSync(new URL('../public/assets/step-catalog.json', import.meta.url), 'utf8'));

const sub = { type: 2, id: programId, key: '2:' + programId, title: '文本助手' };
const call = (value, extra = {}) => ({ StepRunnerKey: 'sys:subprogram', InputParams: { SubProgram: { Value: value } }, ...extra });
const preview = (model, options) => previewTree({
  model, scope: model.scopes[0], owner: '1:' + actionId, items: [sub], loaded: new Map(), expanded: new Map(), ...options,
});

test('单步公共调用先用目录名称，读取正文后原位展开，传参别名、选项、变量和备注可同时查看', () => {
  const raw = { operationPayload: { steps: [{
    StepRunnerKey: 'SYS:SubProgram', Note: '按所选格式保存',
    InputParams: { subProgram: { value: '  %%' + programId.toUpperCase() + '  ' }, 'var:mode': { Value: 'file' },
      'var:txt': { VarKey: '原文' }, stopIfFail: { Value: 'true' }, summary: { Value: '内部摘要' } },
    OutputParams: { 'var:out': '结果' },
  }] } };
  const before = structuredClone(raw);
  const model = makeViewer({ type: 1 }, raw, catalog);
  const pending = preview(model).rows[0];
  assert.equal(pending.call.request, sub.key);
  assert.ok(pending.call.open);
  assert.equal(pending.title, '文本助手');
  assert.doesNotMatch(pending.hint, /%%|stopIfFail|内部摘要/);
  const child = makeViewer(sub, { Name: '文本助手', Description: '写入文本', Variables: [
    { Key: 'mode', IsInput: true, ParamName: '保存方式', InputParamInfo: { SelectionItems: '文件|file\n剪贴板|clip' } },
    { Key: 'txt', IsInput: true, ParamName: '内容' }, { Key: 'out', IsOutput: true, ParamName: '文件路径' },
  ], Steps: [{ StepRunnerKey: 'sys:if', IfSteps: [call('inner')] }],
  SubPrograms: [{ Id: 'inner', Name: '写文件', Steps: [{ StepRunnerKey: 'sys:assign' }] }] }, catalog);
  const loaded = new Map([[sub.key, { model: child }]]);
  const { rows, all } = preview(model, { loaded });
  const row = rows[0];
  assert.deepEqual(row.call.params, [{ name: '保存方式', value: '文件' }, { name: '内容', value: '{原文}' }]);
  assert.equal(row.call.result, '{结果}');
  assert.equal(row.call.note, '按所选格式保存');
  assert.equal(row.call.count, 2);
  assert.equal(row.call.rows[0].title, catalog['sys:if'].name);
  assert.deepEqual(all.map((e) => e.id), ['1', '1/1', '1/1.1']);
  assert.deepEqual(all[2].link, { scope: 'main/0', key: sub.key, title: '写文件' });
  assert.equal(parameterFields(row.step, 'output', row.signature)[0].name, '文件路径');
  assert.equal(searchPreview(all, '写文件').visible.size, 3);
  assert.equal(searchPreview(all, '保存方式 原文').hits.size, 1);
  assert.equal(searchPreview(all, '文本助手').hits.size, 1);
  assert.equal(searchPreview(all, '文本助手').visible.size, 3);
  assert.equal(preview(model, { loaded, expanded: new Map([['1', false]]) }).all.length, 1);
  assert.deepEqual(raw, before);
});

test('调用路径区分同一子程序的多处引用，阻断内嵌递归和跨文档回环', () => {
  const model = makeViewer({ type: 1 }, { Steps: [call('local'), call('local')],
    SubPrograms: [{ Id: 'local', Name: '转换', Steps: [call('local'), call('%%' + programId)] }] }, catalog);
  const child = makeViewer(sub, { Steps: [call('%%' + programId)] }, catalog);
  const loaded = new Map([[sub.key, { model: child }]]);
  const expanded = new Map([['1', true], ['1/2', true], ['2', true]]);
  const { all } = preview(model, { loaded, expanded });
  assert.deepEqual(all.map((row) => row.id), ['1', '1/1', '1/2', '1/2/1', '2', '2/1', '2/2']);
  assert.match(all[1].call.message, /递归/);
  assert.match(all[3].call.message, /递归/);
  assert.equal(all[3].call.request, undefined);
  assert.equal(all.at(-1).call.open, false);
  assert.equal(searchPreview(all, '转换').hits.size, 4);
});

test('动态目标、未同步引用、读取失败与保护状态各有提示，不把标识符当作名称', () => {
  const model = makeViewer({ type: 1 }, { Steps: [call('%%' + programId), call('missing'),
    { Key: 'sys:subprogram', Inputs: { 'subProgram.var': '选中的工具' }, SubProgram: '%%' + programId },
    call('$={工具名}')] }, catalog);
  const { rows } = preview(model, { items: [] });
  assert.equal(rows[0].title, '未找到子程序');
  assert.match(rows[0].call.message, /公共/);
  assert.match(rows[1].call.message, /内嵌/);
  assert.equal(rows[2].call.title, '{选中的工具}');
  assert.equal(rows[2].link, null);
  assert.equal(rows[3].call.kind, '动态调用');
  assert.ok(rows.every(({ call }) => !call.request));
  assert.equal(preview(model, { loaded: new Map([[sub.key, null]]) }).rows[0].call.retry, sub.key);
  const hidden = makeViewer(sub, { IsProtected: true, Steps: [] });
  assert.match(preview(model, { loaded: new Map([[sub.key, { model: hidden }]]) }).rows[0].call.message, /受保护/);
  const step = makeViewer({ type: 2 }, { Steps: [call('%%' + programId)] }).scopes[0].steps[0];
  assert.equal(callPresentation(step, { title: programId }, { name: '真实名称' }).title, '真实名称');
});

test('公共子程序预览复用模块目录和同版正文，展开多个引用不挤掉主文档缓存', async () => {
  const selected = { key: '1:' + actionId };
  const items = Array.from({ length: 7 }, (_, i) => ({ ...sub, key: '2:' + i, id: String(i) }));
  const cache = new Map([[selected.key, { content: flowContent }]]);
  const state = { items, selected, cache, documents: new Map(), moduleCatalog: catalog, user: {}, session: 'first' };
  const loader = createSubprogramLoader(state, async () => ({ content: JSON.stringify({ Steps: [{ StepRunnerKey: 'sys:assign' }] }) }));
  for (const item of items) {
    const result = await loader(item.key, false);
    assert.equal(result.model.scopes[0].steps[0].name, catalog['sys:assign'].name);
    assert.equal(loader(item.key, false), result);
  }
  assert.equal(cache.size, 5);
  assert.equal(cache.get(selected.key).content, flowContent);
});

test('组合动作保留模块名称、分支、变量以及内嵌和公共子程序引用', () => {
  const model = makeViewer({ type: 1, title: '整理选中文本' }, flowContent, catalog);
  const root = model.scopes[0];
  const [condition, call, disabled, globalCall] = flattenSteps(root.steps);
  assert.equal(condition.name, catalog['sys:if'].name);
  assert.deepEqual(condition.branches.map((branch) => branch.name), ['条件成立', '否则']);
  assert.equal(disabled.disabled, true);
  assert.equal(call.inputs[1].variable, 'seed');
  assert.deepEqual(call.outputs.map((param) => param.variable), ['seed']);
  assert.deepEqual(root.variables[0].flags, ['输入']);
  assert.equal(model.scopes[1].variables[1].name, 'cleaned');
  const items = [{ type: 2, id: programId, title: '示例子程序', key: '2:' + programId }];
  assert.deepEqual(resolveStepTarget(call, root, model, items), { scope: 'main/0', title: '清理文本' });
  assert.deepEqual(resolveStepTarget(globalCall, root, model, items), { key: '2:' + programId, title: '示例子程序' });
});

test('查看 PascalCase 多步输入和脚本，保留大整数文本', () => {
  const simple = makeViewer({ type: 1, title: '示例动作' }, actionContent);
  assert.equal(simple.scopes[0].steps[0].inputs.find((item) => item.key === 'number').value, '9007199254740993');
  const model = makeViewer({ type: 1, title: '多步操作' }, JSON.stringify({
    OperationType: 'Input.MultiStep',
    OperationPayload: { Steps: [{ OperationType: 'Input.SendText', Enabled: false,
      OperationPayload: { Text: '<script>bad</script>' } }] },
  }));
  assert.equal(model.scopes[0].steps[0].name, '发送文本');
  assert.equal(model.scopes[0].steps[0].disabled, true);
  assert.equal(model.scopes[0].steps[0].inputs[0].value, '<script>bad</script>');
  const script = makeViewer({ type: 1, title: '脚本' }, '{"operationType":"Script.CSharp","operationPayload":{"entrySource":"void Main() {}"}}');
  assert.equal(script.source, 'void Main() {}');
  assert.equal(script.scopes[0].steps.length, 0);
});

test('固定位置保留空位，跟随位置跳过空位，文本指令显示底层操作', () => {
  const page = { type: 11, id: pageId };
  const record = [null, actionId, null];
  assert.deepEqual(makeViewer(page, { ActionRecords: record }).slots, record);
  assert.deepEqual(makeViewer(page, { ActionArrangeType: 1, ActionRecords: record }).slots, [actionId]);
  const command = makeViewer({ type: 3, title: 'qk-test' }, {
    CmdText: 'qk-test', Operation: { OperationType: 'Input.SendText', OperationPayload: { Text: '你好' } },
  });
  assert.equal(field(command.root, 'cmdText'), 'qk-test');
  assert.equal(command.scopes[0].steps[0].inputs[0].value, '你好');
});

test('桌面资源和矢量标识均能映射到本地字体，颜色得以保留', async (t) => {
  const glyphs = readFileSync(new URL('../public/assets/fa-glyphs.json', import.meta.url));
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, '/assets/fa-glyphs.json');
    return new Response(glyphs);
  });
  await loadIconAssets();
  const previous = globalThis.document;
  t.after(() => {
    if (previous) globalThis.document = previous;
    else delete globalThis.document;
  });
  globalThis.document = {
    createElement: () => ({ style: {}, setAttribute() {}, append(value) { this.child = value; } }),
  };
  const choices = iconChoices().filter((id) => /^(res|qk):/.test(id));
  assert.ok(choices.includes('qk:Var.Text') && choices.includes('res:Steps/common_step.png'));
  for (const id of choices) assert.match(icon(id).child.className, /icon-glyph/, id);
  assert.equal(icon('qk:Var.Text:#abcdef').child.style.color, '#abcdef');
});

test('外部图标仅允许图标服务和位图 Data URL', () => {
  assert.equal(imageSrc('url:http://files.getquicker.net/_icons/test.png'), 'https://files.getquicker.net/_icons/test.png');
  assert.equal(imageSrc('iconify:mdi:account'), 'https://api.iconify.design/mdi/account.svg');
  assert.equal(imageSrc('data:image/png;base64,QQ=='), 'data:image/png;base64,QQ==');
  assert.equal(imageSrc('https://files.getquicker.net@bad.invalid/'), '');
  assert.equal(imageSrc('https://example.invalid/test.png'), '');
  assert.equal(imageSrc('data:image/svg+xml;base64,QQ=='), '');
  assert.equal(imageSrc('javascript:alert(1)'), '');
});
