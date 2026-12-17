import { test } from 'node:test';
import assert from 'node:assert/strict';
import { explorerTypes, quickMatches } from '../public/explorer.js';

const entries = [
  { title: '清理文本', type: 2, source: '已打开', description: '去除两端空白' },
  { title: '常用工具', type: 11, source: '云端', group: '通用面板', exe: 'common' },
  { title: '/sign', type: 3, source: '本机草稿', group: '个人短语' },
  { title: '文本转换', type: 1, source: '云端', tags: ['翻译'] },
  { title: '文本', type: 1, source: '示例' },
];
test('快速打开优先命中完整名称及前缀，不影响原目录顺序', () => {
  const matches = quickMatches(entries, ' 文本 ');
  assert.deepEqual(matches, [entries[4], entries[3], entries[0], entries[2]]);
  assert.equal(quickMatches(entries, '')[0].title, '清理文本');
});
test('跨类型匹配支持程序名、标签、说明和本机草稿', () => {
  for (const [text, i] of [['COMMON 动作页', 1], ['草稿 /SIGN', 2], ['子程序 空白', 0], ['翻译', 3]]) {
    assert.deepEqual(quickMatches(entries, text), [entries[i]]);
  }
  assert.deepEqual(quickMatches(entries, '无此条目'), []);
});

test('资源管理只列出动作、子程序和动作页，快速打开仍可按类型或内容搜索文本指令', () => {
  assert.deepEqual(explorerTypes, [1, 2, 11]);
  assert.deepEqual(quickMatches(entries, '文本指令'), [entries[2]]);
  assert.deepEqual(quickMatches(entries, '/sign'), [entries[2]]);
});
