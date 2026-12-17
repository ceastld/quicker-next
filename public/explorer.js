import { t, sourceLabel } from './i18n.js';
import { kinds, pageTitle } from './model.js';

// 这里只限制侧栏分类。快速打开和直达链接仍然支持文本指令。
export const explorerTypes = Object.freeze([1, 2, 11]);

export function displayGroup(item) {
  if (item.type === 11 && item.exe === '_global') return t('全局面板');
  if (item.type === 11 && item.exe === 'common') return t('通用面板');
  return item.group;
}

// 只检索当前账号的本机草稿、已打开文档与同步目录，选中结果前不读取云端正文。
export function quickMatches(entries, query) {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return entries;
  const words = normalized.split(/\s+/);
  const scores = [[], [], [], []];
  for (const entry of entries) {
    const name = entry.title.toLowerCase();
    if (name === normalized) scores[0].push(entry);
    else if (name.startsWith(normalized)) scores[1].push(entry);
    else if (words.every((word) => name.includes(word))) scores[2].push(entry);
    else {
      const kind = kinds[entry.type]?.name || '';
      const page = entry.type === 11 ? pageTitle(entry.title) : '';
      const text = [name, entry.source, sourceLabel(entry.source || ''), kind, sourceLabel(kind),
        page, sourceLabel(page), entry.group, displayGroup(entry), entry.exe, entry.id, entry.description, entry.locations,
        ...(entry.tags ?? [])].join(' ').toLowerCase();
      if (words.every((word) => text.includes(word))) scores[3].push(entry);
    }
  }
  return scores.flat();
}
