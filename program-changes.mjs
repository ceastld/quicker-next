import { isDeepStrictEqual as equal } from 'node:util';
import { field, text } from './quicker.mjs';

function keys(a, b) {
  return [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].filter((k) => !equal(a?.[k], b?.[k]));
}

function stepCount(steps) {
  let n = 0;
  const pending = [steps];
  while (pending.length) {
    const list = pending.pop();
    if (!Array.isArray(list)) continue;
    n += list.length;
    for (const step of list) pending.push(field(step, 'ifSteps'), field(step, 'elseSteps'));
  }
  return n;
}

function variableMap(list) {
  if (list != null && !Array.isArray(list)) return null;
  const entries = new Map();
  for (const variable of list ?? []) {
    const key = field(variable, 'key');
    if (!text(key) || entries.has(key)) return null;
    entries.set(key, variable);
  }
  return entries;
}

// 预览可能进入构建日志。只有明确的数字版本字段可以展示原值，其他变量只显示键。
function versions(key, old, next) {
  if (!['rust_version', 'package_version', 'rust_launcher_version'].includes(key)) return {};
  const beforeVersion = field(old, 'defaultValue'), afterVersion = field(next, 'defaultValue');
  const valid = (v) => typeof v === 'string' && /^\d{1,10}(\.\d{1,10}){2,3}$/.test(v);
  return valid(beforeVersion) && valid(afterVersion) && beforeVersion !== afterVersion ? { beforeVersion, afterVersion } : {};
}

export function programChanges(before, after, action) {
  const details = [];
  let omitted = 0;
  const add = (entry) => {
    if (details.length === 32) omitted++;
    else details.push(entry);
  };
  function variables(a, b, scope) {
    const old = variableMap(a), next = variableMap(b);
    if (!old || !next) return add({ kind: 'field', scope, field: 'variables' });
    for (const key of new Set([...old.keys(), ...next.keys()])) {
      if (equal(old.get(key), next.get(key))) continue;
      const operation = !old.has(key) ? 'added' : !next.has(key) ? 'removed' : 'modified';
      add({ kind: 'variable', scope, key: key.slice(0, 100), operation, ...versions(key, old.get(key), next.get(key)) });
    }
    if (old.size === next.size && [...old.keys()].every((key) => next.has(key)) && !equal([...old.keys()], [...next.keys()])) {
      add({ kind: 'field', scope, field: 'variables' });
    }
  }
  function visit(a, b, scope = '') {
    for (const k of keys(a, b)) {
      const name = k.toLowerCase();
      const from = a?.[k], to = b?.[k];
      if (name === 'lastedittimeutc' || name === 'metadata') continue;
      if (name === 'operationpayload') visit(from, to, scope);
      else if (name === 'variables' && Array.isArray(to)) variables(from, to, scope);
      else if (name === 'steps' && Array.isArray(to)) {
        add({ kind: 'steps', scope, before: stepCount(from), after: stepCount(to) });
      } else if (name === 'subprograms' && Array.isArray(to)) {
        to.forEach((child, i) => {
          if (equal(from[i], child)) return;
          const label = text(field(child, 'name'), 80) || '#' + (i + 1);
          visit(from[i], child, (scope ? scope + ' / ' + label : label).slice(-160));
        });
      } else if (action && ['presentation', 'options', 'settings', 'association'].includes(name) && to) {
        for (const prop of keys(from, to)) add({ kind: 'field', scope, field: (k + '.' + prop).slice(0, 120) });
      } else add({ kind: 'field', scope, field: k.slice(0, 120) });
    }
  }
  visit(before, after);
  return { details, omitted };
}
