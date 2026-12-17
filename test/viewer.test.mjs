import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { flowContent, programId, pageId, actionId, actionContent } from '../fixtures/quicker.mjs';
import { icon, iconChoices, imageSrc, loadIconAssets } from '../public/icons.js';
import { field, flattenSteps, makeViewer, resolveStepTarget } from '../public/model.js';

const catalog = JSON.parse(readFileSync(new URL('../public/assets/step-catalog.json', import.meta.url), 'utf8'));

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
