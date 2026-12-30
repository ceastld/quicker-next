import { Problem } from './quicker.mjs';
import { fields, validateClipEntry } from './action-patch.mjs';
import { sourceSelection } from './public/workspace-api.js';
import { compileProposal } from './public/agent-plan.js';
import catalog from './public/assets/step-catalog.json' with { type: 'json' };

const invalid = (message) => new Problem(422, message);
const identity = ['actionId', 'sharedActionId', 'expectedRevision', 'expectedShareRevision', 'expectedMetadataVersion'];
const name = /^[\p{L}_][\p{L}\p{Nd}_-]{0,79}$/u;

function dictionary(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('需要键值对象。');
  for (const key of Object.keys(value)) {
    if (!name.test(key) || /^(?:constructor|prototype|__proto__)$/i.test(key)) throw invalid('模板、变量或参数名称无效。');
  }
  return value;
}

// 仅替换字符串中的显式占位符。参数不能提供字段名、追加步骤或触发第二次展开。
function expand(source, args, version) {
  const used = new Set();
  for (const [key, value] of Object.entries(dictionary(args))) {
    if (key === 'version' || typeof value !== 'string') throw invalid('模板参数必须为字符串，不能覆盖 version。');
  }
  let budget = 128 * 1024;
  function visit(value, depth) {
    if (depth > 24) throw invalid('步骤嵌套过深。');
    if (Array.isArray(value)) return value.map((v) => visit(v, depth + 1));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v, depth + 1)]));
    }
    if (typeof value !== 'string') return value;
    return value.replace(/\{\{([\p{L}_][\p{L}\p{Nd}_-]*)\}\}/gu, (_, key) => {
      if (key !== 'version' && !Object.hasOwn(args, key)) throw invalid('缺少模板参数 ' + key.slice(0, 80) + '。');
      const text = key === 'version' ? version : args[key];
      budget -= text.length;
      if (budget < 0) throw invalid('模板展开后过大。');
      used.add(key);
      return text;
    });
  }
  const result = visit(source, 0);
  if (Object.keys(args).some((key) => !used.has(key))) throw invalid('存在未使用的模板参数。');
  return result;
}

// 公共子程序各有自己的 var: 参数。只扩充本动作的编译目录，原目录继续约束所有标准参数。
function stepCatalog(steps) {
  const sub = catalog['sys:subprogram'];
  const extra = { inputs: new Set(), outputs: new Set() };
  function visit(list) {
    if (!Array.isArray(list)) return;
    for (const step of list) {
      if (typeof step?.runner === 'string' && step.runner.trim().toLowerCase() === 'sys:subprogram') {
        for (const [group, keys] of Object.entries(extra)) {
          for (const key of Object.keys(step[group] ?? {})) {
            if (key.startsWith('var:') && name.test(key.slice(4))) keys.add(key);
          }
        }
      }
      visit(step?.ifSteps);
      visit(step?.elseSteps);
    }
  }
  visit(steps);
  const defs = (keys) => Array.from(keys, (key) => ({ key, type: 'Any' }));
  return { ...catalog, 'sys:subprogram': { ...sub,
    inputDefinitions: [...sub.inputDefinitions, ...defs(extra.inputs)],
    outputDefinitions: [...sub.outputDefinitions, ...defs(extra.outputs)] } };
}

function compileAction(row, templates, version, warnings) {
  const base = Object.fromEntries(identity.filter((k) => Object.hasOwn(row, k)).map((k) => [k, row[k]]));
  const keys = [...identity, 'lastVersion'];
  if (row.clipHost !== undefined) {
    fields(row, [...keys, 'clipHost']);
    const spec = row.clipHost;
    fields(spec, ['entry', 'shortcut', 'minimumLauncherVersion', 'updateGlobals']);
    const clipHost = { ...spec, version, upgradeOnly: true };
    validateClipEntry(clipHost);
    return { ...base, clipHost };
  }
  if (row.defaults !== undefined) {
    fields(row, [...keys, 'defaults']);
    const defaults = expand(dictionary(row.defaults), {}, version);
    if (!Object.keys(defaults).length || Object.values(defaults).some((v) => typeof v !== 'string')) {
      throw invalid('请指定已有变量和字符串默认值。');
    }
    return { ...base, defaults };
  }
  let program;
  if (row.template !== undefined) {
    fields(row, [...keys, 'template', 'args']);
    if (typeof row.template !== 'string' || !Object.hasOwn(templates, row.template)) throw invalid('未找到指定的步骤模板。');
    program = expand(templates[row.template], row.args === undefined ? {} : row.args, version);
  } else {
    fields(row, [...keys, 'steps', 'variables']);
    program = expand({ steps: row.steps, variables: row.variables }, {}, version);
  }
  if (Buffer.byteLength(JSON.stringify(program)) > 128 * 1024) throw invalid('单个动作的源码超过 128 KiB。');
  const compiled = compileProposal({ title: row.actionId, ...program }, stepCatalog(program.steps));
  for (const warning of compiled.warnings) warnings.add(warning);
  const variables = compiled.variables.map((v) => {
    if (v.type === 97) throw invalid('源码更新不支持指定类型变量。');
    return v.defaultValue === undefined ? { ...v, defaultValue: '', preserveDefault: true } : v;
  });
  return { ...base, variables, steps: compiled.steps };
}

// 只读编译。在线预览还需从当前账号解析每个分享和依赖，生成带修订条件的标准请求。
export function compileSource(input) {
  try {
    const { actions, skipped, changeLog } = sourceSelection(input);
    const templates = dictionary(input.templates === undefined ? {} : input.templates);
    for (const value of Object.values(templates)) fields(value, ['variables', 'steps']);
    const warnings = new Set();
    const targets = actions.map((row) => {
      try { return compileAction(row, templates, input.version, warnings); }
      catch (error) { throw invalid('动作 ' + row.actionId + '：' + error.message); }
    });
    const request = { mode: 'preview', actions: targets, changeLog };
    if (changeLog.length > 2000 || Buffer.byteLength(JSON.stringify(request)) > 4 * 1024 * 1024) {
      throw invalid('编译结果或更新日志过长，请拆分更新。');
    }
    return { request, skipped, warnings: [...warnings] };
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw invalid(error.message);
  }
}
