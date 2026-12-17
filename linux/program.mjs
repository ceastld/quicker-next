import { field, makeViewer, parse, record, string } from '../public/model.js';
import catalog from '../public/assets/step-catalog.json' with { type: 'json' };
import { compileValue, indexValue } from './expression.mjs';
import { asText, convert } from './values.mjs';

export class ActionError extends Error {
  constructor(code, message, location = {}) {
    super(message);
    this.code = code;
    this.location = location;
  }
}

function invalid(message) {
  throw new ActionError('INVALID_ACTION', message);
}

function validateList(data, fieldName, required = false) {
  const list = field(data, fieldName);
  if (list == null && !required) return;
  if (!Array.isArray(list) || !list.every(record)) invalid(fieldName + ' 必须是对象数组');
}

function runnerKey(key) {
  const id = key.toLowerCase().replace(/^sys:/, '');
  if (id === 'if-only') return 'simpleif';
  if (id === 'loop') return 'each';
  return id;
}

// 网页目录描述的是桌面端全集。只允许绑定 Linux 模块真正能写入的输出。
const limitedOutputs = new Map([
  ['getsysinfo', ['MachineName', 'OsVersion', 'startupSeconds', 'userName', 'runnedSeconds', 'actionId',
    'actionName', 'textParam', 'trigger', 'isDebugging']],
  ['checkprocessexists', ['isSuccess', 'isExists', 'pid', 'pidList', 'path']],
  ['tableoperation', ['isSuccess', 'rowCount', 'affectedRowCount', 'rows', 'columns', 'firstRow', 'csvExportData', 'jsonExportData']],
  ['charinfo', ['unicodeNum', 'unicodeHex']],
  ['getclipboardtext', ['isSuccess', 'output', 'elapsedMs']],
  ['getselectedtext', ['isSuccess', 'output', 'outputEncoded']],
  ['readfile', ['isSuccess', 'txt']],
  ['checkpathexists', ['isExists', 'isFile', 'isFolder', 'fileLength', 'isHidden', 'isReadonly',
    'editTime', 'createTime', 'md5hash', 'sha1hash', 'sha256hash']],
  ['http', ['isSuccess', 'statusCode', 'respHeaders', 'respCookies', 'content']],
  ['run', ['isSuccess', 'pid', 'stdout', 'stdoutOnly', 'stderr', 'exitCode']],
  ['regexextract', ['isSuccess', 'matches', 'match1', 'match2', 'match3', 'match4', 'match5']],
]);

export function moduleInfo(key) {
  const runner = catalog['sys:' + key];
  const outputs = limitedOutputs.get(key) ?? runner.outputDefinitions.map((d) => d.key.trim());
  return { key: 'sys:' + key, name: runner.name, outputs };
}

// 使用网页模型的参数归一化、作用域和步骤编号。查看器可容忍坏数据，执行时不能静默跳过。
function prepareSteps(steps) {
  return steps.map((step) => {
    const key = runnerKey(step.key);
    const definition = catalog['sys:' + key];
    const inputs = new Map();
    const legacyTarget = field(step.data, 'subProgram');
    for (const direction of ['input', 'output']) {
      const bindings = field(step.data, direction + 'Params') ?? field(step.data, direction + 's');
      if (bindings != null && !record(bindings)) invalid(step.path + ' 的参数表无效');
    }
    for (const { key: name, variable, value } of step.inputs) {
      const lower = name.trim().toLowerCase();
      if (inputs.has(lower)) invalid(step.path + ' 有重复输入 ' + name);
      let evaluate;
      inputs.set(lower, (read) => {
        if (variable) return read(variable);
        evaluate ??= compileValue(value);
        return evaluate(read);
      });
    }
    if (key === 'subprogram' && !inputs.has('subprogram') && legacyTarget) {
      inputs.set('subprogram', () => legacyTarget);
    }
    function children(name) {
      validateList(step.data, name);
      const raw = field(step.data, name);
      if (!raw?.length) return [];
      const branch = step.branches.find((entry) => entry.steps[0]?.data === raw[0]);
      if (branch?.steps.length !== raw.length) invalid(step.path + ' 有无法解析的分支');
      return prepareSteps(branch.steps);
    }
    const parameters = new Map((definition?.inputDefinitions ?? []).map((d) => [d.key.trim().toLowerCase(), d]));
    const outputs = step.outputs.filter((o) => o.variable).map((o) => ({ ...o, key: o.key.trim() }));
    const allowed = definition ? moduleInfo(key).outputs : [];
    function validate(frame) {
      for (const { variable } of outputs) {
        if (variable.toLowerCase() === '[cliptext]' || frame.values.has(variable)) continue;
        const dot = variable.indexOf('.');
        if (dot > 0 && record(frame.values.get(variable.slice(0, dot)))) continue;
        throw new Error('未声明的输出变量 ' + variable);
      }
      if (key === 'subprogram' || !definition) return;
      if (['if', 'simpleif'].includes(key) && !inputs.has('condition')) throw new Error('缺少条件参数');
      for (const name of inputs.keys()) {
        if (!parameters.has(name)) throw new Error('未知输入参数 ' + name);
      }
      for (const output of outputs) {
        if (!allowed.some((k) => k.toLowerCase() === output.key.toLowerCase())) {
          throw new Error('不支持的输出参数 ' + output.key);
        }
      }
    }
    return {
      key, path: step.path, disabled: step.disabled, delay: step.delay ?? 0,
      inputs, parameters, outputs, validate,
      body: children('ifSteps'), otherwise: children('elseSteps'),
    };
  });
}

function load(raw) {
  const item = parse(typeof raw === 'string' ? raw.replace(/^\uFEFF/, '') : raw);
  const root = parse(field(item, 'itemData') ?? item);
  if (!record(root)) invalid('请提供动作或子程序 JSON');
  const type = string(field(root, 'operationType')).toLowerCase();
  if (type && !['xaction', 'xsubprogram'].includes(type)) invalid('不支持的操作类型 ' + type);
  const view = makeViewer({ type: 1, title: '' }, root, catalog);
  if (view.truncated) invalid('动作超过网页模型的层数或步骤数上限，拒绝执行截断内容');
  for (const scope of view.scopes) {
    validateList(scope.data, 'variables');
    validateList(scope.data, 'subPrograms');
    validateList(scope.data, 'steps', true);
    if (field(scope.data, 'isProtected')) invalid('无法执行受保护的子程序');
    scope.definitions = new Map();
    for (const variable of scope.variables) {
      const { name, data } = variable;
      if (!name || scope.definitions.has(name)) invalid('变量名为空或重复 ' + name);
      scope.definitions.set(name, {
        name, type: field(data, 'type') ?? field(data, 'varType') ?? 0, initial: variable.defaultValue,
        input: field(data, 'isInput') === true, output: field(data, 'isOutput') === true,
        save: field(data, 'saveState') === true,
      });
    }
    scope.steps = prepareSteps(scope.steps);
  }
  const [main] = view.scopes;
  main.singleInstance = field(main.data, 'limitSingleInstance') === true;
  main.id ||= string(field(root, 'id'));
  main.name ||= string(field(main.data, 'name'));
  return view.scopes;
}

function lookup(scopes, name) {
  return scopes.find((s) => s.id.toLowerCase() === name) ?? scopes.find((s) => s.name.toLowerCase() === name);
}

export function loadProgram(raw, library = [], actions = []) {
  const groups = [load(raw), ...actions.map(load)];
  const mains = groups.map(([main]) => main);
  const external = library.map(load);
  function resolve(scope, target) {
    const name = target.trim().toLowerCase();
    if (!name) throw new Error('子程序名为空');
    if (name.startsWith('%%')) return lookup(external.map(([main]) => main), name.slice(2));
    const local = groups.find((group) => group.includes(scope)) ?? external.find((group) => group.includes(scope));
    const subs = local.slice(1);
    return lookup(subs.filter((s) => s.parent === scope.path || s.parent === scope.parent), name)
      ?? lookup(subs, name);
  }
  function action(target) {
    const name = target.trim().toLowerCase();
    if (!name) throw new Error('动作 ID 或名称为空');
    const ids = mains.filter((s) => s.id.toLowerCase() === name);
    const matches = ids.length ? ids : mains.filter((s) => s.name.toLowerCase() === name);
    if (!matches.length) throw new Error('找不到本地动作 ' + target);
    if (matches.length > 1) throw new Error('匹配到多个动作 ' + target);
    return matches[0];
  }
  return { main: mains[0], resolve, action };
}

export function createFrame(scope, inputs, param, host, saved = new Map(), action = scope) {
  const values = new Map();
  const types = scope.definitions;
  for (const key of Object.keys(inputs)) {
    if (!types.get(key)?.input) throw new Error('未声明的输入参数 ' + key);
  }
  for (const { name, type, initial, save } of types.values()) {
    const fallback = save && saved.has(name) ? saved.get(name) : initial;
    const value = Object.hasOwn(inputs, name) ? inputs[name] : structuredClone(fallback);
    try { values.set(name, convert(type, value)); }
    catch (error) { throw new Error('初始化变量 ' + name + ' 失败，' + error.message); }
  }
  function read(name) {
    if (name === 'quicker_in_param') return param;
    if (name.toLowerCase() === '[cliptext]') return host.readClipboard();
    if (values.has(name)) return values.get(name);
    const dot = name.indexOf('.');
    if (dot > 0) return indexValue(read(name.slice(0, dot)), name.slice(dot + 1));
    throw new Error('未声明的变量 ' + name);
  }
  function write(name, value) {
    if (name.toLowerCase() === '[cliptext]') return host.writeClipboard(asText(value));
    if (types.has(name)) {
      values.set(name, convert(types.get(name).type, value));
      return;
    }
    const dot = name.indexOf('.');
    if (dot > 0) {
      const dict = read(name.slice(0, dot));
      if (record(dict)) {
        Object.defineProperty(dict, name.slice(dot + 1), { value, configurable: true, writable: true, enumerable: true });
        return;
      }
    }
    throw new Error('未声明的输出变量 ' + name);
  }
  return { scope, values, read, write, action, param };
}

// 各参数在模块实际读取时求值，循环条件每次重新求值，子程序的动态参数保留原类型。
export function bindStep(step, frame) {
  function get(name) {
    const key = name.toLowerCase();
    const def = step.parameters.get(key);
    const binding = step.inputs.get(key);
    const raw = binding ? binding(frame.read) : def?.defaultValue;
    if (step.key === 'jsonextract' && key === 'data') return raw;
    if (step.key === 'dictoperations' && key === 'value' && get('type') === 'setOriginValue') return raw;
    return def ? convert(def.type, raw) : raw;
  }
  function publish(results) {
    for (const { key, variable } of step.outputs) {
      const value = field(results, key);
      if (value !== undefined) frame.write(variable, value);
    }
  }
  return { get, publish };
}
