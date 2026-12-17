import { renderShell } from '../tools/build-web.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { agentHomeView, conversations, starters } from '../public/agent-home.js';

test('默认根路径、显式 Agent 和账号关联进入对话，已有资源链接仍直达工作区', () => {
  for (const view of [null, '', 'agent', 'alinko']) assert.equal(agentHomeView(view), true);
  for (const view of ['editor', 'designer', 'subprogram', 'commands', 'pages', 'panels', 'scenes', 'catalog']) {
    assert.equal(agentHomeView(view), false);
  }
});

test('新对话可切回原草稿、历史和已绑定的步骤，恢复时保留目标对象身份', () => {
  const chats = conversations();
  chats.touch('  修改\n  选中的步骤  ');
  const first = chats.current();
  const target = Object.freeze({ mode: 'replace', path: '2.2' });
  const draft = { target, history: [{ role: 'user', text: '问题' }], text: '追加要求' };
  assert.equal(first.title, '修改 选中的步骤');
  assert.equal(chats.switchTo(null, draft), undefined);
  assert.equal(chats.current(), null);
  chats.touch('第二轮');
  const second = chats.current();
  const next = { text: '另一份草稿' };
  const restored = chats.switchTo(first, next);
  assert.equal(restored, draft);
  assert.equal(restored.target, target);
  assert.equal(chats.current(), first);
  assert.equal(first.snapshot, undefined);
  chats.touch(first.title);
  assert.deepEqual(chats.rows, [first, second]);
  assert.equal(chats.switchTo(second, draft), next);
  chats.remove(second);
  assert.equal(chats.current(), null);
  assert.equal(chats.switchTo(first), draft);
});

test('清空后不再能从旧引用恢复账号内容，重名会话互相独立', () => {
  const chats = conversations();
  chats.touch('重复标题');
  const previous = chats.current();
  chats.switchTo(null, { text: '旧会话' });
  chats.touch('重复标题');
  assert.notEqual(chats.current(), previous);
  assert.equal(chats.rows.length, 2);
  chats.clear();
  assert.equal(previous.snapshot, undefined);
  chats.touch('新账号');
  const current = chats.current();
  assert.equal(chats.switchTo(previous, { text: '新会话' }), undefined);
  assert.deepEqual(chats.rows, [current]);
  assert.equal(chats.current(), current);
});

test('首页示例需求均有英日韩翻译，首页和侧栏只共享一个对话框', async () => {
  const read = (path) => readFile(new URL('../public/' + path, import.meta.url), 'utf8');
  const html = await renderShell();
  for (const id of ['action-agent', 'agent-prompt', 'agent-composer', 'agent-configure', 'agent-send']) {
    assert.equal(html.split('id="' + id + '"').length, 2);
  }
  assert.deepEqual([...html.matchAll(/data-starter="([^"]+)"/g)].map((match) => match[1]), Object.keys(starters));
  for (const lang of ['en','ja','ko']) {
    const dictionary = JSON.parse(await read('assets/locale-' + lang + '.json'));
    for (const key of ['今天想完成什么？', '让表达更简洁自然', '梳理逻辑，找出问题', '用自然语言创建动作',
      '编辑器', '最近对话', '选择动作或子程序', ...Object.values(starters)]) {
      assert.ok(dictionary[key], lang + ' 缺少译文 ' + key);
    }
  }
});
