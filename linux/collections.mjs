import { asText } from './values.mjs';
import { indexValue } from './expression.mjs';

export function listOperations(get) {
  const list = get('list');
  const type = get('type');
  function position(end = false) {
    const pos = get('pos');
    const index = pos < 0 ? list.length + pos : pos;
    if (index < 0 || index >= list.length + Number(end)) throw new Error('列表序号越界');
    return index;
  }
  let value, index, filterOutItems;
  switch (type) {
    case 'none': break;
    case 'getAt': value = list[position()]; break;
    case 'append': list.push(get('item')); break;
    case 'insertAt': list.splice(position(true), 0, get('item')); break;
    case 'setAt': list[position()] = get('item'); break;
    case 'removeAt': list.splice(position(), 1); break;
    case 'remove': {
      const at = list.indexOf(get('item'));
      if (at !== -1) list.splice(at, 1);
      break;
    }
    case 'removeAllByValue': {
      const item = get('item');
      for (let i = list.length - 1; i >= 0; i--) if (list[i] === item) list.splice(i, 1);
      break;
    }
    case 'removeByMatch': case 'removeByNotMatch': {
      const pattern = get('pattern');
      if (!pattern) throw new Error('正则表达式为空');
      const regex = new RegExp(pattern);
      let n = 0;
      for (const item of list) if (regex.test(asText(item)) !== (type === 'removeByMatch')) list[n++] = item;
      list.length = n;
      break;
    }
    case 'clear': list.length = 0; break;
    case 'reverse': list.reverse(); break;
    case 'sortAsc': case 'sortDesc': case 'sortAscNature': {
      const collator = new Intl.Collator(undefined, { numeric: type === 'sortAscNature' });
      value = list.toSorted(collator.compare);
      if (type === 'sortDesc') value.reverse();
      break;
    }
    case 'sub': {
      const start = position(true);
      value = list.slice(start, start + Math.max(0, get('length')));
      break;
    }
    case 'concat': value = list.concat(get('list2')); break;
    case 'distinct': value = [...new Set(list)]; break;
    case 'indexOf': index = list.indexOf(get('item')); break;
    case 'filterByRegex': case 'filterByContains': case 'filterByStarts': case 'filterByEnds': {
      const pattern = type === 'filterByRegex' ? new RegExp(get('pattern')) : null;
      const term = pattern ? '' : get('item').toLowerCase();
      value = list.filter((entry) => {
        if (pattern) return pattern.test(entry);
        const text = asText(entry).toLowerCase();
        if (type === 'filterByStarts') return text.startsWith(term);
        if (type === 'filterByEnds') return text.endsWith(term);
        return text.includes(term);
      });
      const included = new Set(value);
      filterOutItems = [...new Set(list.filter((entry) => !included.has(entry)))];
      break;
    }
    default: throw new Error('不支持的列表操作 ' + type);
  }
  const length = Array.isArray(value) ? value.length : list.length;
  return { value, length, isEmpty: !length, index, filterOutItems };
}

export function dictOperations(get) {
  const type = get('type');
  if (type === 'queryStringToDict') return { value: Object.fromEntries(new URLSearchParams(get('queryString'))) };
  const dict = get('dict');
  function key() {
    const name = get('key');
    return get('ignoreCase') ? Object.keys(dict).find((k) => k.toLowerCase() === name.toLowerCase()) ?? name : name;
  }
  switch (type) {
    case 'get': {
      const k = key();
      if (Object.hasOwn(dict, k)) return { value: dict[k] };
      if (get('returnEmptyIfKeyNotExist')) return { value: '' };
      throw new Error('词典中不存在键 ' + k);
    }
    case 'set': case 'setOriginValue':
      Object.defineProperty(dict, key(), { value: get('value'), enumerable: true, writable: true, configurable: true });
      break;
    case 'remove': delete dict[key()]; break;
    case 'clear': for (const k of Object.keys(dict)) delete dict[k]; break;
    case 'keyList': return { value: Object.keys(dict) };
    case 'valueList': return { value: Object.values(dict).map(asText) };
    case 'reverse': return { value: Object.fromEntries(Object.entries(dict).map(([k, v]) => [asText(v), k])) };
    case 'dictToQueryString': return { value: new URLSearchParams(dict).toString() };
    case 'dictToQueryStringNoEncode': return { value: Object.entries(dict).map(([k, v]) => k + '=' + asText(v)).join('&') };
    default: throw new Error('不支持的词典操作 ' + type);
  }
}

function select(root, path) {
  const list = path.startsWith('list:');
  const source = path.replace(/^list:/, '').replace(/^\$(?=\.|\[|$)/, '');
  const token = /(?:^|\.)([^.[\]]+)|\[(\d+|\*)\]|\[['"]([^'"]+)['"]\]/y;
  let items = [root], many = list;
  while (token.lastIndex < source.length) {
    const match = token.exec(source);
    if (!match) throw new Error('不支持的 JSON 路径 ' + path);
    if (match[2] === '*') {
      many = true;
      items = items.flatMap((v) => Object.values(v));
    } else {
      const key = match[1] ?? match[3] ?? Number(match[2]);
      items = items.map((v) => indexValue(v, key));
    }
  }
  return many ? items : items[0];
}

export function jsonExtract(get, { outputs }) {
  const data = get('data');
  const rootToken = typeof data === 'string' ? JSON.parse(data) : data;
  const results = { rootToken };
  for (let i = 0; i < 5; i++) {
    if (!outputs.some(({ key }) => key.toLowerCase() === 'v' + i)) continue;
    const path = get('p' + i);
    if (path) results['v' + i] = select(rootToken, path);
  }
  return results;
}
