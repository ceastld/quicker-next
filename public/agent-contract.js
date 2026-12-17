import { t } from './i18n.js';

// 目录混合了多个操作的字段。true 表示始终必填，数组列出必填或可选的 type。
export const typeInputs = {
  listoperations: {
    list: { required: true },
    list2: { required: ['concat'] },
  },
  writeclipboard: {
    customFormat: { required: ['custom'] },
    input: { required: ['auto'] },
    html: { required: ['html'] },
    text: { required: ['text', 'rtf', 'csv', 'custom'], optional: ['html'] },
    imageVar: { required: ['image'] },
    fastMode: { optional: ['image'] },
    successMsg: { required: false },
  },
};

// v2 的目录包含所有模式的并集。普通模式的 Exec 即便返回字符串也绑定 rtn。
function mode(script, inputs, outputs, result = null) {
  return { script, inputs: ['mode', 'reference', 'stopIfFail', script, ...inputs],
    outputs: ['isSuccess', ...outputs], result };
}
export const csharpModes = {
  normal_roslyn: mode('script', ['enableCache', 'runOnUiThread'], ['rtn'], 'rtn'),
  low_permission_roslyn: mode('scriptForLp', ['enableCache', 'paramValue', 'waitResp', 'waitMs'], ['resp'], 'resp'),
  generate_assembly: mode('scriptForAssembly', [], ['rtnAssembly', 'assemblyPath']),
};

export function csharpMode(input, runner) {
  const field = Object.keys(input ?? {}).find((k) => k.toLowerCase() === 'mode');
  const value = field === undefined ? runner.inputDefinitions.find((p) => p.key === 'mode')?.defaultValue : input[field];
  const name = typeof value === 'string' && value.toLowerCase();
  return Object.hasOwn(csharpModes, name) ? name : null;
}

// 仅对模型返回的无歧义通用 output 名称做转换。不能猜测动态模式、覆盖已有输出或修改代码。
export function normalizeModelPlan(source, catalog) {
  const changes = [];
  function visit(steps, parent = '', depth = 1) {
    if (!Array.isArray(steps) || depth > 8 || steps.length > 80) return steps;
    return steps.map((step, index) => {
      if (!step || typeof step !== 'object' || Array.isArray(step)) return step;
      const path = parent + (index + 1);
      let next = step;
      if (typeof step.runner === 'string' && step.runner.trim().toLowerCase() === 'sys:csscript'
          && catalog['sys:csscript'] && typeof step.outputs?.output === 'string') {
        const runner = catalog['sys:csscript'];
        const name = csharpMode(step.inputs, runner);
        const rules = csharpModes[name];
        const keys = Object.keys(step.inputs ?? {}).map((key) => key.toLowerCase());
        const wait = Object.entries(step.inputs ?? {}).find(([k]) => k.toLowerCase() === 'waitresp')?.[1];
        if (rules?.result && Object.hasOwn(step.inputs ?? {}, rules.script)
            && new Set(keys).size === keys.length && keys.every((key) => rules.inputs.some((p) => p.toLowerCase() === key))
            && (wait === undefined || typeof wait === 'string' && /^(true|1)$/i.test(wait.trim()))
            && Object.keys(step.outputs).every((k) => k === 'output' || k === 'isSuccess')
            && !runner.outputDefinitions.some((p) => p.key === 'output')
            && runner.outputDefinitions.some((p) => p.key === rules.result)) {
          const { output, ...rest } = step.outputs;
          next = { ...step, outputs: { ...rest, [rules.result]: output } };
          changes.push({ path, mode: name, from: 'output', to: rules.result });
        }
      }
      for (const key of ['ifSteps', 'elseSteps']) {
        if (!Array.isArray(step[key])) continue;
        const children = visit(step[key], path + (key === 'elseSteps' ? '·否则.' : '.'), depth + 1);
        if (children !== step[key]) next = { ...next, [key]: children };
      }
      return next;
    });
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) return { plan: source, changes };
  const steps = visit(source.steps);
  return { plan: changes.length ? { ...source, steps } : source, changes };
}

// code、字段名和候选来自目录，避免把用户的参数值或脚本复制进诊断。
export class PlanIssue extends Error {
  constructor(location, kind, field, options = [], direction = 'inputs') {
    const issue = { ...location, kind, field, options, direction };
    super(location.address + '.' + direction + '.' + field + ' ' + issueText(issue));
    this.issue = issue;
  }
}

export function issueText({ kind, field, direction, mode, options = [], runner, detail }) {
  if (kind === 'runner') return t('当前模块目录里没有「{0}」。', runner);
  if (kind === 'validation') return detail;
  const allowed = options.join(', ');
  if (kind === 'duplicate') return t('参数「{0}」重复，请只保留一个。', field);
  if (kind === 'required') return t('请填写必需的输入「{0}」。', field);
  if (kind === 'enum') return t('「{0}」的选项无效。可用值为 {1}。', field, allowed);
  if (kind === 'noResponse') return t('关闭等待返回时无法取得脚本结果。请开启 waitResp 或移除 resp 绑定。');
  if (kind === 'mode') return t('当前模式 {0} 不支持「{1}」。可用参数为 {2}。', mode, field, allowed);
  if (!allowed) return direction === 'outputs' ? t('此模块没有输出参数，移除「{0}」绑定。', field) : t('此模块没有输入参数，移除「{0}」。', field);
  return direction === 'outputs' ? t('找不到输出「{0}」。可绑定到 {1}。', field, allowed)
    : t('找不到输入「{0}」。可用参数为 {1}。', field, allowed);
}
