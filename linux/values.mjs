import { rawVariableTypes, record } from '../public/model.js';
import { dateValue, formatDate } from './dates.mjs';

export function asText(value) {
  if (value == null) return '';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (value instanceof Date) return formatDate(value);
  if (Array.isArray(value)) return value.map(asText).join('\r\n');
  return record(value) ? JSON.stringify(value) : String(value);
}

export function asNumber(value) {
  if (!['number', 'string'].includes(typeof value) || !Number.isFinite(Number(value))) {
    throw new Error('需要有限数值');
  }
  return Number(value);
}

export function asBoolean(value) {
  if (typeof value === 'boolean') return value;
  const text = String(value ?? '').toLowerCase().trim();
  if (text === 'true' || text === '1') return true;
  if (text === 'false' || text === '0' || text === '') return false;
  throw new Error('需要布尔值');
}

export function convert(type, value) {
  const name = Object.hasOwn(rawVariableTypes, type) ? rawVariableTypes[type][0] : String(type);
  switch (name.toLowerCase()) {
    case 'text': case 'enum': return asText(value);
    case 'boolean': return asBoolean(value);
    case 'number': return asNumber(value ?? 0);
    case 'datetime': return value == null || value === '' ? null : dateValue(value);
    case 'table': {
      if (value == null || value === '') return [];
      const rows = typeof value === 'string' ? JSON.parse(value) : value;
      if (!Array.isArray(rows) || !rows.every(record)) throw new Error('表格需要对象数组');
      return rows;
    }
    case 'integer': {
      const number = asNumber(value ?? 0);
      if (!Number.isSafeInteger(number)) throw new Error('整数超出安全范围或包含小数');
      return number;
    }
    case 'list':
      if (Array.isArray(value)) return value;
      if (value == null || value === '') return [];
      if (typeof value === 'string') {
        if (!value.trimStart().startsWith('[')) return value.split(/\r\n?|\n/);
        const list = JSON.parse(value);
        if (Array.isArray(list)) return list;
      }
      throw new Error('需要列表');
    case 'dict': {
      if (value == null || value === '') return {};
      const dict = typeof value === 'string' ? JSON.parse(value) : value;
      if (record(dict)) return dict;
      throw new Error('需要词典');
    }
    case 'object': case 'any': return value ?? null;
    default: throw new Error('尚不支持变量类型 ' + type);
  }
}
