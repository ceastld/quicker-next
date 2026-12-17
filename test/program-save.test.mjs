import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindProgramSave } from '../public/program-save.js';

// 用轻量节点替代 dialog，预览、确认、过期检查和回调均走真实流程。
class Node {
  children = [];
  text = '';
  constructor(tag, id) { this.tag = tag; this.id = id; }
  setAttribute(key, value) { this[key] = value; }
  get textContent() { return this.text + this.children.map((child) => child.textContent).join(''); }
  set textContent(value) { this.text = value; }
  append(...children) {
    for (const child of children) child.parent = this;
    this.children.push(...children);
  }
  find(test) {
    if (test(this)) return this;
    for (const child of this.children) {
      const result = child.find(test);
      if (result) return result;
    }
  }
  focus() { this.focused = true; }
  remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
  showModal() { this.open = true; }
  close() { this.open = false; this.onclose(); }
}

function setup(t, { type, publish = true } = {}) {
  const body = new Node('body');
  const button = new Node('button', 'program-cloud');
  body.append(button);
  const get = (id) => body.find((el) => el.id === id);
  const previous = globalThis.document;
  globalThis.document = {
    body, createElement: (tag) => new Node(tag), getElementById: get,
    querySelector: () => body.find((el) => el.tag === 'dialog' && el.open),
  };
  t.after(() => { globalThis.document = previous; });
  const item = type && { type, key: type + ':abc', id: 'abc', revision: 5, etag: 'first' };
  const session = type ? { key: 'existing', item, cloud: true, cloudPending: true } : { key: 'local', accountCreatable: true };
  const state = { active: session, selected: item, session: 'token', version: 'catalog-1',
    user: { name: '测试账号', username: 'test@example.org' } };
  const changes = [
    { kind: 'steps', before: 1, after: 3 },
    { kind: 'variable', key: 'rust_version', scope: '子程序', beforeVersion: '1.2.0', afterVersion: '1.2.1' },
    { kind: 'field', field: 'presentation.description' },
  ];
  const preview = { title: '清理&复制', bytes: 2000, changes: ['steps'], ...(type
    ? { revision: 5, previousTitle: '旧标题', previousBytes: 1500, details: changes, omitted: 2 }
    : { create: true, id: 'fresh-id', revision: 0, details: [{ kind: 'steps', before: 0, after: 3 }] }) };
  const result = { entry: { id: item?.id ?? preview.id, revision: type ? 6 : 1 }, content: '回读', catalog: {} };
  const ticket = { ticket: 'preview', preview };
  const calls = [];
  const api = {
    previewCreate(content) { calls.push(['create', content]); return ticket; },
    previewSave(target, content) { calls.push(['update', target, content]); return ticket; },
    save(key, version) { calls.push(['save', key, version]); return result; },
  };
  let content = '正文';
  function showNotice(id, text, error) { if (error) calls.push(['error', id, text]); }
  bindProgramSave({
    api, state, icon: () => new Node('span'), studio: { content: () => content },
    serialize: (task) => Promise.resolve().then(task), showNotice,
    async run(button, label, task, notice = 'notice') {
      try { await task(); } catch (error) { showNotice(notice, error.message, true); }
    },
    login: (editor) => calls.push(['login', editor]),
    saved: (...args) => calls.push(['saved', ...args]),
    publish: publish && ((entry) => {
      calls.push(['publish', entry]);
      if (publish === 'error') throw new Error('预览失败');
    }),
  });
  return { get, session, api, state, result, calls, preview, change: () => { content += '!'; },
    open: () => button.onclick(), dialog: () => get('program-save-dialog'), confirm: () => get('confirm-cloud').onclick() };
}

test('首次保存展示账号、动作与放置说明，取消不写入，再次打开必须重新确认', async (t) => {
  const a = setup(t);
  await Promise.all([a.open(), a.open()]);
  assert.deepEqual(a.calls, [['create', '正文']]);
  const dialog = a.dialog();
  for (const value of ['测试账号', 'test@example.org', '清理&复制', 'fresh-id', '3 步', '不会发布到动作库或添加到面板']) {
    assert.ok(dialog.textContent.includes(value), value);
  }
  assert.equal(a.get('publish-after-save'), undefined);
  const oldConfirm = a.get('confirm-cloud');
  dialog.find((node) => node.textContent === '取消').onclick();
  await oldConfirm.onclick();
  assert.equal(a.dialog(), undefined);
  assert.equal(a.calls.length, 1);
  await a.open();
  const confirm = a.get('confirm-cloud');
  const saving = confirm.onclick();
  await confirm.onclick();
  let blocked = false;
  a.dialog().oncancel({ preventDefault() { blocked = true; } });
  assert.equal(blocked, true);
  await saving;
  assert.deepEqual(a.calls.slice(1), [['create', '正文'], ['save', 'preview', 'catalog-1'], ['saved', a.session, a.result, true]]);
  assert.equal(a.dialog(), undefined);
});

test('未登录和离线时先登录，示例和有冲突的文档不提交', async (t) => {
  const a = setup(t);
  a.state.offline = true;
  await a.open();
  a.state.offline = false;
  a.state.user = null;
  await a.open();
  a.session.accountCreatable = false;
  await a.open();
  a.state.active = { cloud: true, cloudPending: true, item: {}, latest: {} };
  await a.open();
  assert.deepEqual(a.calls, [['login', a.session], ['login', a.session]]);
});

test('更新保留版本和变更摘要，确认前勾选才在接管回读结果后打开发布预览', async (t) => {
  const a = setup(t, { type: 1 });
  await a.open();
  assert.deepEqual(a.calls, [['update', a.session.item, '正文']]);
  for (const value of ['旧标题 → 清理&复制', 'r5', '1 → 3', '子程序 / rust_version', '1.2.0 → 1.2.1', '另有 2 项修改', '1.5 → 2.0 kB']) {
    assert.ok(a.dialog().textContent.includes(value), value);
  }
  a.get('publish-after-save').checked = true;
  await a.confirm();
  assert.deepEqual(a.calls.slice(-2), [['saved', a.session, a.result, false], ['publish', a.result.entry]]);
  assert.equal(a.dialog(), undefined);
});

test('重开账号动作的本机草稿时只允许更新同版源动作，不覆盖其他标签或新版本', async (t) => {
  const a = setup(t, { type: 1 });
  const { item } = a.session;
  Object.assign(a.session, { cloud: false, stored: true, cloudPending: false });
  Object.assign(a.state, { selected: null, items: [], documents: new Map() });
  await a.open();
  a.state.items = [{ ...item, etag: 'second' }];
  await a.open();
  a.state.items = [{ ...item }];
  a.state.documents.set(item.key + '@' + item.etag, {});
  await a.open();
  assert.deepEqual(a.calls, []);
  a.state.documents.clear();
  await a.open();
  assert.deepEqual(a.calls, [['update', item, '正文']]);
  a.state.items = [{ ...item, revision: 6 }];
  await a.confirm();
  assert.deepEqual(a.calls.map(([op]) => op), ['update', 'error']);
});

test('更新动作默认只保存；回执目标不符时不接管、不发布', async (t) => {
  const a = setup(t, { type: 1 });
  await a.open();
  await a.confirm();
  assert.equal(a.calls.at(-1)[0], 'saved');
  await a.open();
  a.get('publish-after-save').checked = true;
  a.result.entry.id = 'other';
  await a.confirm();
  assert.deepEqual(a.calls.map(([name]) => name), ['update', 'save', 'saved', 'update', 'save', 'error']);
  assert.match(a.calls.at(-1)[2], /已写入原账号/);
});

for (const [name, options] of [['子程序', { type: 2 }], ['没有发布入口', { type: 1, publish: false }]]) {
  test(name + '只提供账号保存，缺少明细时展示变化字段', async (t) => {
    const a = setup(t, options);
    a.preview.details = [];
    a.preview.omitted = 0;
    await a.open();
    assert.equal(a.get('publish-after-save'), undefined);
    assert.match(a.dialog().textContent, /变更字段：steps/);
    await a.confirm();
    assert.equal(a.calls.at(-1)[0], 'saved');
  });
}

test('预览期间更换草稿，不打开迟到的确认框', async (t) => {
  const a = setup(t);
  const previewCreate = a.api.previewCreate;
  a.api.previewCreate = (content) => { a.change(); return previewCreate(content); };
  await a.open();
  assert.equal(a.dialog(), undefined);
  assert.deepEqual(a.calls.at(-1), ['error', 'notice', '内容已变化，请重新预览。']);
});

test('确认请求排队期间核对账号、会话、目标、版本和正文', async (t) => {
  const a = setup(t, { type: 1 });
  for (const mutate of [
    () => { a.state.user = { ...a.state.user }; }, () => { a.state.session += '2'; },
    () => { a.session.item.id += '2'; }, () => { a.session.item.etag += '2'; },
    a.change, () => { a.state.active = { ...a.session }; },
  ]) {
    await a.open();
    const pending = a.confirm();
    mutate();
    await pending;
    assert.deepEqual(a.calls.at(-1), ['error', 'program-save-notice', '内容已变化，请重新预览。']);
    a.dialog().close();
  }
  assert.equal(a.calls.some(([key]) => key === 'save' || key === 'saved' || key === 'publish'), false);
});

test('提交失败后不可重复使用同一票据，重新预览后仍需保护变更过的正文', async (t) => {
  const a = setup(t);
  a.api.save = () => { throw new Error('票据已过期'); };
  await a.open();
  await a.confirm();
  assert.ok(a.get('confirm-cloud').hidden);
  await a.confirm();
  assert.deepEqual(a.calls, [['create', '正文'], ['error', 'program-save-notice', '票据已过期']]);
  a.dialog().close();
  a.api.save = () => { a.change(); return a.result; };
  await a.open();
  await a.confirm();
  assert.match(a.calls.at(-1)[2], /已写入原账号/);
  assert.equal(a.calls.some(([key]) => key === 'saved'), false);
});

test('发布预览失败与账号保存成功分别反馈', async (t) => {
  const a = setup(t, { type: 1, publish: 'error' });
  await a.open();
  a.get('publish-after-save').checked = true;
  await a.confirm();
  assert.deepEqual(a.calls.map(([name]) => name), ['update', 'save', 'saved', 'publish', 'error']);
  assert.equal(a.calls.at(-1)[1], 'notice');
  assert.match(a.calls.at(-1)[2], /保存已完成/);
  assert.equal(a.dialog(), undefined);
});
