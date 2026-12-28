import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { flowContent, programId, pageId, actionId, actionContent } from '../fixtures/quicker.mjs';
import { icon, iconChoices, imageSrc, loadIconAssets } from '../public/icons.js';
import { field, flattenSteps, makeViewer, resolveStepTarget, subprogramSignature } from '../public/model.js';
import { callPresentation, previewTree, searchPreview } from '../public/flow-preview.js';
import { createSubprogramLoader } from '../public/subprogram-target.js';
import { parameterFields } from '../public/parameter-fields.js';

const catalog = JSON.parse(readFileSync(new URL('../public/assets/step-catalog.json', import.meta.url), 'utf8'));

const sub = { type: 2, id: programId, key: '2:' + programId, title: '文本助手' };
const call = (value, extra = {}) => ({ StepRunnerKey: 'sys:subprogram', InputParams: { SubProgram: { Value: value } }, ...extra });
const preview = (model, options) => previewTree({
  model, scope: model.scopes[0], items: [sub], expanded: new Map(), ...options,
});

test('备注不遮盖表达式摘要，截断预览仍能搜索完整参数并保留输出', () => {
  const text = '$=var a = 0;\r\n' + '  a += 1;\r\n'.repeat(50) + 'return a > 17;';
  const model = makeViewer({ type: 1 }, { operationPayload: { steps: [
    { stepRunnerKey: 'sys:assign', note: '示例', inputParams: { input: { value: text } }, outputParams: { output: '结果' } },
    { stepRunnerKey: 'sys:assign', inputParams: { input: { varKey: '原文' } } },
  ] } }, catalog);
  const { rows, all } = preview(model);
  assert.equal(rows[0].expression, text.slice(0, 350) + '…');
  assert.match(rows[0].hint, /示例/);
  assert.equal(rows[0].output, '{结果}');
  assert.equal(rows[1].expression, undefined);
  assert.ok(searchPreview(all, 'return a > 17').hits.has(rows[0]));
});

test('单步公共调用只显示名称和传参，已有签名可补全别名和选项，展开和搜索都不进入正文', () => {
  const raw = { operationPayload: { steps: [{
    StepRunnerKey: 'SYS:SubProgram', Note: '按所选格式保存',
    InputParams: { subProgram: { value: '  %%' + programId.toUpperCase() + '  ' }, 'var:mode': { Value: 'file' },
      'var:txt': { VarKey: '原文' }, stopIfFail: { Value: 'true' }, summary: { Value: '内部摘要' } },
    OutputParams: { 'var:out': '结果' },
  }] } };
  const before = structuredClone(raw);
  const model = makeViewer({ type: 1 }, raw, catalog);
  const first = preview(model).rows[0];
  assert.equal(first.call.request, undefined);
  assert.equal(first.call.open, undefined);
  assert.equal(first.title, '文本助手');
  assert.equal(first.link.key, sub.key);
  assert.doesNotMatch(first.hint, /%%|stopIfFail|内部摘要/);
  const signature = subprogramSignature(sub, { Name: '文本助手', Description: '写入文本', Variables: [
    { Key: 'mode', IsInput: true, ParamName: '保存方式', InputParamInfo: { SelectionItems: '文件|file\n剪贴板|clip' } },
    { Key: 'txt', IsInput: true, ParamName: '内容' }, { Key: 'out', IsOutput: true, ParamName: '文件路径' },
    { Key: '内部变量' },
  ], get Steps() { assert.fail('不应访问公共子程序内部步骤'); },
  get SubPrograms() { assert.fail('不应遍历公共子程序引用'); } });
  assert.equal(signature.variables.length, 3);
  const { rows, all } = preview(model, { cachedSignature: () => signature, expanded: new Map([['1', true]]) });
  const row = rows[0];
  assert.deepEqual(row.call.params, [{ name: '保存方式', value: '文件' }, { name: '内容', value: '{原文}' }]);
  assert.equal(row.call.result, '{结果}');
  assert.equal(row.call.note, '按所选格式保存');
  assert.equal(row.call.count, undefined);
  assert.equal(row.call.rows, undefined);
  assert.deepEqual(all.map((e) => e.id), ['1']);
  assert.equal(parameterFields(row.step, 'output', row.signature)[0].name, '文件路径');
  assert.equal(searchPreview(all, '内部变量').visible.size, 0);
  assert.equal(searchPreview(all, '保存方式 原文').hits.size, 1);
  assert.equal(searchPreview(all, '文本助手').hits.size, 1);
  assert.equal(searchPreview(all, '文本助手').visible.size, 1);
  assert.deepEqual(raw, before);
});

test('公共子程序直接自调用或相互调用时始终只有一条引用，不加载下一级', () => {
  const other = { type: 2, id: 'other', key: '2:other', title: '另一程序' };
  for (const [source, target] of [[sub, sub], [sub, other], [other, sub]]) {
    const model = makeViewer(source, { Steps: [call('%%' + target.id)] }, catalog);
    const state = { items: [sub, other], cache: new Map(), documents: new Map(), user: {} };
    const loader = createSubprogramLoader(state, assert.fail);
    const { all } = preview(model, { items: state.items, cachedSignature: loader.cachedSignature,
      expanded: new Map([['1', true], ['1/1', true]]) });
    assert.equal(all.length, 1);
    assert.equal(all[0].link.key, target.key);
    assert.equal(all[0].call.rows, undefined);
    assert.equal(all[0].call.request, undefined);
  }
});

test('内嵌子程序默认收起，手动展开按调用路径隔离，阻断内嵌递归且不展开内部公共调用', () => {
  const model = makeViewer({ type: 1 }, { Steps: [call('local'), call('local')],
    SubPrograms: [{ Id: 'local', Name: '转换', Steps: [call('local'), call('%%' + programId)] }] }, catalog);
  assert.equal(preview(model).all.length, 2);
  assert.equal(preview(makeViewer(sub, { Steps: [call('one')], SubPrograms: [{ Id: 'one', Steps: [call('one')] }] })).all.length, 1);
  const expanded = new Map([['1', true], ['1/2', true], ['2', true]]);
  const { all } = preview(model, { expanded });
  assert.deepEqual(all.map((row) => row.id), ['1', '1/1', '1/2', '2', '2/1', '2/2']);
  assert.match(all[1].call.message, /递归/);
  assert.equal(all[2].call.rows, undefined);
  assert.equal(all[2].call.open, undefined);
  assert.match(all[4].call.message, /递归/);
  assert.equal(searchPreview(all, '转换').hits.size, 4);
});

test('动态目标、未同步引用与保护状态各有提示，不把标识符当作名称', () => {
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
  const hidden = makeViewer(sub, { Steps: [call('inner')], SubPrograms: [{ Id: 'inner', IsProtected: true, Steps: [] }] });
  assert.match(preview(hidden).rows[0].call.message, /受保护/);
  const step = makeViewer({ type: 2 }, { Steps: [call('%%' + programId)] }).scopes[0].steps[0];
  assert.equal(callPresentation(step, { title: programId }, { name: '真实名称' }).title, '真实名称');
});

test('预览只复用已缓存的参数签名，编辑器加载多个签名不挤掉主文档', async () => {
  const selected = { key: '1:' + actionId };
  const items = Array.from({ length: 7 }, (_, i) => ({ ...sub, key: '2:' + i, id: String(i) }));
  const cache = new Map([[selected.key, { content: flowContent }]]);
  const state = { items, selected, cache, documents: new Map(), moduleCatalog: catalog, user: {}, session: 'first' };
  let requests = 0;
  const loader = createSubprogramLoader(state, async () => {
    requests++;
    return { content: JSON.stringify({ Name: '文本助手', Steps: [{ StepRunnerKey: 'sys:assign' }] }) };
  });
  for (const item of items) {
    assert.equal(loader.cachedSignature(item), null);
    const result = await loader(item.key, false);
    assert.deepEqual(result, { name: '文本助手', variables: [] });
    assert.equal(loader.cachedSignature(item), result);
    assert.equal(loader(item.key, false), result);
  }
  assert.equal(requests, items.length);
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

test('图标检索识别中文别名和英文旧名，始终返回原有的去重规格', async (t) => {
  const glyphs = readFileSync(new URL('../public/assets/fa-glyphs.json', import.meta.url));
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(glyphs));
  await loadIconAssets();
  const all = iconChoices();
  assert.deepEqual(iconChoices('  '), all);
  assert.deepEqual(iconChoices('试管').slice(0, 2), ['fa:solid_vial', 'fa:solid_vials']);
  assert.ok(iconChoices('试管').includes('fa:solid_flaskvial'));
  assert.equal(iconChoices('太极')[0], 'fa:solid_yinyang');
  assert.equal(iconChoices('翻译')[0], 'fa:solid_language');
  assert.deepEqual(iconChoices('解释  LANGuage'), ['fa:solid_language']);
  assert.deepEqual(iconChoices('yin-yang'), ['fa:solid_yinyang']);
  assert.equal(iconChoices('folder OPEN')[0], 'fa:regular_folderopen');
  assert.equal(iconChoices('文件夹 打开')[0], 'fa:regular_folderopen');
  assert.ok(iconChoices('SEARCH').includes('fa:solid_magnifyingglass'));
  assert.equal(iconChoices('fa:regular_save')[0], 'fa:regular_floppydisk');
  assert.equal(iconChoices('保存')[0], 'fa:regular_floppydisk');
  assert.deepEqual(iconChoices('qk:var.text'), ['qk:Var.Text']);
  assert.deepEqual(iconChoices('试管 不存在'), []);
  for (const query of ['star', 'fa:', '复制', '试管', 'res:Steps/']) {
    const matches = iconChoices(query);
    assert.ok(matches.length && matches.every((spec) => all.includes(spec)));
    assert.equal(new Set(matches).size, matches.length);
  }
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.mockImplementation(async () => new Response('', { status: 503 }));
  await loadIconAssets();
  assert.deepEqual(iconChoices('试管'), []);
  assert.deepEqual(iconChoices('qk:Var.Text'), ['qk:Var.Text']);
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
