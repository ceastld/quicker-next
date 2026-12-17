import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchMentions, mentionAt, replaceMention } from '../public/agent-mentions.js';

test('光标前的半角或全角 @ 支持行首、行中、中文紧邻及空查询', () => {
  assert.deepEqual(mentionAt('@', 1), { start: 0, end: 1, query: '' });
  assert.deepEqual(mentionAt('请帮我＠写动处理文本', 6), { start: 3, end: 6, query: '写动' });
  const left = '📋 @写动作\nPlease ';
  const text = left + '@Clip-2_v1.0';
  assert.deepEqual(mentionAt(text, text.length), { start: left.length, end: text.length, query: 'Clip-2_v1.0' });
  assert.deepEqual(mentionAt('看看 @copy\n下一行', 8), { start: 3, end: 8, query: 'copy' });
});

test('邮箱、网址、转义标记、已结束的词和选区不弹出补全', () => {
  for (const value of [
    '', '没有标记', 'a@', 'Name+test@domain.com', 'user＠host.com', 'https://example.org/@user',
    'https://example.org?q=@action', 'www.example.org#@name', 'mailto:@a', '\\@写', '@@', '＠@动作',
    '@完成 ', '@copy,', '@动作，下一句', '@copy\n正文', '@copy/next',
  ]) assert.equal(mentionAt(value, value.length), null, value);
  for (const pos of [[0], [3, 4], [-1], [8]]) assert.equal(mentionAt('@abc', ...pos), null);
});

test('删除标记时只清理相邻空格，保留前后正文、换行与缩进', () => {
  for (const [left, right, result, caret] of [
    ['@专家', '  自动填表', '自动填表', 0],
    ['请用@写', '复制', '请用复制', 2],
    ['📋 @Clip', ' text', '📋 text', 3],
    ['完成 ＠剪', '，然后保存。', '完成，然后保存。', 2],
    ['保留上一行\r\n@写', '\n  下一行', '保留上一行\r\n\n  下一行', 7],
    ['  完成 @copy', '', '  完成', 4],
  ]) {
    const text = left + right;
    assert.deepEqual(replaceMention(text, mentionAt(text, left.length)), { text: result, caret }, text);
  }
});

test('非空替换只改光标前的当前标记并按 UTF-16 返回插入位置', () => {
  const left = '@旧\n请@写';
  const text = left + '后面的正文';
  const updated = '@旧\n请📋 ';
  assert.deepEqual(replaceMention(text, mentionAt(text, left.length), '📋 '),
    { text: updated + '后面的正文', caret: updated.length });
});

test('名称全等、前缀、包含、关键词和详情依次优先，保留同级顺序及源对象', () => {
  const items = Object.freeze([
    { label: '一', detail: 'Clip · 剪贴板' }, { label: '二', keywords: 'clip 剪贴' },
    { label: 'MyClip' }, { label: 'CLIP 网页' }, { label: 'Clip 文字' }, { label: 'Clip' }, { label: '未命中' },
  ]);
  const matches = matchMentions(items, ' ｃＬiP ');
  assert.deepEqual(matches, [items[5], items[3], items[4], items[2], items[1], items[0]]);
  assert.equal(matches[0], items[5]);
  assert.deepEqual(matchMentions(items, '剪贴', 1), [items[1]]);
  assert.deepEqual(matchMentions(items, '找不到'), []);
});

test('空查询沿用传入顺序，默认至多八项，限制数量前先找最佳匹配', () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ label: '动作' + i }));
  assert.deepEqual(matchMentions(items, ''), items.slice(0, 8));
  assert.deepEqual(matchMentions(items, '动作', 0), []);
  assert.deepEqual(matchMentions(items, '动作1', 2), [items[1], items[10]]);
  assert.deepEqual(matchMentions([...items, { label: '动作' }], '动作', 1), [{ label: '动作' }]);
});
