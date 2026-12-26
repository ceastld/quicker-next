import assert from 'node:assert/strict';
import test from 'node:test';
import { hasDialogChanges, trackDraft, trackField, waitForDialogs, withBusyDialog } from '../public/editor-guards.js';

class Modal extends EventTarget {
  open = false;
  isConnected = true;
  closest() { return this; }
  setAttribute() {}
  showModal() { this.open = true; }
  close() {
    this.open = false;
    queueMicrotask(() => this.dispatchEvent(new Event('close')));
  }
  remove() { this.isConnected = false; }
  field(value) { return { closest: () => this, isConnected: true, value }; }
}

test('步骤未应用的修改和嵌套 JSON 都会触发提醒，撤销和关闭后不再提醒', () => {
  const step = new Modal();
  const json = new Modal();
  let changed = false;
  step.showModal();
  trackDraft(step, () => changed);
  assert.equal(hasDialogChanges(), false);
  json.showModal();
  const input = json.field('{}');
  trackField(input);
  input.value = '{';
  assert.equal(hasDialogChanges(), true);
  input.value = '{}';
  assert.equal(hasDialogChanges(), false);
  input.value = '{"note":"备注"}';
  json.close();
  assert.equal(hasDialogChanges(), false);
  changed = true;
  assert.equal(hasDialogChanges(), true);
  step.close();
  assert.equal(hasDialogChanges(), false);
});

test('复用弹窗时，上一轮关闭事件不能注销新表单，旧输入也不能误报', async () => {
  const modal = new Modal();
  modal.showModal();
  const previous = modal.field('a');
  trackField(previous);
  previous.value = 'b';
  modal.close();
  previous.isConnected = false;
  modal.showModal();
  const current = modal.field('c');
  trackField(current);
  assert.equal(hasDialogChanges(), false);
  await Promise.resolve();
  current.value = 'd';
  assert.equal(hasDialogChanges(), true);
  modal.close();
  await Promise.resolve();
  modal.showModal();
  assert.equal(hasDialogChanges(), false);
});

test('导入等到所有弹窗关闭，等待时重新打开的弹窗也受保护', async () => {
  const inner = new Modal();
  const outer = new Modal();
  inner.showModal();
  outer.showModal();
  let opened = false;
  const ready = waitForDialogs({ querySelector: () => [inner, outer].find(m => m.open) })
    .then(() => { opened = true; });
  inner.close();
  await new Promise(setImmediate);
  assert.equal(opened, false);
  outer.close();
  inner.showModal();
  await new Promise(setImmediate);
  assert.equal(opened, false);
  inner.close();
  await ready;
  assert.equal(opened, true);
});

for (const fails of [false, true]) {
  test('退出处理中不能提前解除编辑限制，' + (fails ? '失败' : '成功') + '后释放弹窗', async () => {
    const modal = new Modal();
    const root = { createElement: () => modal, body: { append() {} } };
    const signOut = withBusyDialog('正在退出…', async () => {
      assert.equal(modal.open, true);
      assert.equal(modal.dispatchEvent(new Event('cancel', { cancelable: true })), false);
      if (fails) throw new Error('模拟断网');
      return 'done';
    }, root);
    if (fails) await assert.rejects(signOut, /模拟断网/);
    else assert.equal(await signOut, 'done');
    assert.equal(modal.open, false);
    assert.equal(modal.isConnected, false);
  });
}
