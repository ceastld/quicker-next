import { field, rawVariableTypes, string } from './model.js';

// 选择项的显示部分可带图标和末尾提示，写回的值始终使用分隔符右侧原文。
function choiceLabel(text) {
  const title = text.replace(/^\[(?:fa|qk|icon|url|res|previmg):[^\]]+\]/i, '');
  if (!title.endsWith(')') || /(?:s \(x86\)|\(_.\))$/i.test(title)) return title;
  let depth = 1;
  for (let index = title.length - 2; index >= 0; index--) {
    if (title[index] === ')') depth++;
    if (title[index] === '(' && --depth === 0) return title.slice(0, index);
  }
  return title;
}

// 对齐 v2 StringToOperationItems：每行“显示名|值”或单独的值，首行 |= 可指定分隔符。
function selectionItems(text) {
  const choices = [];
  let separator = '|';
  for (const line of string(text).split(/\r\n?|\n/)) {
    if (!line || line.startsWith('////')) continue;
    if (!choices.length && line.startsWith('|=')) {
      separator = line.slice(2);
      if (!separator) return;
      continue;
    }
    const split = line.indexOf(separator);
    if (split === -1) choices.push([line, line]);
    else choices.push([line.slice(split + separator.length), choiceLabel(line.slice(0, split))]);
  }
  if (choices.length) return choices;
}

function variableField(variable, direction, key, param) {
  const { data } = variable;
  const rawType = field(data, 'type') ?? field(data, 'varType') ?? 0;
  const type = Object.hasOwn(rawVariableTypes, rawType) ? rawVariableTypes[rawType][0]
    : Object.values(rawVariableTypes).find(([name]) => name.toLowerCase() === string(rawType).toLowerCase())?.[0];
  const definition = {
    key: param?.key ?? 'var:' + key,
    name: string(field(data, 'paramName')) || key,
    description: variable.description ?? string(field(data, 'desc') ?? field(data, 'description')),
    type: !type || type === 'Specified' ? 'Any' : type,
    param,
  };
  if (direction === 'input') {
    const info = field(data, 'inputParamInfo');
    definition.defaultValue = variable.defaultValue ?? field(data, 'defaultValue') ?? field(data, 'default');
    definition.multiLine = field(info, 'multiLine') === true;
    definition.required = field(info, 'isRequired') === true;
    definition.choices = selectionItems(field(info, 'selectionItems'));
    definition.onlyUseSelect = !!definition.choices && field(info, 'onlyUseSelect') === true;
  }
  return definition;
}

export function parameterFields(step, direction, target) {
  const subprogram = step.key.toLowerCase() === 'sys:subprogram';
  const input = direction === 'input';
  const definitions = step.runner?.[direction + 'Definitions'] ?? [];
  const entries = new Map();
  for (const entry of step[direction + 's'] ?? []) {
    const id = entry.key.toLowerCase();
    if (!entries.has(id)) entries.set(id, entry);
  }
  const result = new Map();
  const addDefinition = (definition) => {
    const id = definition.key.toLowerCase();
    if (subprogram && input && id === 'summary') return;
    if (!result.has(id)) result.set(id, { ...definition, param: entries.get(id) });
  };
  for (const definition of definitions) {
    if (definition.key.toLowerCase() === 'subprogram') addDefinition(definition);
  }

  // 原生 var: 字段优先，简写仍沿用原键。保留静态参数，避免 var:summary 等与内部字段互相覆盖。
  const fixed = new Set(definitions.map(({ key }) => key.toLowerCase()));
  if (subprogram) {
    for (const key of input ? ['subprogram', 'summary', 'skipdebugoutput', 'stopiffail'] : ['issuccess']) fixed.add(key);
  }
  const idOf = (id) => subprogram && !fixed.has(id) && !id.startsWith('var:') ? 'var:' + id : id;
  const findParam = (id) => {
    const native = entries.get(id);
    if (!subprogram || !id.startsWith('var:')) return native;
    const bare = id.slice(4);
    if (fixed.has(bare) || (native && (input || native.variable))) return native;
    return entries.get(bare) ?? native;
  };
  if (subprogram) {
    for (const variable of target?.variables ?? []) {
      if (!field(variable.data, input ? 'isInput' : 'isOutput')) continue;
      const key = string(field(variable.data, 'key') ?? variable.name).trim();
      if (!key) continue;
      const id = 'var:' + key.toLowerCase();
      result.set(id, variableField(variable, direction, key, findParam(id)));
    }
  }
  for (const definition of definitions) addDefinition(definition);
  for (const key of entries.keys()) {
    if (subprogram && input && key === 'summary') continue;
    const id = idOf(key);
    if (result.has(id)) continue;
    const param = findParam(id);
    result.set(id, { key: param.key, name: subprogram ? param.key.replace(/^var:/i, '') : param.key, param });
  }
  return [...result.values()];
}
