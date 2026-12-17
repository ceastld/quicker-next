import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickAgentResource } from '../public/agent-picker.js';

// 仅替代选择框用到的 DOM。搜索、文档类型判断及异步交互走真实实现。
class Element {
  children = [];
  value = '';
  constructor(tag) { this.tag = tag; }
  get childElementCount() { return this.children.length; }
  setAttribute(key, value) { this[key] = String(value); }
  removeAttribute(key) { delete this[key]; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  nodes() { return [this, ...this.children.flatMap((child) => child.nodes())]; }
  showModal() { this.open = true; }
  close() { this.open = false; this.onclose(); }
  remove() { document.body.replaceChildren(); }
  focus() { document.activeElement = this; }
  scrollIntoView() { this.scrolled = true; }
  typeText(value) { this.value = value; this.oninput(); }
  press(key, options) { this.onkeydown({ key, preventDefault() {}, ...options }); }
}

function picker(ctx, entries, open) {
  globalThis.document = { body: new Element('body'), createElement: (tag) => new Element(tag) };
  ctx.after(() => { delete globalThis.document; });
  const dialog = pickAgentResource({ entries, open });
  const find = (name) => dialog.nodes().find((node) => [node.tag, node.role, node.className].includes(name));
  const list = find('listbox');
  const input = find('input');
  const selected = () => list.children.find((node) => node.id === input['aria-activedescendant']);
  return { input, list, selected, dialog, close: find('button'), error: find('alert') };
}

test('筛选示例和已打开的示例，保留未下载的云端动作、子程序与本机草稿，只传递选中条目', async (ctx) => {
  const simple = JSON.stringify({ operationType: 'Input.SendText', operationPayload: { content: 'abc' } });
  const action = { type: 1, title: '示例流程', sample: true,
    content: JSON.stringify({ operationType: 'XAction', operationPayload: { steps: [] } }) };
  const cloud = { type: 1, title: '整理数据', source: '云端', tags: ['格式化'], locations: 'editor.exe 编辑器' };
  const program = { type: 2, title: '格式化', source: '已打开', session: {} };
  const draft = { type: 1, title: '未命名', draftKey: 'draft', source: '本机草稿' };
  const chosen = [];
  const { input, list, selected, dialog } = picker(ctx, [
    { type: 11 }, { type: 3 }, { type: 1, sample: true, content: simple },
    { type: 1, session: { sample: true, content: simple } }, action, cloud, program, draft,
  ], async (entry) => chosen.push(entry));
  assert.equal(list.childElementCount, 4);
  assert.equal(selected().title, action.title);
  input.typeText('格式化');
  assert.equal(selected().title, program.title);
  input.typeText('草稿');
  assert.equal(selected().title, draft.title);
  input.typeText('Editor.EXE 格式化');
  assert.equal(list.childElementCount, 1);
  assert.equal(selected().title, cloud.title);
  assert.equal(chosen.length, 0);
  input.press('Enter');
  await Promise.resolve();
  assert.equal(chosen.length, 1);
  assert.equal(chosen[0], cloud);
  assert.equal(dialog.open, false);
  assert.equal(dialog.childElementCount, 0);
  assert.equal(document.body.childElementCount, 0);
});

test('中文输入法不误选，方向键可跨批次，空结果不保留旧选中项', (ctx) => {
  const entries = Array.from({ length: 80 }, (_, i) => ({ type: 2, title: '子程序 ' + i }));
  const { input, list, selected, dialog, close } = picker(ctx, entries, () => assert.fail());
  assert.ok(list.childElementCount < entries.length);
  input.oncompositionstart();
  input.typeText('子程序');
  input.press('Enter');
  input.oncompositionend();
  input.press('Enter', { isComposing: true });
  for (let i = 0; i < 65; i++) input.press('ArrowDown');
  assert.equal(selected().title, entries[65].title);
  assert.equal(selected().scrolled, true);
  input.press('ArrowUp');
  assert.equal(selected().title, entries[64].title);
  input.typeText('无此资源');
  assert.equal(list.childElementCount, 0);
  assert.equal(selected(), undefined);
  input.press('Enter');
  assert.ok(dialog.open);
  close.onclick();
  assert.equal(dialog.open, false);
});

test('加载中禁止取消、重复点击和回车，失败保留搜索并允许重试', async (ctx) => {
  const request = Promise.withResolvers();
  let count = 0;
  const { dialog, close, input, list, error, selected } = picker(ctx, [{ type: 1, title: '云端流程' }], () => {
    count++;
    return count === 1 ? request.promise : Promise.resolve();
  });
  input.typeText('云端');
  const loading = selected().onclick();
  selected().onclick();
  input.press('Enter');
  close.onclick();
  let prevented = false;
  dialog.oncancel({ preventDefault() { prevented = true; } });
  assert.ok(prevented && dialog.open && close.disabled && input.readOnly && list.inert);
  assert.equal(count, 1);
  request.reject(new Error('该动作不支持追加步骤。'));
  await loading;
  assert.equal(error.hidden, false);
  assert.equal(error.textContent, '该动作不支持追加步骤。');
  assert.ok(dialog.open && !close.disabled && !input.readOnly && !list.inert);
  assert.equal(input.value, '云端');
  assert.equal(document.activeElement, input);
  await selected().onclick();
  assert.equal(count, 2);
  assert.equal(dialog.open, false);
});

test('外部关闭后迟到的请求错误不会重新打开窗口或抢焦点', async (ctx) => {
  const request = Promise.withResolvers();
  const { dialog, selected } = picker(ctx, [{ type: 2, title: '选择' }], () => request.promise);
  const loading = selected().onclick();
  dialog.close();
  request.reject(new Error('会话已切换'));
  await loading;
  assert.equal(document.activeElement, undefined);
  assert.equal(document.body.childElementCount, 0);
});
