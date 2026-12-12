import { t } from './i18n.js';
import { array, field, flattenSteps, makeViewer, record, resolveStepTarget, slotId, stepBranches, string } from './model.js';

export { stepBranches as branches };

export function readJson(source) {
  try {
    return JSON.parse(source.replace(/^\uFEFF/, ''), (_key, value, context) => {
      if (typeof value === 'number' && !Number.isSafeInteger(value) && !String(value).includes('.')) {
        if (!context?.source || !JSON.rawJSON) throw new Error(t('请使用支持无损 JSON 的新版浏览器。'));
        return JSON.rawJSON(context.source);
      }
      return value;
    });
  } catch (error) {
    if (error instanceof SyntaxError) throw new SyntaxError(t('JSON 格式无效，请检查引号、逗号和括号。'));
    throw error;
  }
}

function keyOf(object, name) {
  if (Object.hasOwn(object, name)) return name;
  const lower = name.toLowerCase();
  return Object.keys(object).find((key) => key.toLowerCase() === lower);
}

export function put(object, name, value) {
  const key = keyOf(object, name) ?? name;
  if (value === undefined) delete object[key];
  else Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });
}

export function list(object, name) {
  const items = field(object, name);
  if (Array.isArray(items)) return items;
  if (items != null) throw new Error(t('原数据中的 {0} 不是列表。', name));
  const result = [];
  put(object, name, result);
  return result;
}

function objectField(object, name) {
  const existing = field(object, name);
  if (record(existing)) return existing;
  if (existing != null) throw new Error(t('原数据中的 {0} 无法编辑。', name));
  const result = {};
  put(object, name, result);
  return result;
}

export function inferType(root) {
  if (field(root, 'actionRecords') !== undefined) return 11;
  if (field(root, 'operation') != null && field(root, 'cmdText') !== undefined) return 3;
  if (field(root, 'operationType') || field(root, 'presentation')) return 1;
  if (['steps', 'variables', 'subPrograms'].some((key) => Array.isArray(field(root, key)))) return 2;
  throw new Error(t('请选择 Quicker 动作、子程序、动作页或文本指令的 JSON 文件。'));
}

// 部分旧条目把操作、载荷或 Data 作为 JSON 字符串嵌入。保存时保留原来的封装。
export function openDocument(source, item, catalog) {
  const root = readJson(source);
  if (!record(root)) throw new Error(t('条目正文需要是 JSON 对象。'));
  const wrapped = new WeakMap();
  function expand(parent, name) {
    const raw = field(parent, name);
    if (typeof raw !== 'string' || !raw.trimStart().startsWith('{')) return raw;
    let value;
    try { value = readJson(raw); } catch { return raw; }
    wrapped.set(value, { raw, baseline: JSON.stringify(value) });
    put(parent, name, value);
    return value;
  }
  function encode(key, value) {
    if (key && wrapped.has(value)) {
      const { raw, baseline } = wrapped.get(value);
      const text = JSON.stringify(value, encode);
      return text === baseline ? raw : text;
    }
    return value;
  }
  const type = item?.type ?? inferType(root);
  const operation = type === 3 ? expand(root, 'operation') : root;
  const payload = expand(operation, 'operationPayload');
  if (type !== 2 && type !== 11) {
    for (const holder of [operation, payload]) {
      if (typeof field(holder, 'data') === 'string' && /"(steps|variables|subPrograms)"/i.test(field(holder, 'data'))) {
        expand(holder, 'data');
      }
    }
  }
  const actionType = string(field(operation, 'operationType')).toLowerCase();
  const composite = type === 2 || actionType === 'xaction' || actionType === 'xsubprogram'
    || (!actionType && Array.isArray(field(root, 'steps')));
  const summary = item ?? { type, title: '', id: field(root, 'id') };
  const model = (activeCatalog = catalog) => makeViewer(summary, root, activeCatalog);
  const view = model();
  if (type === 11) {
    const records = field(root, 'actionRecords');
    if (records != null && (!Array.isArray(records) || records.length > 10000
        || records.some((id) => id != null && typeof id !== 'string'))) {
      throw new Error(t('动作页的位置数据异常或超过网页编辑上限，请查看云端详情。'));
    }
  }
  if (view.truncated) throw new Error(t('当前流程超过设计器的完整编辑上限，请下载原始 JSON。'));
  if (composite && (!record(view.scopes[0].data) || (payload != null && !record(payload)))) {
    throw new Error(t('无法解析此动作的组合步骤。'));
  }
  if (view.scopes?.some((scope) => field(scope.data, 'isProtected'))) {
    throw new Error(t('受保护的子程序仅支持查看。'));
  }
  return { root, type, operation, get payload() { return field(operation, 'operationPayload'); },
    composite, model, item, serialize: () => JSON.stringify(root, encode) };
}

export function newPage() {
  return { ExeFile: 'common', ActionArrangeType: 0, ActionRecords: Array(16).fill(null), ListOrder: 0 };
}

// 跟随排列按可见顺序编辑，固定排列保留原有空位及未同步的动作 ID。
export function editPageSlots(model, target, { from, id }) {
  if (model.alias) throw new Error(t('请转到被引用的动作页进行编辑。'));
  const slots = [...model.slots];
  if (![target, from ?? 0].every((n) => Number.isInteger(n) && n >= 0 && n < 10000)) {
    throw new Error(t('无效的位置。'));
  }
  if (from != null && !slotId(slots[from])) throw new Error(t('请选择已有动作的位置。'));
  if (!model.positioned) target = Math.min(target, slots.length);
  if (from === target || (from == null && slotId(slots[target]) === slotId(id))) return target;
  while (slots.length <= target) slots.push(null);
  if (from != null) [slots[from], slots[target]] = [slots[target], slots[from]];
  else slots[target] = id || null;
  if (!model.positioned) {
    const compact = slots.filter(slotId);
    put(model.root, 'actionRecords', compact);
    return Math.min(target, Math.max(0, compact.length - 1));
  }
  put(model.root, 'actionRecords', slots);
  return target;
}

export function newCommand() {
  return { Id: crypto.randomUUID(), CmdText: t('新指令'), Title: '', TriggerKey: null,
    Operation: { OperationType: 'Input.SendText', OperationPayload: { PayloadType: 'Input.SendText', Content: '', Method: 'paste' } } };
}

export function newProgram(name = t('新子程序')) {
  return { id: crypto.randomUUID(), name, icon: 'fa:Solid_Cubes:#8061cc', description: '',
    summaryExpression: '$$', variables: [], steps: [], subPrograms: [] };
}

export function newAction(example = false) {
  const payload = { payloadType: 'xAction', limitSingleInstance: true, variables: [], steps: [], subPrograms: [] };
  const action = {
    id: crypto.randomUUID(), operationType: 'xAction',
    presentation: { title: example ? t('整理选中文本') : t('新组合动作'), icon: 'fa:Solid_Bolt:#d78c17', description: '' },
    operationPayload: payload,
  };
  if (!example) return action;
  action.presentation.description = t('清理选中文本两端的空格，将结果写入剪贴板。');
  const sub = newProgram(t('清理文本'));
  sub.icon = 'fa:Solid_Eraser:#8161ca';
  sub.variables.push({ key: '原文', type: 0, isInput: true }, { key: '结果', type: 0, isOutput: true });
  sub.steps.push({ stepRunnerKey: 'sys:assign', inputParams: { input: { value: '$={原文}.Trim()' } },
    outputParams: { output: '结果' } });
  payload.subPrograms.push(sub);
  payload.variables.push({ key: '选中文本', type: 0, desc: t('来自当前窗口') }, { key: '结果', type: 0 });
  payload.steps.push(
    { stepRunnerKey: 'sys:getselectedtext', inputParams: { stopIfFail: { value: 'false' } }, outputParams: { output: '选中文本' } },
    { stepRunnerKey: 'sys:if', inputParams: { condition: { value: '$=!string.IsNullOrWhiteSpace({选中文本})' } },
      ifSteps: [
        { stepRunnerKey: 'sys:subprogram', inputParams: { subProgram: { value: sub.id }, 原文: { varKey: '选中文本' } },
          outputParams: { 结果: '结果' } },
        { stepRunnerKey: 'sys:writeclipboard', inputParams: { input: { varKey: '结果' } } },
      ],
      elseSteps: [{ stepRunnerKey: 'sys:notify', inputParams: { type: { value: 'Info' }, msg: { value: t('请先选中一段文本') } } }],
    });
  return action;
}

export function newStep(key, runner) {
  const step = { stepRunnerKey: key, inputParams: {}, outputParams: {} };
  for (const input of runner?.inputDefinitions ?? []) {
    if (input.required && input.defaultValue !== undefined && input.defaultValue !== '') {
      put(step.inputParams, input.key, { value: input.defaultValue });
    }
  }
  for (const [branch] of stepBranches({ key, runner })) step[branch] = [];
  return step;
}

export function moveStep(from, data, to, index) {
  const old = from.indexOf(data);
  if (old < 0) throw new Error(t('没有找到要移动的步骤。'));
  function contains(step) {
    return ['ifSteps', 'elseSteps'].some((key) => {
      const children = field(step, key);
      return children === to || array(children).some(contains);
    });
  }
  if (contains(data)) throw new Error(t('不能将步骤移入自己的分支。'));
  from.splice(old, 1);
  to.splice(from === to && old < index ? index - 1 : index, 0, data);
}

export function duplicateStep(data) {
  const copy = readJson(JSON.stringify(data));
  function refreshIds(step) {
    if (field(step, 'stepId')) put(step, 'stepId', crypto.randomUUID());
    for (const name of ['ifSteps', 'elseSteps']) array(field(step, name)).forEach(refreshIds);
  }
  refreshIds(copy);
  return copy;
}

export function setParam(data, direction, key, mode, value) {
  const output = direction === 'output';
  const standard = output ? 'outputParams' : 'inputParams';
  const alias = output ? 'outputs' : 'inputs';
  const compact = field(data, standard) == null && record(field(data, alias));
  const params = objectField(data, compact ? alias : standard);
  const original = field(params, key);
  put(params, key + '.var', undefined);
  if (mode === 'unset' || (output && !value)) {
    put(params, key, undefined);
  } else if (output) {
    if (record(original)) put(original, 'varKey', value);
    else put(params, key, value);
  } else if (compact && !record(original)) {
    put(params, key, undefined);
    put(params, mode === 'variable' ? key + '.var' : key, value);
  } else {
    const entry = record(original) ? original : {};
    put(entry, 'varKey', mode === 'variable' ? value : undefined);
    put(entry, 'value', mode === 'variable' ? undefined : value);
    put(params, key, entry);
  }
}

export function setVariable(scope, previous, data, model) {
  const name = string(field(data, 'key') ?? field(data, 'name')).trim();
  if (!name || /[{}\r\n]/.test(name)) throw new Error(t('变量名不能为空或包含花括号、换行。'));
  if (scope.variables.some((entry) => entry.data !== previous && entry.name.toLowerCase() === name.toLowerCase())) {
    throw new Error(t('此作用域已有同名变量。'));
  }
  const vars = list(scope.data, 'variables');
  if (!previous) {
    vars.push(data);
    return;
  }
  const old = field(previous, 'key') ?? field(previous, 'name');
  if (old && old !== name && scope.parent && model) {
    for (const owner of model.scopes) {
      for (const step of flattenSteps(owner.steps)) {
        if (step.key.toLowerCase() !== 'sys:subprogram'
            || resolveStepTarget(step, owner, model, [])?.scope !== scope.path) continue;
        for (const key of ['inputParams', 'inputs', 'outputParams', 'outputs']) {
          if (!field(previous, key.startsWith('in') ? 'isInput' : 'isOutput')) continue;
          const params = field(step.data, key);
          if (!record(params)) continue;
          for (const suffix of ['', '.var']) {
            const original = keyOf(params, old + suffix);
            if (!original) continue;
            const next = name + suffix;
            const existing = keyOf(params, next);
            if (existing && existing !== original) throw new Error(t('调用步骤中已有同名参数。'));
            const binding = params[original];
            put(params, original, undefined);
            put(params, next, binding);
          }
        }
      }
    }
  }
  vars[vars.indexOf(previous)] = data;
  if (!old || name === old) return;
  for (const step of flattenSteps(scope.steps)) {
    for (const direction of ['input', 'output']) {
      for (const param of step[direction + 's']) {
        if (param.variable === old) setParam(step.data, direction, param.key, 'variable', name);
        else if (direction === 'input' && !param.variable && string(param.value).includes('{' + old + '}')) {
          setParam(step.data, 'input', param.key, 'value', param.value.replaceAll('{' + old + '}', () => '{' + name + '}'));
        }
      }
    }
  }
}
