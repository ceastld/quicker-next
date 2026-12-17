import { record } from '../public/model.js';
import { asText } from './values.mjs';

function delimiter(get) {
  const value = get('csvDelimiter');
  if (value === '\\t') return '\t';
  if (value.length !== 1 || /["\r\n]/.test(value)) throw new Error('CSV 分隔符需要一个字符');
  return value;
}

function readCsv(text, separator) {
  const lines = [];
  let field = '', row = [], quoted = false, closed = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === separator || ch === '\n' || ch === '\r') {
      row.push(field);
      field = '';
      closed = false;
      if (ch !== separator) {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        lines.push(row);
        row = [];
      }
    } else if (closed) throw new Error('CSV 引号后存在多余字符');
    else if (ch === '"' && !field) quoted = true;
    else field += ch;
  }
  if (quoted) throw new Error('CSV 引号未闭合');
  if (field || row.length || closed) lines.push([...row, field]);
  const names = lines.shift();
  if (!names || names.some((n) => !n) || new Set(names).size !== names.length) throw new Error('CSV 表头为空或重复');
  return lines.map((values) => {
    if (values.length !== names.length) throw new Error('CSV 字段数与表头不一致');
    return Object.fromEntries(names.map((key, i) => [key, values[i]]));
  });
}

function csv(rows, columns, sep) {
  function escape(value) {
    const s = asText(value);
    return /["\r\n]/.test(s) || s.includes(sep) ? '"' + s.replaceAll('"', '""') + '"' : s;
  }
  const lines = [columns.map(escape).join(sep)];
  for (const row of rows) lines.push(columns.map((key) => escape(row[key])).join(sep));
  return lines.join('\r\n');
}

function columnList(text, columns) {
  const names = text.split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  for (const name of names) if (!columns.includes(name)) throw new Error('未知列 ' + name);
  return names;
}

// 限定为单列比较，不能把任意筛选文本当作脚本或 SQL 执行。
function filter(text, columns) {
  if (!text.trim()) return () => true;
  const match = /^\s*(?:\[([^\]]+)\]|([\p{L}\d_]+))\s*(<>|!=|<=|>=|=|<|>)\s*('(?:''|[^'])*'|-?\d+(?:\.\d+)?|true|false|null)\s*$/iu.exec(text);
  if (!match) throw new Error('筛选仅支持单列与文本、数值、布尔或 null 的比较');
  const [, bracket, simple, op, literal] = match;
  const key = bracket ?? simple;
  if (!columns.includes(key)) throw new Error('未知列 ' + key);
  const expected = literal.startsWith("'") ? literal.slice(1, -1).replaceAll("''", "'") : JSON.parse(literal.toLowerCase());
  return (row) => {
    const value = Object.hasOwn(row, key) ? row[key] : null;
    const a = typeof expected === 'number' && value != null && value !== '' ? Number(value) : value;
    switch (op) {
      case '=': return a === expected;
      case '!=': case '<>': return a !== expected;
      case '<': return a < expected;
      case '>': return a > expected;
      case '<=': return a <= expected;
      case '>=': return a >= expected;
    }
  };
}

function sortRows(rows, sort, columns) {
  if (!sort.trim()) return;
  const keys = sort.split(',').map((part) => {
    const [, key, order] = /^(.+?)(?:\s+(ASC|DESC))?$/i.exec(part.trim()) ?? [];
    const column = key?.replace(/^\[(.+)\]$/, '$1');
    if (!columns.includes(column)) throw new Error('无效排序列 ' + part);
    return [column, order?.toUpperCase() === 'DESC' ? -1 : 1];
  });
  rows.sort((a, b) => {
    for (const [key, dir] of keys) {
      if (a[key] < b[key]) return -dir;
      if (a[key] > b[key]) return dir;
    }
    return 0;
  });
}

export function tableOperation(get, { outputs }) {
  const table = get('table'), type = get('type');
  const names = () => [...new Set(table.flatMap(Object.keys))];
  let rows = [], affectedRowCount = 0;
  switch (type) {
    case 'importCsv': case 'importJson': {
      const data = get('dataText');
      rows = type === 'importCsv' ? readCsv(data, delimiter(get)) : JSON.parse(data);
      if (!Array.isArray(rows) || !rows.every(record)) throw new Error('表格 JSON 需要对象数组');
      if (get('clearOldRows')) table.length = 0;
      for (const row of rows) table.push(row);
      affectedRowCount = rows.length;
      break;
    }
    case 'addRow':
      rows = [{ ...get('rowData') }];
      table.push(rows[0]);
      affectedRowCount = 1;
      break;
    case 'clear':
      affectedRowCount = table.length;
      table.length = 0;
      break;
    case 'deleteColumns': {
      const columns = names();
      const text = get('deleteColumns').trim();
      if (!text || text === '!') throw new Error('缺少待删除的列名');
      const listed = text === '*' ? columns : columnList(text.replace(/^!/, ''), columns);
      const remove = text.startsWith('!') ? columns.filter((c) => !listed.includes(c)) : listed;
      for (const row of table) for (const key of remove) delete row[key];
      affectedRowCount = table.length;
      break;
    }
    case 'info': case 'select': case 'update': case 'deleteRows': case 'export_text': {
      const columns = names();
      rows = table.filter(filter(get('filterExpression'), columns));
      sortRows(rows, get('sort'), columns);
      affectedRowCount = rows.length;
      if (type === 'update') {
        const data = get('rowData');
        for (const row of rows) Object.defineProperties(row, Object.getOwnPropertyDescriptors(data));
      } else if (type === 'deleteRows') {
        const removed = new Set(rows);
        let index = 0;
        for (const row of table) if (!removed.has(row)) table[index++] = row;
        table.length = index;
      } else if (type === 'export_text') {
        const wanted = get('exportColumns');
        const keys = wanted ? columnList(wanted, columns) : columns;
        const selected = rows.map((row) => Object.fromEntries(keys.map((key) => [key, Object.hasOwn(row, key) ? row[key] : null])));
        return { affectedRowCount, rowCount: table.length, rows: selected, columns: keys, firstRow: selected[0] ?? null,
          jsonExportData: JSON.stringify(selected), csvExportData: csv(selected, keys, delimiter(get)) };
      }
      break;
    }
    default: throw new Error('不支持的表格操作 ' + type);
  }
  const columns = outputs.some(({ key }) => key.toLowerCase() === 'columns') ? names() : undefined;
  return { rows, columns, firstRow: rows[0] ?? null, affectedRowCount, rowCount: table.length };
}

export async function sqlite(get, { signal }) {
  if (get('dbType').toLowerCase() !== 'sqlite') throw new Error('Linux 运行器仅支持 SQLite');
  const connection = get('connectionString').trim();
  const path = /^(?:Data Source|Filename)\s*=\s*([^;]+);?$/i.exec(connection)?.[1] ?? connection;
  if (!path || path.includes(';')) throw new Error('请提供 SQLite 文件路径或 Data Source=路径');
  const sql = get('sql').trim(), operation = get('operationType');
  if (!sql) throw new Error('SQL 不能为空');
  const timeout = get('timeoutSeconds');
  if (timeout < 0 || timeout > 2147483) throw new Error('SQLite 等待超时值无效');
  const { DatabaseSync } = await import('node:sqlite');
  signal.throwIfAborted();
  const db = new DatabaseSync(path, { timeout: timeout * 1000 });
  try {
    const statement = db.prepare(sql);
    const param = get('sqlParam');
    const values = typeof param === 'string' && param ? JSON.parse(param) : param;
    const args = !values ? [] : Array.isArray(values) ? values : [values];
    if (operation === 'Execute') return { rowsAffected: statement.run(...args).changes };
    if (operation === 'ExecuteScalar') return { scalarResult: Object.values(statement.get(...args) ?? {})[0] ?? null };
    if (operation !== 'Query') throw new Error('不支持的 SQLite 操作 ' + operation);
    const listResult = statement.all(...args).map((row) => ({ ...row }));
    return { listResult, rowCount: listResult.length, firstItem: listResult[0] ?? null, dataTableResult: listResult };
  } finally {
    db.close();
  }
}
