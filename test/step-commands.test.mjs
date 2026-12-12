import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completionBounds, completionGroups, createStepCommands, rankCompletions } from '../public/step-commands.js';

const catalog = {
  'sys:comment': { name: '注释', description: '记录运行结果' },
  'sys:runaction': { name: '运行其他动作', description: '调用动作' },
  'sys:run': { name: 'Run', sourceName: '运行', description: '启动程序' },
  'sys:if': { name: '如果' },
  'custom:private': { name: '忽略' },
};
const groups = [['常用', 'run if missing'], ['动作', 'runaction run']];

test('分类保留传入次序、支持跨组复用，全部去重且保留未归类模块', () => {
  const { modules, categories } = completionGroups(catalog, groups);
  assert.deepEqual(modules.map((row) => row.key), ['sys:run', 'sys:if', 'sys:runaction', 'sys:comment']);
  assert.deepEqual(categories.map((group) => [group.name, group.entries.map((item) => item.name)]),
    [['常用', ['Run', '如果']], ['动作', ['运行其他动作', 'Run']], ['其他模块', ['注释']]]);
  assert.equal(completionGroups(catalog).modules.length, 4);
});

test('中文原名、翻译、模块键与说明均可搜索，完整匹配和前缀优先于说明', () => {
  const { modules } = completionGroups(catalog);
  const find = (query) => rankCompletions(modules, query).map((row) => row.key);
  assert.deepEqual(find('运行'), ['sys:run', 'sys:runaction', 'sys:comment']);
  assert.deepEqual(find('  ＲｕＮ  '), ['sys:run', 'sys:runaction']);
  assert.deepEqual(find('sys:Run   程序'), ['sys:run']);
  assert.deepEqual(find('执行不存在的操作'), []);
  assert.deepEqual(find('  '), modules.map((row) => row.key));
});

test('按操作名补全时使用真实枚举值，普通模块搜索不设默认操作，筛选分类后不跨组', () => {
  const source = { ...catalog, 'sys:listoperations': { name: '列表操作',
    inputEnums: { type: { distinct: '去除重复（输出到结果）', sort: '排序' } } } };
  const { modules } = completionGroups(source);
  for (const word of ['去重', 'distinct', 'unique', '重複を削除', '중복 제거']) {
    const [option] = rankCompletions(modules, word, source);
    assert.equal(option.key, 'sys:listoperations');
    assert.equal(option.preset, 'distinct');
    assert.match(option.description, /distinct/);
  }
  assert.equal(rankCompletions(modules, '列表操作', source)[0].preset, undefined);
  assert.deepEqual(rankCompletions(modules.slice(0, 2), '去重', source), []);
});

test('弹窗紧邻插入点，底部自动上翻，软键盘和窄屏时不超出视口', () => {
  const anchor = { left: 200, top: 450, bottom: 490 };
  const viewport = { width: 1000, height: 980 };
  assert.equal(completionBounds(anchor, viewport, false).top, 495);
  const above = completionBounds(anchor, viewport, true);
  assert.equal(above.top + above.height, 445);
  assert.deepEqual(completionBounds(anchor, { ...viewport, height: 560 }, false), above);
  const small = completionBounds(anchor, { width: 320, height: 210, offsetTop: 290, offsetLeft: 18 }, false);
  assert.deepEqual(small, { left: 26, top: 298, width: 304, height: 194 });
});

// 仅模拟弹窗依赖的 DOM 接口。键盘、分类、事件解绑和插入均使用实际实现。
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; }
  children = [];
  style = {};
  classList = { add: (name) => this.classes.add(name), remove: (name) => this.classes.delete(name) };
  classes = new Set();
  isConnected = true;
  tabIndex = 0;
  get childElementCount() { return this.children.length; }
  append(...nodes) {
    for (const node of nodes) {
      if (node.tag === 'fragment') this.append(...node.children);
      else if (typeof node !== 'string') { this.children.push(node); node.parent = this; }
    }
  }
  add(node) { this.append(node); }
  prepend(...nodes) { this.children.unshift(...nodes); }
  remove() { this.isConnected = false; this.parent.children = this.parent.children.filter((child) => child !== this); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  nodes() { return [this, ...this.children.flatMap((node) => node.nodes())]; }
  contains(target) { return this.nodes().includes(target); }
  querySelector() { return null; }
  setAttribute(key, value) { this[key] = String(value); }
  removeAttribute(key) { delete this[key]; }
  focus() { document.activeElement = this; }
  scrollIntoView() {}
  getBoundingClientRect() { return { top: 10, bottom: 30, left: 100 }; }
  send(type, fields = {}) {
    const event = Object.assign(new Event(type, { cancelable: true }), fields);
    this.dispatchEvent(event);
    return event.defaultPrevented;
  }
  press(key, options) { return this.send('keydown', { key, ...options }); }
}

function ui(t, query = '', extra = {}) {
  const host = new Element('section'), anchor = new Element('button');
  host.append(anchor);
  host.id = 'studio';
  globalThis.document = Object.assign(new EventTarget(), { activeElement: anchor, body: host,
    createElement: (tag) => new Element(tag), createDocumentFragment: () => new Element('fragment') });
  globalThis.window = Object.assign(new EventTarget(), { innerWidth: 1024, innerHeight: 768 });
  globalThis.Option = class extends Element { constructor() { super('option'); } };
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Option; });
  const target = { index: 5 };
  const calls = [];
  const commands = createStepCommands(host, {
    catalog: () => catalog,
    programs: () => [{ id: 'inner', name: '内部' }, { id: '%%shared', name: '公共' }],
    insert: (...args) => calls.push(['module', ...args]),
    call: (...args) => calls.push(['program', ...args]),
    ask: (...args) => calls.push(['ask', ...args]),
    ...extra,
  });
  commands.quickInsert(true, { anchor, target, groups, query, title: '在此添加' });
  const find = (name) => host.nodes().find((node) => [node.tag, node.role, node.className].includes(name));
  return { find, commands, calls, anchor, target, input: find('input'), list: find('listbox') };
}

test('方向键选中并用 Tab 补全，保持真实插入目标并清除高亮', (t) => {
  const { input, anchor, target, calls, list } = ui(t, 'run');
  assert.ok(anchor.classes.has('st-inserting'));
  assert.equal(list.children.length, 2);
  assert.equal(input.press('ArrowDown'), true);
  assert.equal(input['aria-activedescendant'], list.children[1].id);
  assert.equal(input.press('Tab'), true);
  assert.deepEqual(calls, [['module', 'sys:runaction', true, target]]);
  assert.equal(calls[0][3], target);
  assert.equal(anchor.classes.has('st-inserting'), false);
  assert.equal(document.activeElement, anchor);
});

test('输入法组合、修饰键及空匹配不误插入，Agent 可接收搜索文字', (t) => {
  const { input, calls, target, find } = ui(t);
  input.send('compositionstart');
  assert.equal(input.press('Enter'), false);
  input.send('compositionend');
  for (const options of [{ keyCode: 229 }, { isComposing: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
    assert.equal(input.press('Enter', options), false);
  }
  assert.equal(input.press('Tab', { shiftKey: true }), false);
  input.value = '  生成自己的步骤  ';
  input.send('input');
  assert.equal(input['aria-activedescendant'], undefined);
  input.press('Enter');
  assert.deepEqual(calls, []);
  find('step-quick-ask').send('click');
  assert.deepEqual(calls, [['ask', '生成自己的步骤', true, target]]);
});

test('分类筛选可单击插入，搜索公共子程序时 Enter 插入调用而非模块', (t) => {
  const first = ui(t);
  const select = first.find('select');
  select.value = '1';
  select.onchange();
  assert.equal(first.list.children.length, 2);
  first.list.children[0].send('click');
  assert.deepEqual(first.calls, [['module', 'sys:runaction', true, first.target]]);
  const second = ui(t, '公共');
  second.input.press('Enter');
  assert.deepEqual(second.calls, [['program', '%%shared', true, second.target]]);
});

test('Esc 关闭并恢复焦点，不提交内容', (t) => {
  const { anchor, calls, find } = ui(t);
  const dialog = find('dialog');
  assert.equal(dialog.press('Escape', { isComposing: true }), false);
  assert.equal(dialog.press('Escape'), true);
  assert.equal(find('dialog'), undefined);
  assert.equal(document.activeElement, anchor);
  assert.equal(anchor.classes.has('st-inserting'), false);
  assert.equal(calls.length, 0);
});

test('跨批次键盘浏览和反向循环选择可以直接插入最后一个子程序', (t) => {
  const { list, input, target, calls } = ui(t, '批处理', {
    programs: () => Array.from({ length: 100 }, (_, i) => ({ name: '批处理 ' + i, id: '%%' + i })),
  });
  assert.ok(list.children.length < 100);
  input.press('ArrowUp');
  input.press('Enter');
  assert.deepEqual(calls, [['program', '%%99', true, target]]);
});

test('右键菜单替换补全时清理旧锚点并保留禁用项和命令', (t) => {
  let ran = false;
  const { commands, anchor, find } = ui(t, '', {
    commands: () => [{ label: '忽略', disabled: true }, { label: '编辑', run: () => { ran = true; } }],
  });
  commands.menu({ clientX: 120, clientY: 80, preventDefault() {}, stopPropagation() {} });
  assert.equal(anchor.classes.has('st-inserting'), false);
  const menu = find('menu');
  assert.equal(menu.children[0].disabled, true);
  assert.equal(document.activeElement, menu.children[1]);
  menu.children[1].send('click');
  assert.equal(ran, true);
  assert.equal(find('menu'), undefined);
});
