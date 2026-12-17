import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPicker } from '../public/agent-picker.js';

function picker(entries, open) {
  const dialog = { open: true, focused: false };
  const model = createPicker({ entries, open, close() { dialog.open = false; }, focus() { dialog.focused = true; } });
  const state = model.snapshot;
  const selected = () => state().results[state().index];
  const press = (key, options) => model.keydown({ key, preventDefault() {}, ...options });
  return { model, state, selected, dialog, press };
}

test('筛选示例和已打开的示例，保留未下载的云端动作、子程序与本机草稿，只传递选中条目', async () => {
  const simple = JSON.stringify({ operationType: 'Input.SendText', operationPayload: { content: 'abc' } });
  const action = { type: 1, title: '示例流程', sample: true,
    content: JSON.stringify({ operationType: 'XAction', operationPayload: { steps: [] } }) };
  const cloud = { type: 1, title: '整理数据', source: '云端', tags: ['格式化'], locations: 'editor.exe 编辑器' };
  const program = { type: 2, title: '格式化', source: '已打开', session: {} };
  const draft = { type: 1, title: '未命名', draftKey: 'draft', source: '本机草稿' };
  const chosen = [];
  const { model, state, selected, dialog, press } = picker([
    { type: 11 }, { type: 3 }, { type: 1, sample: true, content: simple },
    { type: 1, session: { sample: true, content: simple } }, action, cloud, program, draft,
  ], async (entry) => chosen.push(entry));
  assert.equal(Math.min(state().limit, state().results.length), 4);
  assert.equal(selected().title, action.title);
  model.search('格式化');
  assert.equal(selected().title, program.title);
  model.search('草稿');
  assert.equal(selected().title, draft.title);
  model.search('Editor.EXE 格式化');
  assert.equal(Math.min(state().limit, state().results.length), 1);
  assert.equal(selected().title, cloud.title);
  assert.equal(chosen.length, 0);
  press('Enter');
  await Promise.resolve();
  assert.equal(chosen.length, 1);
  assert.equal(chosen[0], cloud);
  assert.equal(dialog.open, false);
  assert.equal(dialog.focused, false);
});

test('中文输入法不误选，方向键可跨批次，空结果不保留旧选中项', () => {
  const entries = Array.from({ length: 80 }, (_, i) => ({ type: 2, title: '子程序 ' + i }));
  const { model, state, selected, dialog, press } = picker(entries, () => assert.fail());
  assert.ok(Math.min(state().limit, state().results.length) < entries.length);
  model.composing(true);
  model.search('子程序');
  press('Enter');
  model.composing(false);
  press('Enter', { isComposing: true });
  for (let i = 0; i < 65; i++) press('ArrowDown');
  assert.equal(selected().title, entries[65].title);
  assert.equal(state().scroll, true);
  press('ArrowUp');
  assert.equal(selected().title, entries[64].title);
  model.search('无此资源');
  assert.equal(Math.min(state().limit, state().results.length), 0);
  assert.equal(selected(), undefined);
  press('Enter');
  assert.ok(dialog.open);
  model.cancel();
  assert.equal(dialog.open, false);
});

test('加载中禁止取消、重复点击和回车，失败保留搜索并允许重试', async () => {
  const request = Promise.withResolvers();
  let count = 0;
  const { model, state, dialog, press } = picker([{ type: 1, title: '云端流程' }], () => {
    count++;
    return count === 1 ? request.promise : Promise.resolve();
  });
  model.search('云端');
  const loading = model.choose(0);
  model.choose(0);
  press('Enter');
  model.cancel();
  assert.ok(dialog.open && state().busy);
  assert.equal(count, 1);
  request.reject(new Error('该动作不支持追加步骤。'));
  await loading;
  assert.equal(state().error, '该动作不支持追加步骤。');
  assert.ok(dialog.open && !state().busy);
  assert.equal(state().query, '云端');
  assert.equal(dialog.focused, true);
  await model.choose(0);
  assert.equal(count, 2);
  assert.equal(dialog.open, false);
});

test('外部关闭后迟到的请求错误不会重新打开窗口或抢焦点', async () => {
  const request = Promise.withResolvers();
  const { dialog, model } = picker([{ type: 2, title: '选择' }], () => request.promise);
  const loading = model.choose(0);
  model.dispose();
  request.reject(new Error('会话已切换'));
  await loading;
  assert.equal(dialog.focused, false);
});
