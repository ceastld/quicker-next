const dayMs = 86400000;
const pad = (n, digits = 2) => String(n).padStart(digits, '0');
const tokens = /yyyy|yy|MM|dd|HH|hh|mm|ss|fff|M|d|H|h|m|s|tt|'[^']*'|"[^"]*"|\\.|./gu;
const literal = (s) => s.startsWith('\\') ? s.slice(1) : /^['"]/.test(s) ? s.slice(1, -1) : s;

function valid(date) {
  if (!Number.isFinite(date.getTime())) throw new Error('日期时间无效');
  return date;
}

export function dateValue(value, utc = false, format = '') {
  if (value instanceof Date) return valid(new Date(value));
  const text = String(value ?? '').trim();
  if (!text) throw new Error('日期时间为空');
  if (!format && /(?:Z|[+-]\d\d:?\d\d)$/i.test(text)) return valid(new Date(text));
  if (!format) {
    const iso = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})(?:[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d{1,7}))?)?)?$/.exec(text);
    if (!iso) throw new Error('日期应使用 ISO 格式，或提供 inputFormat');
    return fromParts(+iso[1], +iso[3], +iso[4], +iso[5] || 0, +iso[6] || 0, +iso[7] || 0,
      Number((iso[8] ?? '').padEnd(3, '0').slice(0, 3)), utc);
  }
  const keys = [];
  const pattern = format.replace(tokens, (token) => {
    if (/^(yyyy|MM?|dd?|HH?|mm?|ss?|fff)$/.test(token)) {
      keys.push(token[0]);
      return token.length === 1 ? '(\\d{1,2})' : '(\\d{' + token.length + '})';
    }
    return literal(token).replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  });
  const match = new RegExp('^' + pattern + '$').exec(text);
  if (!match || !keys.includes('y')) throw new Error('时间文本与 inputFormat 不符或缺少年份');
  const { y, M = 1, d = 1, H = 0, m = 0, s = 0, f = 0 } =
    Object.fromEntries(keys.map((key, i) => [key, Number(match[i + 1])]));
  return fromParts(y, M, d, H, m, s, f, utc);
}

function fromParts(year, month, day, hour, minute, second, ms, utc) {
  const date = new Date(0);
  if (utc) {
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(hour, minute, second, ms);
  } else {
    date.setFullYear(year, month - 1, day);
    date.setHours(hour, minute, second, ms);
  }
  const parts = dateParts(date, utc);
  if (parts.year !== year || parts.month !== month || parts.day !== day || parts.hour !== hour ||
      parts.minute !== minute || parts.second !== second) throw new Error('日期时间超出范围');
  return date;
}

export function dateParts(date, utc = false) {
  const year = utc ? date.getUTCFullYear() : date.getFullYear();
  const month = (utc ? date.getUTCMonth() : date.getMonth()) + 1;
  const day = utc ? date.getUTCDate() : date.getDate();
  const hour = utc ? date.getUTCHours() : date.getHours();
  const minute = utc ? date.getUTCMinutes() : date.getMinutes();
  const second = utc ? date.getUTCSeconds() : date.getSeconds();
  const dayOfWeek = utc ? date.getUTCDay() : date.getDay();
  const dayOfYear = 1 + (Date.UTC(year, month - 1, day) - Date.UTC(year, 0, 1)) / dayMs;
  return { year, month, day, hour, minute, second, dayOfWeek, dayOfYear };
}

export function formatDate(date, format = 'yyyy-MM-dd HH:mm:ss', utc = false) {
  const { year, month, day, hour, minute, second } = dateParts(date, utc);
  const values = { yyyy: pad(year, 4), yy: pad(year % 100), MM: pad(month), M: month, dd: pad(day), d: day,
    HH: pad(hour), H: hour, hh: pad(hour % 12 || 12), h: hour % 12 || 12, mm: pad(minute), m: minute,
    ss: pad(second), s: second, fff: pad(date.getMilliseconds(), 3), tt: hour < 12 ? 'AM' : 'PM' };
  return format.replace(tokens, (token) => values[token] ?? literal(token));
}

// 在原日号超过目标月末时取月末。直接 setMonth(1) 会把 1 月 31 日推到 3 月。
function addMonths(date, offset, utc) {
  if (!Number.isInteger(offset)) throw new Error('年份和月份增量必须为整数');
  if (!offset) return date;
  const { day, year, month, hour, minute, second } = dateParts(date, utc);
  const end = valid(new Date(Date.UTC(year, month + offset, 0)));
  return fromParts(end.getUTCFullYear(), end.getUTCMonth() + 1, Math.min(day, end.getUTCDate()),
    hour, minute, second, date.getMilliseconds(), utc);
}

function addDuration(date, get, utc) {
  const days = get('addDays');
  if (utc) date.setUTCDate(date.getUTCDate() + Math.trunc(days));
  else date.setDate(date.getDate() + Math.trunc(days));
  const seconds = ((days % 1 * 24 + get('addHours')) * 60 + get('addMinutes')) * 60 + get('addSeconds');
  return valid(new Date(date.getTime() + Math.round(seconds * 1000)));
}

export function currentTime(get) {
  const utc = get('useUtc');
  let date;
  switch (get('source')) {
    case 'currTime': date = new Date(); break;
    case 'fromString': date = dateValue(get('timeStr'), utc, get('inputFormat')); break;
    case 'fromVar': date = dateValue(get('timeVar')); break;
    case 'fromUnixTimeStamp': case 'Source_UnixTimeStampMs': {
      const input = get('timeStampStr').trim();
      if (!/^-?\d+(?:\.\d+)?$/.test(input)) throw new Error('Unix 时间戳无效');
      date = valid(new Date(Number(input) * (get('source') === 'fromUnixTimeStamp' ? 1000 : 1)));
      break;
    }
    default: throw new Error('不支持的时间来源 ' + get('source'));
  }
  const output = addMonths(addDuration(date, get, utc), get('addMonths'), utc);
  return { output, strValue: formatDate(output, get('format'), utc), timeStamp: Math.trunc(output.getTime() / 1000),
    timeStampMs: output.getTime(), ...dateParts(output, utc) };
}

export function computeTime(get) {
  const date = dateValue(get('time1'));
  switch (get('type')) {
    case 'getdate':
      date.setHours(0, 0, 0, 0);
      return { resultTime: date };
    case 'endtime': {
      const start = addMonths(addMonths(date, get('addYears') * 12, false), get('addMonths'), false);
      return { resultTime: addDuration(start, get, false) };
    }
    case 'timespan': {
      const diff = get('time2').getTime() - date.getTime(), abs = Math.abs(diff);
      const d = Math.floor(abs / dayMs), h = Math.floor(abs / 3600000) % 24;
      const m = Math.floor(abs / 60000) % 60, s = Math.floor(abs / 1000) % 60;
      const parts = { d, dd: pad(d), h, hh: pad(h), m, mm: pad(m), s, ss: pad(s), fff: pad(abs % 1000, 3) };
      const textValue = get('formatString').replace(tokens, (token) => parts[token] ?? literal(token));
      return { totalDays: diff / dayMs, totalHours: diff / 3600000, totalMinutes: diff / 60000,
        totalSeconds: diff / 1000, textValue };
    }
    default: throw new Error('不支持的时间计算方式 ' + get('type') + '，输出时可用 getcurrenttime.useUtc 指定时区');
  }
}
