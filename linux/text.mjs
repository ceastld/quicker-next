import { createHash } from 'node:crypto';
import { asText } from './values.mjs';
import { unescapeText } from './expression.mjs';

function escapePattern(s) {
  return s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
}

function flags(get) {
  return 'g' + (get('ignoreCase') ? 'i' : '') + (get('singleLine') ? 's' : '') + (get('multiLine') ? 'm' : '');
}

export function regexExtract(get) {
  if (get('rightToLeft')) throw new Error('暂不支持从右向左正则匹配');
  const regex = new RegExp(get('pattern'), flags(get));
  const group = get('getGroup');
  const input = get('data');
  const rows = group === '1' ? [regex.exec(input)] : [...input.matchAll(regex)];
  if (!rows[0]) throw new Error('没有匹配项');
  const matches = group === '1' ? rows[0].slice(1).map(asText) : rows.map((row) => row[0]);
  const result = { matches };
  for (let i = 1; i <= 5; i++) {
    result['match' + i] = group === '2' ? rows.map((row) => row[i] ?? '') : matches[i - 1] ?? '';
  }
  return result;
}

export function replaceText(get) {
  const pairs = get('type') === 'batch'
    ? get('batchReplaceData').split(/\r?\n/).filter(Boolean).map((line) => {
      const separator = line.includes('|||') ? '|||' : '|';
      const at = line.indexOf(separator);
      if (at < 1) throw new Error('批量替换需要用 | 或 ||| 分隔');
      return [line.slice(0, at), line.slice(at + separator.length)];
    }) : [[get('old'), get('new')]];
  let output = get('input');
  for (const [before, after] of pairs) {
    if (!before) throw new Error('查找内容不能为空');
    const pattern = get('escapeOld') ? unescapeText(before) : before;
    const replacement = get('replaceEscapes') ? unescapeText(after) : after;
    const regex = get('useRegex');
    output = output.replace(new RegExp(regex ? pattern : escapePattern(pattern), flags(get)),
      regex ? replacement : () => replacement);
  }
  return { output };
}

export function splitString(get) {
  const data = get('data');
  if (!data) return { output: [] };
  const raw = get('separator');
  const parts = get('multiSeparator') ? raw.split(/\r\n?|\n/).filter(Boolean) : [raw];
  const separators = get('escapeSeparator') ? parts.map(unescapeText) : parts;
  const output = separators.length && separators[0] ? data.split(new RegExp(separators.map(escapePattern).join('|'))) : [data];
  return { output: get('removeEmpty') ? output.filter(Boolean) : output };
}

export function joinList(get) {
  const separator = get('separator');
  return { output: get('list').map(asText).join(get('escapeSeparator') ? unescapeText(separator) : separator) };
}

export function stringProcess(get) {
  const text = get('data'), method = get('method');
  switch (method) {
    case 'trim': return text.trim();
    case 'trimStart': return text.trimStart();
    case 'trimEnd': return text.trimEnd();
    case 'toUpper': return text.toUpperCase();
    case 'toLower': return text.toLowerCase();
    case 'reverse': return [...text].reverse().join('');
    case 'removeEmptyLine': return text.split(/\r\n?|\n/).filter((s) => s.trim()).join('\r\n');
    case 'reverseLines': return text.split(/\r\n?|\n/).reverse().join('\r\n');
    case 'removeZeroWidthChars': return text.replace(/[\u200B-\u200D\uFEFF]/g, '');
    case 'urlEncode': return encodeURIComponent(text);
    case 'urlDecode': return decodeURIComponent(text.replaceAll('+', ' '));
    case 'base64Encode': return Buffer.from(text).toString('base64');
    case 'base64Decode': return Buffer.from(text, 'base64').toString();
    case 'formatJson': return JSON.stringify(JSON.parse(text), null, 2);
    case 'escapeJson': return JSON.stringify(text).slice(1, -1);
    case 'md5': case 'sha256Hash': case 'sha1Hash':
      return createHash(method.replace('Hash', '')).update(text).digest('hex');
    case 'append': return text + get('value');
    case 'padLeft': return text.padStart(get('totalWidth'), get('paddingChar'));
    case 'padRight': return text.padEnd(get('totalWidth'), get('paddingChar'));
    case 'insert': case 'substring': case 'remove': {
      const offset = get('start');
      const start = offset < 0 ? text.length + offset : offset;
      if (start < 0 || start > text.length) throw new Error('开始位置越界');
      if (method === 'insert') return text.slice(0, start) + get('value') + text.slice(start);
      const length = get('length');
      const end = length > 0 ? start + length : text.length + length;
      return method === 'substring' ? text.slice(start, end) : text.slice(0, start) + text.slice(end);
    }
    default: throw new Error('不支持的文本处理方式 ' + method);
  }
}

export function formatString(get) {
  const output = get('formatString').replace(/\{\{|\}\}|\{(\d+)\}/g, (part, n) => {
    if (n == null) return part[0];
    if (n > 4) throw new Error('格式化序号超过 4');
    return asText(get('p' + n));
  });
  return { output };
}
