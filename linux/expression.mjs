import { asBoolean, asNumber, asText, convert } from './values.mjs';
import { dateParts, formatDate } from './dates.mjs';

// 语法树只捕获常量、变量读取器和明确支持的运算。动作无法通过成员访问取得 JS 函数。
const precedence = new Map([
  ['??', 1], ['||', 2], ['&&', 3], ['==', 4], ['!=', 4],
  ['<', 5], ['<=', 5], ['>', 5], ['>=', 5], ['+', 6], ['-', 6],
  ['*', 7], ['/', 7], ['%', 7],
]);

function binary(op, left, right, read) {
  const a = left(read);
  if (op === '&&') return asBoolean(a) && asBoolean(right(read));
  if (op === '||') return asBoolean(a) || asBoolean(right(read));
  if (op === '??') return a ?? right(read);
  const b = right(read);
  if (op === '==') return a === b;
  if (op === '!=') return a !== b;
  if (op === '+' && (typeof a === 'string' || typeof b === 'string')) return asText(a) + asText(b);
  const x = asNumber(a), y = asNumber(b);
  switch (op) {
    case '<': return x < y;
    case '<=': return x <= y;
    case '>': return x > y;
    case '>=': return x >= y;
    case '+': return asNumber(x + y);
    case '-': return asNumber(x - y);
    case '*': return asNumber(x * y);
    case '/': return asNumber(x / y);
    case '%': return asNumber(x % y);
  }
}

function round(value, digits = 0) {
  if (!Number.isInteger(digits) || digits < 0 || digits > 15) throw new Error('Round 小数位数应为 0 到 15');
  const scale = 10 ** digits;
  const scaled = value * scale;
  if (Math.abs(scaled) >= 2 ** 52) return value;
  const lower = Math.floor(scaled);
  const even = lower % 2 === 0 ? lower : lower + 1;
  return (scaled - lower === 0.5 ? even : Math.round(scaled)) / scale;
}

const statics = new Map([
  ['Math.Abs', Math.abs], ['Math.Min', Math.min], ['Math.Max', Math.max], ['Math.Pow', Math.pow],
  ['Math.Ceiling', Math.ceil], ['Math.Floor', Math.floor], ['Math.Sqrt', Math.sqrt],
  ['Math.Truncate', Math.trunc], ['Math.Round', round],
  ['string.IsNullOrEmpty', (s) => s == null || s === ''],
  ['string.IsNullOrWhiteSpace', (s) => s == null || !asText(s).trim()],
  ['string.Join', (s, list) => list.map(asText).join(s)],
  ['int.Parse', (s) => convert('Integer', s)], ['double.Parse', asNumber],
  ['Convert.ToInt32', (s) => convert('Integer', s)], ['Convert.ToDouble', asNumber],
  ['Convert.ToBoolean', asBoolean], ['Convert.ToString', asText],
]);

export function indexValue(target, key) {
  if (Array.isArray(target) || typeof target === 'string') {
    if (!Number.isSafeInteger(key) || key < 0 || key >= target.length) throw new Error('下标越界');
    return target[key];
  }
  if (target && typeof target === 'object' && Object.hasOwn(target, key)) return target[key];
  throw new Error('未找到键 ' + key);
}

function member(value, name, args) {
  if (value == null) throw new Error('不能读取空值的成员 ' + name);
  if (value instanceof Date) {
    if (name === 'ToString' && args && args.length <= 1) return formatDate(value, args[0]);
    const parts = dateParts(value);
    const key = name[0].toLowerCase() + name.slice(1);
    if (!args && Object.hasOwn(parts, key)) return parts[key];
  }
  if (!args) {
    if (name === 'Length' && (typeof value === 'string' || Array.isArray(value))) return value.length;
    if (name === 'Count' && typeof value === 'object') return Object.keys(value).length;
  } else {
    const arity = {
      Trim: 0, TrimStart: 0, TrimEnd: 0, ToLower: 0, ToUpper: 0, ToLowerInvariant: 0, ToUpperInvariant: 0,
      ToString: 0, Equals: 1, ContainsKey: 1, Contains: 1, IndexOf: 1, StartsWith: 1, EndsWith: 1,
      Replace: 2, Split: 1, Substring: 1,
    };
    if (Object.hasOwn(arity, name) && args.length !== arity[name] && !(name === 'Substring' && args.length === 2)) {
      throw new Error('不支持的参数个数 ' + name);
    }
    if (name === 'ToString' && !args.length) return asText(value);
    if (name === 'Equals') return value === args[0];
    if (name === 'ContainsKey' && typeof value === 'object') return Object.hasOwn(value, args[0]);
    if (typeof value === 'string' || Array.isArray(value)) {
      if (name === 'Contains') return value.includes(args[0]);
      if (name === 'IndexOf') return value.indexOf(args[0]);
    }
    if (typeof value === 'string') {
      const [first, second] = args;
      switch (name) {
        case 'Trim': return value.trim();
        case 'TrimStart': return value.trimStart();
        case 'TrimEnd': return value.trimEnd();
        case 'ToLower': case 'ToLowerInvariant': return value.toLowerCase();
        case 'ToUpper': case 'ToUpperInvariant': return value.toUpperCase();
        case 'StartsWith': return value.startsWith(first);
        case 'EndsWith': return value.endsWith(first);
        case 'Replace': return value.replaceAll(first, () => asText(second));
        case 'Split': return value.split(first);
        case 'Substring':
          if (!Number.isInteger(first) || first < 0 || first > value.length ||
              (args.length > 1 && (!Number.isInteger(second) || second < 0 || first + second > value.length))) {
            throw new Error('Substring 范围无效');
          }
          return value.slice(first, second == null ? undefined : first + second);
      }
    }
  }
  throw new Error('不支持的成员 ' + name);
}

export function unescapeText(text) {
  return text.replace(/\\(u[\da-fA-F]{4}|[\\'"nrtbf0])/g, (_, c) => c.startsWith('u')
    ? String.fromCharCode(parseInt(c.slice(1), 16))
    : ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', 0: '\0' })[c] ?? c);
}

export function compileExpression(source) {
  const lex = /\s*(\{[^{}\r\n]+\}|@"(?:""|[^"])*"|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?|[A-Za-z_]\w*|==|!=|>=|<=|&&|\|\||\?\?|\?\.|[()[\].,?:+\-*/%<>!])/y;
  source = source.trim();
  let token, offset = 0;
  function invalid() {
    throw new Error('表达式第 ' + (offset + 1) + ' 个字符附近有不支持的语法');
  }
  function next() {
    const previous = token;
    offset = lex.lastIndex;
    token = offset === source.length ? '' : lex.exec(source)?.[1] ?? invalid();
    return previous;
  }
  function take(s) {
    if (token !== s) return false;
    next();
    return true;
  }
  function expect(s) {
    if (!take(s)) invalid();
  }
  function argumentsList() {
    expect('(');
    const args = [];
    if (!take(')')) {
      do { args.push(expression()); } while (take(','));
      expect(')');
    }
    return (read) => args.map((evaluate) => evaluate(read));
  }
  function primary() {
    const s = next();
    if (s === '(') {
      const inner = expression();
      expect(')');
      return inner;
    }
    if (s === '!' || s === '-' || s === '+') {
      const inner = expression(8);
      return (read) => s === '!' ? !asBoolean(inner(read)) : asNumber(inner(read)) * (s === '-' ? -1 : 1);
    }
    if (s.startsWith('{')) return (read) => read(s.slice(1, -1));
    if (s.startsWith('@"')) return () => s.slice(2, -1).replaceAll('""', '"');
    if (/^['"]/.test(s)) return () => unescapeText(s.slice(1, -1));
    if (/^[\d.]/.test(s) && s !== '.') return () => asNumber(s);
    if (s === 'true' || s === 'false' || s === 'null') return () => JSON.parse(s);
    if (!s || !take('.')) invalid();
    const key = (s === 'String' ? 'string' : s) + '.' + next();
    if (key === 'string.Empty') return () => '';
    if (key === 'Math.PI') return () => Math.PI;
    const fn = statics.get(key);
    if (!fn) throw new Error('不支持的函数 ' + key);
    const args = argumentsList();
    return (read) => {
      const values = args(read);
      if (values.length !== fn.length && !(key === 'Math.Round' && values.length === 2)) {
        throw new Error('不支持的参数个数 ' + key);
      }
      return s === 'Math' ? asNumber(fn(...values.map(asNumber))) : fn(...values);
    };
  }
  function expression(min = 0) {
    let result = primary();
    while (token === '.' || token === '?.' || token === '[') {
      const prev = result;
      if (take('[')) {
        const index = expression();
        expect(']');
        result = (read) => indexValue(prev(read), index(read));
      } else {
        const optional = next() === '?.';
        const name = next();
        if (!/^[a-z_]\w*$/i.test(name)) invalid();
        const args = token === '(' ? argumentsList() : null;
        result = (read) => {
          const value = prev(read);
          return optional && value == null ? null : member(value, name, args?.(read));
        };
      }
    }
    while (precedence.get(token) >= min) {
      const op = next();
      const left = result;
      const right = expression(precedence.get(op) + (op === '??' ? 0 : 1));
      result = (read) => binary(op, left, right, read);
    }
    if (!min && take('?')) {
      const condition = result, yes = expression();
      expect(':');
      const no = expression();
      result = (read) => asBoolean(condition(read)) ? yes(read) : no(read);
    }
    return result;
  }
  next();
  const evaluate = expression();
  if (token) invalid();
  return evaluate;
}

export function compileValue(value) {
  if (typeof value === 'string' && value.startsWith('$=')) return compileExpression(value.slice(2));
  if (typeof value === 'string' && value.startsWith('$$')) {
    return (read) => value.slice(2).replace(/\{\{|\}\}|\{([^{}\r\n]+)\}/g,
      (part, name) => name ? asText(read(name)) : part[0]);
  }
  return () => typeof value === 'object' ? structuredClone(value) : value;
}
