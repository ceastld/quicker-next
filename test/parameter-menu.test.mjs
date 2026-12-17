import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindingEditor, inputMode, matchParameters, parameterChoices } from '../public/parameter-menu.js';
import { setParam } from '../public/studio-model.js';

test('枚举与子程序候选保留原值和公共子程序前缀，布尔自定义选项优先', () => {
  const context = { step: { key: 'sys:subprogram' }, model: { scopes: [{}, { name: '清理', id: 'local' }] },
    items: [{ type: 1, title: '贴图', id: 'action' }, { type: 2, title: '公共工具', id: 'external' }] };
  assert.deepEqual(parameterChoices({ key: 'subProgram' }, context).map(([key]) => key), ['local', '%%external']);
  const bool = { key: 'var:enabled', type: 'Boolean' };
  assert.deepEqual(parameterChoices(bool, context), [['true', '是'], ['false', '否']]);
  const choices = [['false', '停用'], ['true', '启用']];
  assert.deepEqual(parameterChoices({ ...bool, choices }, context), choices);
  context.step = { key: 'sys:RunAction' };
  assert.deepEqual(parameterChoices({ key: 'actionId' }, context), [['action', '贴图']]);
});

test('统一搜索同时匹配选项原值、别名、变量名、分组、类型和说明', () => {
  const choices = [['rust', '本机'], ['remote', '远程']];
  const variables = [{ name: 'host', group: '后端', type: '文本', description: 'Rust 服务' }];
  assert.deepEqual(matchParameters(choices, variables, 'Rust'), { choices: [choices[0]], variables });
  assert.deepEqual(matchParameters(choices, variables, ' 本机 '), { choices: [choices[0]], variables: [] });
  assert.deepEqual(matchParameters(choices, variables, 'HOST 文本 后端 服务'), { choices: [], variables });
  assert.equal(inputMode('host', '$=true'), 'variable');
  assert.equal(inputMode('', '$$text'), 'value');
  assert.equal(inputMode('', '$=1+1'), 'expression');
});

// 用轻量节点模拟弹层的事件，不读取真实文档或用户变量。
class Element {
  children = [];
  dataset = {};
  style = {};
  isConnected = true;
  value = '';
  offsetHeight = 180;
  classes = new Set();
  classList = { add: (key) => this.classes.add(key), remove: (key) => this.classes.delete(key),
    contains: (key) => this.classes.has(key) };
  constructor(tag) { this.tag = tag; }
  get firstChild() { return this.children[0]; }
  get childElementCount() { return this.children.length; }
  setAttribute(key, value) { this[key] = value; }
  getAttribute(key) { return this[key]; }
  removeAttribute(key) { delete this[key]; }
  append(...nodes) { this.children = [...this.children.filter((node) => !nodes.includes(node)), ...nodes]; }
  replaceChildren(...nodes) { this.children = nodes; }
  addEventListener(name, fn) { this['on' + name] = fn; }
  closest() { return null; }
  focus() {}
  scrollIntoView() {}
  querySelector() { return null; }
  getBoundingClientRect() { return { top: 200, bottom: 236, left: 160, width: 330 }; }
  showModal() { this.open = true; }
  close() { this.open = false; this.onclose(); }
  remove() { document.body.replaceChildren(); }
  click() { this.onclick({}); }
  nodes() { return [this, ...this.children.flatMap((child) => child.nodes())]; }
}

const event = (key, target) => ({ key, target, preventDefault() {}, stopPropagation() {} });
function fixture(ctx, definition = {}, direction = 'input') {
  const body = new Element('body');
  globalThis.document = { body, createElement: (tag) => new Element(tag), getElementById: () => null };
  globalThis.window = { innerWidth: 750, innerHeight: 600, addEventListener() {} };
  ctx.after(() => { delete globalThis.document; delete globalThis.window; });
  const changes = [];
  const key = 'var:cmd';
  const data = { InputParams: { [key]: { Value: 'abc', meta: 1 } } };
  let value = definition.param?.value ?? '';
  const node = bindingEditor({
    definition: { key, name: '命令', ...definition }, direction,
    scope: { variables: [{ name: '目标', description: 'test', type: '文本' }] },
    choices: definition.choices, read: () => value,
    write(mode, next) {
      changes.push([mode, next]);
      setParam(data, direction, key, mode, next);
    },
    create: (suggestion) => changes.push(['create', suggestion]),
    makeEditor: (manual) => !definition.choices || manual ? new Element('input') : null,
  });
  const trigger = () => node.nodes().find((n) => n['aria-haspopup'] === 'dialog');
  const named = (label) => body.nodes().find((n) => n['aria-label'] === label);
  const rows = () => body.nodes().filter((n) => n.role === 'option');
  const search = () => body.nodes().find((n) => n.role === 'combobox');
  const open = () => trigger().click();
  return { node, data, changes, open, trigger, named, rows, search, body, type: (text) => { value = text; } };
}

test('下拉选择之前不提交，Esc 保留文本，表达式使用最近一次输入', (ctx) => {
  const f = fixture(ctx);
  assert.equal(f.node.nodes().filter((node) => node.tag === 'input').length, 1);
  assert.equal(f.node.nodes().filter((node) => node.tag === 'select').length, 0);
  f.type('3+4');
  f.open();
  f.search().value = '目标';
  f.search().oninput();
  f.body.firstChild.onkeydown(event('Escape', f.search()));
  assert.deepEqual(f.changes, []);
  f.open();
  f.named('表达式').click();
  assert.deepEqual(f.changes, [['expression', '$=3+4']]);
  assert.equal(f.data.InputParams['var:cmd'].Value, '$=3+4');
});

test('同一菜单选择固定选项和变量，输入法组合期间 Enter 不提交', (ctx) => {
  const f = fixture(ctx, { choices: [['true', '是'], ['false', '否']] });
  f.open();
  assert.equal(f.rows().length, 3);
  const search = f.search();
  search.value = '目标';
  search.oninput();
  assert.equal(f.rows().length, 1);
  f.body.firstChild.onkeydown({ ...event('Enter', search), isComposing: true });
  assert.deepEqual(f.changes, []);
  f.body.firstChild.onkeydown(event('Enter', search));
  assert.deepEqual(f.data.InputParams['var:cmd'], { varKey: '目标', meta: 1 });
});

test('仅限选项不暴露变量和表达式，显式空值和恢复默认分别写入和移除', (ctx) => {
  const f = fixture(ctx, { onlyUseSelect: true, choices: [['', '空'], ['x', '其他']] });
  f.open();
  assert.equal(f.rows().length, 2);
  assert.equal(f.named('表达式'), undefined);
  assert.equal(f.named('新建并绑定变量'), undefined);
  assert.equal(f.named('手动填写'), undefined);
  f.rows()[0].click();
  assert.deepEqual(f.data.InputParams['var:cmd'], { Value: '', meta: 1 });
  f.open();
  f.named('恢复默认').click();
  assert.deepEqual(f.data.InputParams, {});
});

test('绑定转表达式保留引用，直接键入可搜索，输出只有变量和不保存', (ctx) => {
  const f = fixture(ctx, { param: { variable: '目标' } });
  f.node.onkeydown(event('t', f.trigger()));
  assert.equal(f.search().value, 't');
  f.named('表达式').click();
  assert.deepEqual(f.changes, [['expression', '$={目标}']]);
  const output = fixture(ctx, { param: { variable: '目标' } }, 'output');
  output.open();
  assert.equal(output.rows().length, 2);
  assert.equal(output.named('固定值'), undefined);
  assert.equal(output.named('表达式'), undefined);
  output.rows()[0].click();
  assert.deepEqual(output.changes, [['unset', '']]);
});

test('手填自定义选项与新建变量均独立于原值提交', (ctx) => {
  const f = fixture(ctx, { choices: [['x', '本机']], param: { value: 'x' } });
  f.open();
  f.named('手动填写').click();
  assert.equal(f.node.nodes().filter((n) => n.tag === 'input').length, 1);
  assert.deepEqual(f.changes, []);
  f.open();
  f.search().value = '自定义名称';
  f.named('新建并绑定变量').click();
  assert.deepEqual(f.changes, [['create', '自定义名称']]);
});
