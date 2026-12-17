// 位置沿用 textarea 的 UTF-16 偏移。光标之后可能紧接中文正文，不向后猜测词尾。
export function mentionAt(text, start, end = start) {
  if (!Number.isInteger(start) || start !== end || start < 1 || start > text.length) return null;
  const left = text.slice(0, start);
  const at = Math.max(left.lastIndexOf('@'), left.lastIndexOf('＠'));
  if (at < 0) return null;
  const query = left.slice(at + 1);
  if (!/^[\p{L}\p{M}\p{N}_.+-]*$/u.test(query)) return null;
  const before = left.slice(0, at);
  // 中文可以直接邻接 @。排除邮箱、转义、连续标记和链接中的用户名。
  if (/[\p{Script=Latin}\p{N}_@＠.%+\x60/\\-]$/u.test(before)
      || /(?::\/\/|www\.|mailto:)[^\s，。！？]*$/i.test(before)) return null;
  return { start: at, end, query };
}

export function replaceMention(text, mention, replacement = '') {
  let before = text.slice(0, mention.start);
  let after = text.slice(mention.end);
  if (!replacement) {
    after = after.replace(/^[ \t]+/, '');
    if (!after || /^[\r\n，。！？、,.;:!?]/.test(after)) before = before.replace(/[ \t]+$/, '');
  }
  return { text: before + replacement + after, caret: before.length + replacement.length };
}

const fold = (value = '') => value.normalize('NFKC').trim().toLowerCase();

export function matchMentions(items, query, limit = 8) {
  if (limit <= 0) return [];
  const search = fold(query);
  if (!search) return items.slice(0, limit);
  // 同一匹配等级保留上层的最近使用顺序，不修改目录或复制条目。
  const ranks = [[], [], [], [], []];
  for (const item of items) {
    const label = fold(item.label);
    const rank = label === search ? 0 : label.startsWith(search) ? 1 : label.includes(search) ? 2
      : fold(item.keywords).includes(search) ? 3 : fold(item.detail).includes(search) ? 4 : -1;
    if (rank >= 0 && ranks[rank].length < limit) ranks[rank].push(item);
    if (ranks[0].length >= limit) break;
  }
  return ranks.flat().slice(0, limit);
}
