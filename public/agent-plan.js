import { record, variableTypes, rawVariableTypes } from './model.js';
import { t } from './i18n.js';
import { newStep, setParam } from './studio-model.js';
import { csharpMode, csharpModes, PlanIssue, typeInputs } from './agent-contract.js';

const forbidden = /^(?:__proto__|constructor|prototype)$/i;
const identifier = /^[\p{L}_][\p{L}\p{Nd}_]*$/u;
const typeIds = new Map();
for (const [id, labels] of Object.entries(rawVariableTypes)) {
  for (const label of [id, ...labels]) typeIds.set(label.toLowerCase(), Number(id));
}

const effects = [
  [/script|csharpfileapp|reactui|customwindow|webview2/, '包含脚本或可执行代码，请先检查代码内容。'],
  [/^(?:run|runaction|shelloperation|winservice|quickeroperations|dependencycheck|subprogram)$/, '可能启动程序、执行命令或调用其他动作。'],
  [/http|^ai|openurl|cloud|websocket|smtp|download|translation|ocr|mobilenotification|remotefile|tempimgbed|webview2/, '可能访问网络或向外部服务发送数据。'],
  [/file|^zip$|download|statestorage|dboperation|^pdf$|everythingsearch/, '可能读取或更改文件及持久化数据。'],
  [/control$|automation|^excel|^office|^(?:sendkeys|keyinput|mouse|outputtext|sendmessage|playrecords|windowoperations)$/, '可能操作键盘、鼠标、窗口或其他应用。'],
  [/clipboard|getselectedtext/, '运行时可能读取或改写剪贴板。'],
  [/screencapture|screenrecording/, '运行时可能截取屏幕内容。'],
  [/recordsound/, '运行时可能录制声音。'],
];

function object(value, path, allowed) {
  if (!record(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error(t('{0} 必须是普通对象。', path));
  }
  for (const key of Object.keys(value)) {
    if (forbidden.test(key) || key.length > 100) throw new Error(t('{0} 含有非法字段名。', path));
    if (allowed && !allowed.includes(key)) throw new Error(t('{0} 不支持字段 {1}。', path, key));
  }
  return value;
}

function literalType(value, type, path) {
  if (!value.trim() || value.startsWith('$=') || value.startsWith('$$')) return;
  if (type === 2 && !/^(true|false|0|1)$/i.test(value.trim())) {
    throw new Error(t('{0} 需要布尔值或以 $= 开头的表达式。', path));
  }
  if ((type === 12 && !/^[+-]?\d+$/.test(value.trim()))
      || ([1, 12].includes(type) && !Number.isFinite(Number(value)))) {
    throw new Error(t('{0} 需要{1}或以 $= 开头的表达式。', path, variableTypes[type][1]));
  }
}

// 目录只有各模式输入的并集。按已选模式处理常见分支，不能一律要求填写所有 required。
function checkInputs(key, runner, step, path, location) {
  const params = step.inputParams;
  const has = (name) => Boolean(params[name]?.varKey || params[name]?.value?.trim());
  const require = (...names) => {
    for (const name of names) if (!has(name)) throw new PlanIssue(location, 'required', name);
  };
  const mode = (name) => {
    const value = params[name]?.value;
    return value && !/^\$(?:=|\$)/.test(value) ? value : null;
  };
  if (runner.stepType === 'If' || key === 'simpleif') return require('condition');
  switch (key) {
    case 'openurl':
      require('url');
      if (mode('browser') === 'custom') require('exePath');
      return;
    case 'http': case 'download': return require('url');
    case 'runscript':
      require('script');
      if (mode('type') === 'CUSTOM') require('ext', 'runner');
      return;
    case 'csscript': {
      const selected = csharpModes[location.mode];
      if (selected) require(selected.script);
      if (Object.values(csharpModes).filter((rule) => has(rule.script)).length !== 1) throw new Error(t('{0} 请只填写当前模式对应的一段脚本。', path));
      if (/^(false|0)$/i.test(mode('waitResp')?.trim()) && step.outputParams.resp) {
        throw new PlanIssue(location, 'noResponse', 'resp', [], 'outputs');
      }
      return;
    }
    case 'jsscript': case 'pythonscript': case 'automationscript': return require('script');
    case 'csharpfileapp': return require('code');
    case 'reactui': return require('source');
    case 'listoperations': case 'writeclipboard': {
      const type = mode('type');
      for (const [field, { required }] of Object.entries(typeInputs[key])) {
        if (required === true || (Array.isArray(required) && required.includes(type))) require(field);
      }
      return;
    }
    case 'writetextfile': case 'writeimagefile': return require('filePath', 'content');
    case 'strreplace':
      require('input');
      if (mode('type') === 'single') require('old');
      if (mode('type') === 'batch') require('batchReplaceData');
      return;
    case 'regexextract': return require('data', 'pattern');
    case 'runaction': return require('actionId');
    case 'showtext': return require('text');
    case 'color': case 'audiocontrol': case 'showwaitwin': return;
  }
  const required = runner.inputDefinitions.filter((d) => d.required && !d.defaultValue);
  if (required.length === 1 && !key.endsWith('control')) require(required[0].key);
}

// Worker 和主线程分别从原始提议编译；只生成新的 v2 数据，不执行表达式或脚本。
export function compileProposal(raw, catalog, context = {}) {
  const warnings = new Set();
  const known = new Map();
  const used = new Set();
  let count = 0;
  let budget = 128 * 1024;

  function text(value, path, max = 65536) {
    if (typeof value !== 'string') throw new Error(t('{0} 必须是字符串。', path));
    if (value.length > max) throw new Error(t('{0} 最多 {1} 个字符。', path, max));
    budget -= value.length;
    if (budget < 0) throw new Error(t('提议过大，请分批生成。'));
    return value;
  }

  function reference(name, path, expected) {
    if (typeof name !== 'string' || forbidden.test(name) || !known.has(name)) {
      throw new Error(t('{0} 引用了未声明的变量{1}。', path, typeof name === 'string' ? ' ' + name.slice(0, 80) : ''));
    }
    const actual = known.get(name);
    const target = typeIds.get(expected?.toLowerCase());
    if (actual != null && target != null && actual !== target
        && ![97, 98, 99].includes(actual) && ![97, 98, 99].includes(target)
        && !([1, 12].includes(actual) && [1, 12].includes(target))
        && !([0, 9].includes(actual) && [0, 9].includes(target))) {
      throw new Error(t('{0} 的变量 {1} 类型不匹配，需要 {2}。', path, name, expected));
    }
    return name;
  }

  function expression(value, path) {
    if (!value.startsWith('$=') && !value.startsWith('$$')) return;
    if (!value.slice(2).trim()) throw new Error(t('{0} 的表达式不能为空。', path));
    for (const [, name] of value.matchAll(/\{([\p{L}_][\p{L}\p{Nd}_]*)\}/gu)) reference(name, path);
    if (/\b(?:_context|_qk|_eval|System\.|Process\.|File\.|Directory\.|WebClient|HttpClient)/.test(value)) {
      warnings.add(t('表达式可能调用系统或 Quicker 接口。'));
    }
  }

  function fill(step, source, runner, direction, path, location) {
    if (source === undefined) return;
    const definitions = runner[direction + 'Definitions'];
    const seen = new Set();
    const output = direction === 'output';
    const group = direction + 's';
    const allowed = csharpModes[location.mode]?.[group];
    const choicesFor = () => definitions.map((d) => d.key.trim()).filter((k) => !allowed || allowed.includes(k)).slice(0, 32);
    for (const [key, rawValue] of Object.entries(object(source, path))) {
      const def = definitions.find((d) => d.key.trim().toLowerCase() === key.toLowerCase());
      const label = path + '.' + key;
      if (!def) throw new PlanIssue(location, 'unknown', key, choicesFor(), group);
      if (seen.has(def.key)) throw new PlanIssue(location, 'duplicate', key, [], group);
      if (allowed && !allowed.includes(def.key)) throw new PlanIssue(location, 'mode', def.key, choicesFor(), group);
      seen.add(def.key);
      if (output || record(rawValue)) {
        const name = output ? rawValue : object(rawValue, label, ['var']).var;
        setParam(step, direction, def.key, 'variable', reference(name, label, def.type));
        continue;
      }
      let value = text(rawValue, label);
      if (def.required && ['Enum', 'Boolean', 'Integer', 'Number'].includes(def.type) && !value.trim()) {
        throw new Error(t('{0} 不能为空。', label));
      }
      expression(value, label);
      literalType(value, typeIds.get(def.type.toLowerCase()), label);
      const choices = runner.inputEnums?.[def.key];
      if (choices && Object.keys(choices).length && value && !/^\$(?:=|\$)/.test(value)) {
        const actual = Object.keys(choices).find((k) => k.toLowerCase() === value.toLowerCase());
        if (actual === undefined) throw new PlanIssue(location, 'enum', def.key, Object.keys(choices).slice(0, 48));
        value = actual;
      }
      setParam(step, direction, def.key, 'value', value);
    }
  }

  function compileSteps(steps, depth, parent, prefix = '') {
    if (!Array.isArray(steps)) throw new Error(t('{0} 必须是步骤数组。', parent));
    if (steps.length && depth > 8) throw new Error(t('步骤嵌套不能超过 8 层。'));
    if (count + steps.length > 80) throw new Error(t('提议最多包含 80 个步骤。'));
    count += steps.length;
    return Array.from(steps, (item, i) => {
      const index = parent + '[' + i + ']';
      object(item, index, ['runner', 'note', 'inputs', 'outputs', 'ifSteps', 'elseSteps']);
      const id = text(item.runner, index + '.runner', 100).trim().toLowerCase();
      if (!id.startsWith('sys:') || !Object.hasOwn(catalog, id)) {
        const error = new Error(t('{0} 未知模块 {1}。', index, id));
        error.issue = { kind: 'runner', runner: id, path: prefix + (i + 1), address: index };
        throw error;
      }
      const runner = catalog[id];
      const key = id.slice(4);
      const path = index + ' ' + id;
      const location = { address: path, path: prefix + (i + 1), runner: id,
        mode: key === 'csscript' ? csharpMode(item.inputs, runner) : null };
      const allowed = csharpModes[location.mode]?.inputs;
      for (const [pattern, warning] of effects) if (pattern.test(key)) warnings.add(t(warning));
      // 仅继承标量默认项。目录中的长脚本、示例文本及非当前分支模板不能进入提议。
      const step = newStep(id, { ...runner, inputDefinitions: runner.inputDefinitions.filter((d) =>
        ['Boolean', 'Number', 'Integer', 'Enum'].includes(d.type) && (!allowed || allowed.includes(d.key))) });
      if (item.note !== undefined) step.note = text(item.note, path + '.note', 2000);
      for (const direction of ['input', 'output']) {
        const group = direction + 's';
        try {
          fill(step, item[group], runner, direction, path + '.' + group, location);
        } catch (error) {
          // 类型、表达式、变量引用错误也要指向确切步骤。不要将实际输入值附到诊断上。
          if (!error.issue) {
            const detail = error.message.replace(path + '.', '').slice(0, 320);
            error.issue = { ...location, kind: 'validation', direction: group, detail };
          }
          throw error;
        }
      }
      if (key === 'writeclipboard' && !Object.keys(item.inputs ?? {}).some((k) => k.toLowerCase() === 'type')) {
        const modes = { html: 'html', text: 'text', imageVar: 'image' };
        const keys = Object.keys(modes).filter((k) => Object.hasOwn(step.inputParams, k));
        if (keys.length === 1 && !step.inputParams.input) {
          setParam(step, 'input', 'type', 'value', modes[keys[0]]);
        }
      }
      checkInputs(key, runner, step, path, location);
      for (const branch of ['ifSteps', 'elseSteps']) {
        if (item[branch] === undefined) continue;
        if (!Object.hasOwn(step, branch)) throw new Error(t('{0} 不支持分支 {1}。', path, branch));
        step[branch] = compileSteps(item[branch], depth + 1, path + '.' + branch,
          location.path + (branch === 'elseSteps' ? '·否则.' : '.'));
      }
      return step;
    });
  }

  object(raw, t('提议'), ['title', 'description', 'variables', 'steps', 'checks']);
  if (!record(catalog)) throw new Error(t('步骤目录尚未加载。'));
  const title = text(raw.title, t('标题'), 120).trim();
  if (!title) throw new Error(t('标题不能为空。'));
  const description = raw.description === undefined ? '' : text(raw.description, t('说明'), 4000);
  // 检查方法只供网页审阅，不能作为可执行步骤写入动作。
  if (raw.checks !== undefined && (!Array.isArray(raw.checks) || raw.checks.length > 4)) {
    throw new Error(t('检查方法最多填写 4 条。'));
  }
  const checks = Array.from(raw.checks ?? [], (value, i) => text(value, 'checks[' + i + ']', 400).trim()).filter(Boolean);
  for (const { name, type } of context.variables ?? []) {
    known.set(name, typeIds.get(String(type).toLowerCase()));
    used.add(name.toLowerCase());
  }
  const defs = raw.variables === undefined ? [] : raw.variables;
  if (!Array.isArray(defs) || defs.length > 40) throw new Error(t('variables 必须是数组，最多新增 40 个变量。'));
  const variables = Array.from(defs, (def, index) => {
    const path = 'variables[' + index + ']';
    object(def, path, ['name', 'type', 'description', 'defaultValue']);
    const key = text(def.name, path + '.name', 100);
    if (!identifier.test(key) || forbidden.test(key)) throw new Error(t('{0} 变量名必须以字母或下划线开头，只能含字母、数字、下划线。', path));
    if (used.has(key.toLowerCase())) throw new Error(t('变量 {0} 重名，已存在的变量请直接引用。', key));
    const type = ['string', 'number'].includes(typeof def.type)
      ? typeIds.get(String(def.type).trim().toLowerCase()) : undefined;
    if (type === undefined) throw new Error(t('{0} 变量类型无效。', path));
    known.set(key, type);
    used.add(key.toLowerCase());
    const variable = { key, type };
    if (def.description !== undefined) variable.desc = text(def.description, path + '.description', 2000);
    if (def.defaultValue !== undefined) {
      variable.defaultValue = text(def.defaultValue, path + '.defaultValue');
      literalType(def.defaultValue, type, path);
    }
    return variable;
  });
  for (const v of variables) if (v.defaultValue) expression(v.defaultValue, v.key);
  if (!Array.isArray(raw.steps) || !raw.steps.length) throw new Error(t('请至少提供一个步骤。'));
  const steps = compileSteps(raw.steps, 1, 'steps');
  if (new TextEncoder().encode(JSON.stringify(raw)).length > 128 * 1024) throw new Error(t('提议超过 128 KiB，请分批生成。'));
  return { title, description, variables, steps, stepCount: count, warnings: [...warnings], checks };
}
