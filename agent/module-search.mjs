import { t } from '../public/i18n.js';
import { requestsDemo } from '../public/agent-intent.js';
import { csharpModes, typeInputs } from '../public/agent-contract.js';
import { distinct, emptyLines, moduleKey, normalize, rank } from '../public/module-search.js';

const encoder = new TextEncoder();
const bytes = (data) => encoder.encode(JSON.stringify(data)).byteLength;
const modes = Object.entries(csharpModes);
const distinctNote = 'type=distinct 时 value 为去重后的 List，length 为去重后数量。';
const clipboardNote = 'type=text 使用 text，type=auto 使用 input。';

// 补充目录中没有明确区分的运行条件。C# 模式与提议校验共用一份端口表。
function usage(id, detailed = false) {
  switch (id) {
    case 'listoperations':
      if (detailed) return distinctNote;
      return;
    case 'writeclipboard':
      if (detailed) return clipboardNote + 'type=html 可附带纯文本 text。成功提示 successMsg 可省略。';
      return;
    case 'getselectedtext':
      return '选中的纯文本由 output 返回。trim 只修剪整段首尾。保留 stopIfFail=true 可避免读取失败后继续回填。';
    case 'strreplace':
      return 'type=single 用 input、old、new，删除匹配可传 new=""。type=batch 用 batchReplaceData。正则用 useRegex=true、escapeOld=false。逐行用 multiLine=true，水平空白可用 [^\\S\\r\\n]，兼容 CRLF 的行尾可用 (?=\\r?$)。';
    case 'stringprocess':
      return 'data 传入原文，output 返回结果。method=removeEmptyLine 删除空行，纯空格行应先清理。trim 只处理整段首尾。';
    case 'outputtext':
      return 'content 传入文本，method=paste 通过 Ctrl+V 粘贴到活动窗口。须保持原选区及焦点，空内容会跳过。';
    case 'csscript': {
      const details = modes.map(([mode, ports]) =>
        mode + ' 用 ' + ports.script + ' 返回 ' + ports.outputs.filter((key) => key !== 'isSuccess').join('、'));
      return '优先内置模块。仅使用已审核的可信代码，只填写当前模式的脚本。' + details.join('。')
        + '。通用状态是 isSuccess，没有 output。waitResp=false 时 resp 为空。';
    }
  }
}

function when(id, direction, key) {
  if (id === 'csscript') {
    const active = modes.filter(([, ports]) => ports[direction].includes(key)).map(([name]) => name);
    if (active.length && active.length < modes.length) return 'mode=' + active.join('|');
  }
  if (id === 'strreplace') {
    if (['old', 'new'].includes(key)) return 'type=single';
    if (key === 'batchReplaceData') return 'type=batch';
  }
}

function inputConditions(id, port) {
  const rule = typeInputs[id]?.[port.key];
  if (!rule) return { required: port.required || undefined, when: when(id, 'inputs', port.key) };
  const { required, optional = [] } = rule;
  const types = Array.isArray(required) ? required : [];
  const active = [...types, ...optional];
  if (!active.length) return { required: required || undefined };
  const condition = 'type=' + active.join('|');
  if (types.length && optional.length) return { when: condition, requiredWhen: 'type=' + types.join('|') };
  return { when: condition, required: types.length ? true : undefined };
}

function shortDefault({ key, defaultValue }) {
  if (/script|code|source|prompt|command|password|secret|token|header|credential|apikey/i.test(key)) return;
  if (defaultValue == null || typeof defaultValue === 'object') return;
  const value = String(defaultValue);
  if (value && value.length < 80 && !/[\r\n]|^\s*(?:\$[=$]|<)/.test(value)) return defaultValue;
}

export function findModules(catalog, query) {
  return rank(catalog, query).slice(0, 16).map(({ key, name }) => ({ key, name }));
}

export function describe(catalog, requested) {
  const key = moduleKey(requested);
  if (!Object.hasOwn(catalog, key)) {
    const suggestions = findModules(catalog, key.slice(4)).slice(0, 4);
    return { key, error: t('没有这个模块，请重新搜索。'), ...(suggestions.length && { suggestions }) };
  }
  const module = catalog[key];
  const id = key.slice(4);
  const result = {
    key, name: module.name, note: usage(id, true),
    description: id === 'csscript' ? '运行 C# 代码。普通模式支持 Exec(context) 或纯脚本，返回值绑定 rtn。'
      : module.description?.slice(0, 220),
    inputs: (module.inputDefinitions ?? []).map((port) => ({
      key: port.key.trim(), name: port.name, type: port.type, ...inputConditions(id, port),
      defaultValue: shortDefault(port),
      options: module.inputEnums?.[port.key] && Object.keys(module.inputEnums[port.key]).slice(0, 48),
    })),
    outputs: (module.outputDefinitions ?? []).map(({ key, name, type }) => ({
      key: key.trim(), name, type, when: when(id, 'outputs', key),
    })),
  };
  // 在固定预算内优先补充输出说明，避免巨型模块的全量文档挤占后续生成额度。
  if (bytes(result) > 8192) {
    for (const input of result.inputs) if (input.options?.length > 32) input.options.length = 32;
  }
  let remaining = Math.min(1400, 8192 - bytes(result));
  for (const direction of ['output', 'input']) {
    for (const [i, port] of result[direction + 's'].entries()) {
      const detail = module[direction + 'Definitions'][i].description?.trim();
      if (!detail || detail === port.name || detail.length > 100 || /[\r\n]/.test(detail)) continue;
      const size = bytes({ description: detail });
      if (size > remaining) continue;
      port.description = detail;
      remaining -= size;
    }
  }
  return result;
}

// 同一模块可能有几十种分支。首轮只提示核心端口，完整参数仍由 describeModules 提供。
const ports = {
  listoperations: ['type list list2 item pattern', 'value length isEmpty index'],
  regexextract: ['data pattern getGroup ignoreCase stopIfFail', 'matches isSuccess'],
  writeclipboard: ['type input text html imageVar', 'isSuccess'],
  getclipboardtext: ['format stopIfFail', 'output isSuccess'],
  notify: ['msg type title durationSeconds', ''],
  getselectedtext: ['format trim stopIfFail waitMs', 'output isSuccess'],
  strreplace: ['type input old new batchReplaceData useRegex multiLine singleLine escapeOld replaceEscapes', 'output'],
  stringprocess: ['method data stopIfFail', 'output isSuccess'],
  outputtext: ['content method appendReturn stopIfFail', 'isSuccess'],
  csscript: ['mode paramValue waitResp ' + modes.map(([, ports]) => ports.script).join(' '),
    modes.flatMap(([, ports]) => ports.outputs).join(' ')],
};

function hint(key, entry, query) {
  const id = key.slice(4);
  const fields = (definitions, preferred, limit) => {
    const priority = preferred?.split(' ');
    const requested = (p) => p.key.length >= 3 && query.includes(normalize(p.key));
    return Object.fromEntries((definitions ?? []).filter((p) => !priority || priority.includes(p.key) || requested(p))
      .sort((a, b) => Number(requested(b)) - Number(requested(a)))
      .slice(0, limit).map((p) => [p.key.trim(), p.type]));
  };
  const inputs = fields(entry.inputDefinitions, ports[id]?.[0], id === 'strreplace' ? 10 : 6);
  const outputs = fields(entry.outputDefinitions, ports[id]?.[1], 5);
  const result = { key, name: entry.name, inputs, outputs, note: usage(id) };
  const defaults = {};
  for (const port of entry.inputDefinitions ?? []) {
    if (!Object.hasOwn(inputs, port.key) || !['Enum', 'Boolean', 'Number', 'Integer'].includes(port.type)) continue;
    const value = shortDefault(port);
    if (value !== undefined) defaults[port.key] = value;
  }
  if (Object.keys(defaults).length) result.defaults = defaults;
  const options = {};
  for (const input of Object.keys(inputs)) {
    const values = entry.inputEnums?.[input];
    if (!values) continue;
    const matches = Object.keys(values).filter((value) =>
      (value.length > 2 && query.includes(normalize(value))) || query.includes(normalize(values[value])));
    const distinctList = id === 'listoperations' && input === 'type' && Object.hasOwn(values, 'distinct') && distinct.test(query);
    if (distinctList) matches.unshift('distinct');
    if (id === 'stringprocess' && input === 'method') {
      if (Object.hasOwn(values, 'trim') && /trim|首尾|前后|两端/.test(query)) matches.unshift('trim');
      if (Object.hasOwn(values, 'removeEmptyLine') && emptyLines.test(query)) matches.unshift('removeEmptyLine');
    }
    options[input] = [...new Set([...matches, ...Object.keys(values)])].slice(0, 4);
    if (distinctList && outputs.value && outputs.length) result.note = distinctNote;
    if (id === 'regexextract' && input === 'getGroup' && Object.hasOwn(values, '0') && outputs.matches && outputs.isSuccess) {
      result.note = 'getGroup=0 将全部匹配文本写到 matches。无匹配时 isSuccess=false，不写 matches。';
    }
  }
  if (id === 'writeclipboard' && inputs.text && inputs.input && options.type?.includes('text') && options.type.includes('auto')) {
    result.note = clipboardNote;
  }
  if (Object.keys(options).length) result.options = options;
  return result;
}

export function moduleHints(catalog, prompt) {
  const query = normalize(prompt).slice(0, 4096);
  if (!query) return [];
  const keys = rank(catalog, query).filter(({ score }) => score >= 80).map(({ key }) => key);
  // 自由演示没有功能关键词，按编写指南预查单步通知的真实参数。具体需求仍以检索结果为准。
  if (!keys.length && Object.hasOwn(catalog, 'sys:notify')
      && (requestsDemo(prompt) || /\b(?:sample|example|demo|test|random) (?:quicker )?action\b/.test(query))) {
    keys.push('sys:notify');
  }
  // 列表结果要交给文本模块时，提示可用的类型转换模块，不预设完整工作流。
  if (keys.some((key) => ['sys:regexextract', 'sys:listoperations', 'sys:splitstring'].includes(key))
      && keys.some((key) => ['sys:writeclipboard', 'sys:writetextfile', 'sys:outputtext', 'sys:showtext'].includes(key))
      && Object.hasOwn(catalog, 'sys:joinlist') && !keys.includes('sys:joinlist')) keys.push('sys:joinlist');
  const hints = [];
  for (const key of keys) {
    const candidate = hint(key, catalog[key], query);
    if (bytes([...hints, candidate]) <= 3200) hints.push(candidate);
    if (hints.length >= 6) break;
  }
  return hints;
}
