import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTaskList, processList, processPicker } from '../public/process-picker.js';

test('文本指令绑定列表支持全角符号、路径和换行，忽略大小写去重，保留首次拼写', () => {
  assert.equal(processList('Chrome；chrome.EXE， "C:\\Tools\\A B.exe"\nA B,editor; D:/apps/tool.Exe'),
    'Chrome.exe;A B.exe;editor.exe;tool.Exe');
  assert.equal(processList(' ;, \r\n'), '');
});

test('任务列表解析 CSV 和文本，忽略表头和非法 PID，同一映像可有多个实例', () => {
  const tasks = parseTaskList([
    '"映像名称","PID","会话名","会话#","内存使用"',
    '"My, Tool.EXE","321","Console","1","6,012 K"',
    '  Editor.exe           0123 Console  1   12,424 K',
    'Editor.exe\t123', 'Editor.exe  124', '其他应用.exe,789',
    'bad.exe 0', 'bad.exe -1', 'bad.exe 90.5', 'bad.exe 2147483648', 'bad.exe 30x', 'not an exe 4500',
  ].join('\r\n'));
  assert.deepEqual(tasks, [
    { exe: 'My, Tool.EXE', pid: '321' }, { exe: 'Editor.exe', pid: '123' },
    { exe: 'Editor.exe', pid: '124' }, { exe: '其他应用.exe', pid: '789' },
  ]);
});

class Element {
  children = [];
  dataset = {};
  value = '';
  isConnected = true;
  constructor(tag) { this.tag = tag; }
  setAttribute(key, value) { this[key] = value; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.onclose(); }
  remove() { document.body.replaceChildren(); }
  click() { if (!this.disabled) this.onclick(); }
  typeText(value) { this.value = value; this.oninput(); }
  nodes() { return [this, ...this.children.flatMap((child) => child.nodes())]; }
  querySelectorAll(selector) {
    assert.equal(selector, '[data-process]');
    return this.nodes().filter((node) => node.dataset.process != null);
  }
}

function picker(ctx, kind, value = '') {
  const body = new Element('body');
  globalThis.document = { body, createElement: (tag) => new Element(tag) };
  ctx.after(() => { delete globalThis.document; });
  const changes = [];
  const { children: [input, trigger] } = processPicker({
    label: '进程', kind, value, onChange: (...args) => changes.push(args),
    scenes: [{ exe: 'App.exe', name: '工作站' }, { exe: 'common' }, { exe: 'rule:browser-default' },
      { exe: 'desktop' }, { exe: 'subscene:app.exe' }],
    items: [{ type: 11, title: '工具页', exe: 'app.EXE' },
      { type: 3, content: JSON.stringify({ BindingProcessName: 'web;host' }) },
      { type: 1, content: { OperationType: 'Basic.Run.Program', OperationPayload: { FileName: 'D:/foo/bar.exe' } } }],
  });
  const find = (key) => body.nodes().find((node) => [node.tag, node.type, node.className].includes(key));
  const choose = (key) => body.querySelectorAll('[data-process]').find((node) => node.dataset.process === key).click();
  const apply = () => find('button primary').click();
  return { input, trigger, changes, find, choose, apply, options: () => body.querySelectorAll('[data-process]') };
}

test('按场景别名或动作页标题搜索，取消和关闭不提交，确认仅回写一次去后缀的进程名', (ctx) => {
  const { input, trigger, changes, find, choose, apply, options } = picker(ctx, 'name', '-');
  trigger.click();
  assert.deepEqual(options().map((option) => option.dataset.process), ['app', 'web', 'host', 'bar']);
  find('search').typeText('工作站 工具页');
  assert.equal(options().length, 1);
  choose('app');
  find('footer').children[1].click();
  assert.equal(input.value, '-');
  trigger.click();
  choose('host');
  find('dialog').close();
  assert.deepEqual(changes, []);
  trigger.click();
  choose('app');
  apply();
  assert.equal(input.value, 'App');
  assert.deepEqual(changes, [['App']]);
});

test('进程名或 PID 可直接输入完整路径，任务列表支持选择同一进程的不同 PID', (ctx) => {
  const { input, trigger, changes, find, choose, apply } = picker(ctx, 'nameOrPid');
  input.typeText('C:\\工具\\Editor.exe');
  assert.deepEqual(changes, [['C:\\工具\\Editor.exe', input]]);
  trigger.click();
  find('textarea').typeText('Editor.exe 12\nEditor.exe 13');
  find('search').typeText('13');
  choose('13');
  apply();
  assert.equal(input.value, '13');
  assert.deepEqual(changes[1], ['13']);
});

test('只接受 PID 的字段不推荐静态应用，不允许选文件，粘贴列表后只写入数字文本', (ctx) => {
  const { trigger, changes, find, choose, apply, options } = picker(ctx, 'pid');
  trigger.click();
  assert.equal(find('file'), undefined);
  assert.equal(options().length, 0);
  find('textarea').typeText('"App.exe","4567"');
  choose('4567');
  apply();
  assert.deepEqual(changes, [['4567']]);
});

test('动作页支持全局、通用和 .exe 文件名，选择文件不访问内容', (ctx) => {
  const { trigger, input, changes, find, choose, apply } = picker(ctx, 'exe', 'common');
  trigger.click();
  choose('_global');
  apply();
  trigger.click();
  choose('common');
  apply();
  trigger.click();
  const files = find('file');
  files.files = [{ name: 'bad.txt' }];
  files.onchange();
  assert.equal(find('button primary').disabled, true);
  files.files = [{ name: 'File.EXE', text: assert.fail, arrayBuffer: assert.fail }];
  files.onchange();
  assert.equal(input.value, 'common');
  apply();
  assert.equal(input.value, 'File.EXE');
  assert.deepEqual(changes, [['_global'], ['common'], ['File.EXE']]);
});

test('多选合并已有绑定和不同来源，支持删除，手填按原输入框合并历史记录', (ctx) => {
  const { trigger, input, changes, find, choose, apply } = picker(ctx, 'list');
  input.typeText('test,editor');
  input.onchange();
  assert.deepEqual(changes, [['test,editor', input], ['test.exe;editor.exe', input]]);
  trigger.click();
  choose('app.exe');
  find('process-chip').click();
  const files = find('file');
  files.files = [{ name: 'tool.exe' }, { name: 'other.exe' }];
  files.onchange();
  apply();
  assert.deepEqual(changes[2], ['editor.exe;App.exe;tool.exe;other.exe']);
});
