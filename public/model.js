import { t } from './i18n.js';

export const displayPath = (path) => String(path).replaceAll('·否则.', '·' + t('否则') + '.');

export const kinds = {
  1: { get name() { return t('动作'); }, icon: 'fa:Solid_Bolt' },
  2: { get name() { return t('子程序'); }, icon: 'fa:Solid_Cubes' },
  11: { get name() { return t('动作页'); }, icon: 'fa:Solid_Th' },
  3: { get name() { return t('文本指令'); }, icon: 'fa:Solid_Terminal' },
};

export const rawVariableTypes = {
  0: ['Text', '文本'], 1: ['Number', '小数'], 2: ['Boolean', '布尔'], 3: ['Image', '图片'],
  4: ['List', '列表'], 6: ['DateTime', '日期时间'], 7: ['Keyboard', '键盘'], 8: ['Mouse', '鼠标'],
  9: ['Enum', '选项'], 10: ['Dict', '词典'], 11: ['Form', '表单'], 12: ['Integer', '整数'],
  13: ['Table', '表格'], 14: ['FormForDict', '表单词典'], 97: ['Specified', '指定类型'],
  98: ['Object', '对象'], 99: ['Any', '任意类型'],
};

export const variableTypes = Object.fromEntries(Object.entries(rawVariableTypes).map(([id, [name, label]]) => {
  const pair = [name, label];
  Object.defineProperty(pair, '1', { get: () => t(label) });
  return [id, pair];
}));

const operationTypes = {
  xaction: '组合动作', xsubprogram: '子程序', 'script.csharp': 'C# 脚本',
  'input.multistep': '多步骤输入', 'input.hotkey': '发送快捷键', 'input.sendkeys': '发送按键',
  'input.keyinput': '键盘输入', 'input.sendtext': '发送文本', 'input.pastecontent': '粘贴内容',
  'input.waittime': '等待', 'input.playkeymousedata': '播放键鼠记录',
  'input.mouse.click': '鼠标点击', 'input.mouse.doubleclick': '鼠标双击',
  'input.mouse.move': '移动鼠标', 'input.mouse.moveto': '定位鼠标',
  'input.mouse.hwheel': '水平滚轮', 'input.mouse.wheel': '鼠标滚轮',
  'basic.runoropen': '启动或打开', 'basic.run.program': '运行程序', 'basic.open.url': '打开网址',
  'basic.open.folder': '打开文件夹', 'basic.open.file': '打开文件', 'basic.runscriptfile': '运行脚本文件',
  'basic.oldcomposite': '旧版组合动作', 'compat.legacyaction': '旧版兼容动作', 'quick.operation': '快捷操作',
  'quicker.runaction': '运行动作', 'quicker.linkaction': '链接动作',
  'quicker.openprofile': '打开动作页', 'quicker.loadsceneactions': '加载场景动作',
  'quicker.startcirclemenu': '打开轮盘菜单', 'quicker.startmousegesture': '启动鼠标手势',
  'quicker.showmainwindow': '显示 Quicker 主窗口', 'quicker.showmainwin': '显示 Quicker 主窗口',
  'quicker.quickcapture': '快速截图',
};

export const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export const array = (value) => Array.isArray(value) ? value : [];
export const string = (value) => typeof value === 'string' ? value : '';
export const operationLabel = (value) => Object.hasOwn(operationTypes, value.toLowerCase())
  ? t(operationTypes[value.toLowerCase()]) : value;

export function field(object, name) {
  if (!record(object)) return undefined;
  if (Object.hasOwn(object, name)) return object[name];
  const lower = name.toLowerCase();
  const key = Object.keys(object).find((entry) => entry.toLowerCase() === lower);
  return key === undefined ? undefined : object[key];
}

export function parse(value) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value, (_key, part, context) => Number.isInteger(part) && !Number.isSafeInteger(part)
      ? context?.source ?? part : part);
  } catch {
    return null;
  }
}

export function display(value) {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '—';
  if (typeof value === 'boolean') return t(value ? '是' : '否');
  return JSON.stringify(value, null, 2);
}

function lookup(items, target, label = 'name') {
  const needle = target.trim().toLowerCase();
  if (!needle) return null;
  return items.find((entry) => entry.id?.toLowerCase() === needle)
    ?? items.find((entry) => entry[label]?.toLowerCase() === needle) ?? null;
}

export function normalizeParams(value, direction) {
  if (!record(value)) return [];
  return Object.entries(value).map(([key, entry]) => {
    const compact = key.toLowerCase().endsWith('.var');
    const variable = direction === 'output' && typeof entry === 'string' ? entry
      : compact ? string(entry) : string(field(entry, 'varKey'));
    return {
      key: compact ? key.slice(0, -4) : key,
      variable: variable.trim(),
      value: record(entry) && (field(entry, 'value') !== undefined || variable)
        ? field(entry, 'value') : entry,
    };
  });
}

function operationParams(payload) {
  return Object.entries(record(payload) ? payload : {}).filter(([key]) =>
    !['payloadtype', 'entrysource', 'steps'].includes(key.toLowerCase()))
    .map(([key, value]) => ({ key, value, variable: '' }));
}

// 目录把步骤组、单条件也标为 Loop。先按模块键识别，空数组本身不代表容器。
export function stepBranches({ key, runner, data, ifSteps = field(data, 'ifSteps') }) {
  const id = string(key).trim().toLowerCase().replace(/^sys:/, '');
  const type = string(field(runner, 'stepType')).toLowerCase();
  const result = [];
  let hasElse = false;
  if (id === 'group') result.push(['ifSteps', t('组内步骤')]);
  else if (id === 'simpleif' || id === 'if-only') result.push(['ifSteps', t('条件成立')]);
  else if (id === 'if' || type === 'if') {
    result.push(['ifSteps', t('条件成立')]);
    hasElse = true;
  } else if (['each', 'loop', 'repeat', 'while'].includes(id) || type === 'loop' || type === 'repeat') {
    result.push(['ifSteps', t('循环体')]);
  } else if (array(ifSteps).some(record)) {
    result.push(['ifSteps', t('子步骤')]);
  }
  if (hasElse || array(field(data, 'elseSteps')).some(record)) result.push(['elseSteps', t('否则')]);
  return result;
}

export function normalizeSteps(raw, catalog, limits, depth = 0, prefix = '') {
  if (!Array.isArray(raw)) return [];
  if (depth > 25) {
    limits.truncated ||= raw.length > 0;
    return [];
  }
  const steps = [];
  for (const data of raw) {
    if (!record(data)) continue;
    if (limits.remaining-- <= 0) {
      limits.truncated = true;
      break;
    }
    const path = prefix + (steps.length + 1);
    const op = string(field(data, 'operationType'));
    const operation = parse(field(data, 'operationPayload'));
    const key = string(field(data, 'stepRunnerKey') ?? field(data, 'key')) || op || t('未知步骤');
    const runner = Object.hasOwn(catalog, key.toLowerCase()) ? catalog[key.toLowerCase()] : null;
    const inputs = op ? operationParams(operation)
      : normalizeParams(field(data, 'inputParams') ?? field(data, 'inputs'), 'input');
    const outputs = normalizeParams(field(data, 'outputParams') ?? field(data, 'outputs'), 'output');
    const stepsToRun = field(data, 'ifSteps') ?? field(operation, 'steps');
    const step = {
      path, key, runner, inputs, outputs, op, data,
      note: string(field(data, 'note') ?? field(data, 'remark')),
      name: string(field(data, 'title') ?? field(data, 'displayName')) || runner?.name || operationLabel(key),
      icon: runner?.icon || (op ? 'fa:Solid_Bolt' : 'res:Steps/common_step.png'),
      disabled: field(data, 'disabled') === true || field(data, 'enabled') === false,
      collapsed: field(data, 'collapsed') === true,
      delay: field(data, 'delayMs'),
      source: string(field(operation, 'entrySource') ?? field(data, 'rawScriptLine')),
    };
    step.branches = stepBranches({ key, runner, data, ifSteps: stepsToRun }).map(([branch, name]) => {
      const otherwise = branch === 'elseSteps';
      const children = otherwise ? field(data, branch) : stepsToRun;
      const prefix = path + (otherwise ? '·否则.' : '.');
      return { name, steps: normalizeSteps(children, catalog, limits, depth + 1, prefix) };
    }).filter((branch) => branch.steps.length > 0);
    steps.push(step);
  }
  return steps;
}

function normalizeVariables(raw) {
  return array(raw).filter(record).map((data) => {
    const type = field(data, 'type') ?? field(data, 'varType') ?? 0;
    const descriptor = (Object.hasOwn(variableTypes, type) ? variableTypes[type] : undefined) ?? Object.values(variableTypes)
      .find(([key]) => key.toLowerCase() === string(type).toLowerCase());
    return {
      data,
      name: string(field(data, 'key') ?? field(data, 'name')),
      type: string(field(data, 'customType')) || descriptor?.[1] || String(type),
      icon: 'res:Var/' + (descriptor?.[0]?.toLowerCase() ?? 'any') + '.png',
      description: string(field(data, 'desc') ?? field(data, 'description')),
      defaultValue: field(data, 'defaultValue') ?? field(data, 'default'),
      group: string(field(data, 'group')),
      flags: [
        ['isInput', '输入'], ['isOutput', '输出'], ['saveState', '持久化'], ['isLocked', '锁定'],
      ].filter(([key]) => field(data, key) === true).map(([, label]) => t(label)),
    };
  });
}

// 只取调用方所需的签名，不解析子程序内部的步骤或被调用项。
export function subprogramSignature(item, content) {
  const root = parse(content);
  if (!record(root)) return null;
  return {
    name: string(field(root, 'name') ?? field(root, 'title')) || item.title,
    variables: normalizeVariables(field(root, 'variables')).filter(({ data }) => field(data, 'isInput') || field(data, 'isOutput')),
  };
}

export function slotId(value) {
  const id = string(value).trim().toLowerCase();
  return id === '00000000-0000-0000-0000-000000000000' ? '' : id;
}

// 同步数据只带页本身的顺序，没有桌面端另存的场景排序。
export function resourceInfo(type, root) {
  if (!record(root)) return {};
  if (type === 3) return { group: string(field(root, 'group')).trim(), disabled: field(root, 'isDisabled') === true };
  if (type !== 11) return {};
  const exe = string(field(root, 'exeFile')).trim().toLowerCase();
  const arrange = field(root, 'actionArrangeType') ?? field(root, 'arrangeType');
  const order = field(root, 'listOrder');
  return {
    exe, group: exe === '_global' ? '全局面板' : exe === 'common' ? '通用面板' : exe,
    positioned: arrange !== 1 && string(arrange).toLowerCase() !== 'followed',
    count: array(field(root, 'actionRecords')).filter(slotId).length,
    order: Number.isSafeInteger(order) ? order : 0,
    alias: slotId(field(root, 'aliasOfProfile') ?? field(root, 'aliasOfPageId')),
  };
}

export function pageTitle(value) {
  if (string(value).toLowerCase() === '_default') return t('默认页');
  if (string(value).toLowerCase() === '_global') return t('全局页');
  return value || t('未命名动作页');
}

export function pageSize(model) {
  const used = model.slots.findLastIndex(slotId) + 1;
  return Math.max(model.exe === '_global' ? 12 : 16, Math.ceil(used / 4) * 4);
}

export function makeViewer(item, raw, catalog = {}) {
  const root = parse(raw);
  if (!record(root)) return null;
  if (item.type === 11) {
    const info = resourceInfo(11, root);
    const slots = array(field(root, 'actionRecords'));
    return {
      root, ...info, slots: info.positioned ? slots : slots.filter(slotId),
      presentation: { title: pageTitle(string(field(root, 'name') ?? field(root, 'title')) || item.title) },
    };
  }
  const presentation = field(root, 'presentation') ?? root;
  const operation = item.type === 3 ? parse(field(root, 'operation')) : root;
  const operationType = string(field(operation, 'operationType'));
  const payload = parse(field(operation, 'operationPayload'));
  const legacy = parse(field(payload, 'data') ?? field(operation, 'data'));
  const isNestedProgram = (value) => Array.isArray(field(value, 'steps'))
    || Array.isArray(field(value, 'variables')) || Array.isArray(field(value, 'subPrograms'));
  const program = item.type === 2 ? root : isNestedProgram(legacy) && !isNestedProgram(payload)
    ? legacy : payload ?? root;
  const limits = { remaining: 2400, truncated: false };
  const scopes = [];
  const rootTitle = string(field(presentation, 'title') ?? field(presentation, 'name')) || item.title;
  function visit(data, path, parent, level) {
    if (scopes.length >= 240 || level > 18) {
      limits.truncated = true;
      return;
    }
    const name = parent ? string(field(data, 'name') ?? field(data, 'title')) || t('子程序') : rootTitle;
    const scope = {
      path, parent, name, level, data,
      id: string(field(data, 'id')),
      icon: string(field(data, 'icon')) || (parent ? kinds[2].icon : string(field(presentation, 'icon')) || item.icon),
      description: string(field(data, 'description')),
      summary: string(field(data, 'summaryExpression')),
      variables: normalizeVariables(field(data, 'variables')),
      steps: normalizeSteps(field(data, 'steps'), catalog, limits),
    };
    scopes.push(scope);
    array(field(data, 'subPrograms')).filter(record).forEach((sub, index) =>
      visit(sub, path + '/' + index, scope.path, level + 1));
  }
  visit(program, 'main', '', 0);
  const source = string(field(payload, 'entrySource'));
  const main = scopes[0];
  if (operationType && !main.steps.length && !isNestedProgram(program) && !source) {
    main.steps = normalizeSteps([operation], catalog, limits);
  }
  return { root, presentation, operationType, source, scopes, truncated: limits.truncated };
}

export function flattenSteps(steps) {
  return steps.flatMap((step) => [step, ...step.branches.flatMap((branch) => flattenSteps(branch.steps))]);
}

export function subprogramReference(step) {
  const param = step.inputs.find((p) => p.key.toLowerCase() === 'subprogram');
  const raw = string(param?.value ?? field(step.data, 'subProgram')).trim();
  const dynamic = param?.variable ? '{' + param.variable + '}' : /^\$[=$]/.test(raw) ? raw : '';
  const external = !dynamic && raw.startsWith('%%');
  return { raw, dynamic, external, target: external ? raw.slice(2).trim() : raw };
}

export function resolveStepTarget(step, scope, model, items) {
  const key = step.key.toLowerCase();
  if (key === 'sys:subprogram') {
    const { target, dynamic, external } = subprogramReference(step);
    if (dynamic || !target) return null;
    if (external) {
      const pool = items.filter((item) => item.type === 2);
      const found = lookup(pool, target, 'title');
      return found ? { key: found.key, title: found.title } : null;
    }
    const local = model.scopes.filter((entry) => entry.path !== 'main'
      && (entry.parent === scope.path || entry.parent === scope.parent));
    const found = lookup(local, target) ?? lookup(model.scopes.slice(1), target);
    return found ? { scope: found.path, title: found.name } : null;
  }
  if (['sys:runaction', 'quicker.runaction', 'quicker.linkaction'].includes(key)) {
    const target = string(step.inputs.find((param) =>
      ['actionid', 'action', 'targetactionid'].includes(param.key.toLowerCase()) && !param.variable)?.value);
    const found = items.find((item) => item.type === 1 && target && item.id.toLowerCase() === target.toLowerCase());
    return found ? { key: found.key, title: found.title } : null;
  }
  return null;
}
