import { t } from './i18n.js';
import { csharpModes, issueText } from './agent-contract.js';

export function bindings(step) {
  const names = new Set();
  for (const { variable, value } of step.inputs) {
    if (variable) names.add(variable);
    else if (typeof value === 'string' && (value.startsWith('$=') || value.startsWith('$$'))) {
      for (const [, name] of value.matchAll(/\{([\p{L}_][\p{L}\p{Nd}_]*)\}/gu)) names.add(name);
    }
  }
  return { inputs: [...names], outputs: [...new Set(step.outputs.map((param) => param.variable).filter(Boolean))] };
}

// 收起时优先显示本步骤的用途。旧模型未给备注时展示实际选项或目录说明。
export function purpose(step) {
  if (step.note.trim() && step.note.trim() !== step.name) return step.note;
  const choices = step.runner?.inputEnums;
  const option = step.inputs.find((p) => ['type', 'mode', 'method'].includes(p.key)
    && !p.variable && Object.hasOwn(choices?.[p.key] ?? {}, p.value));
  if (option) return choices[option.key][option.value];
  const description = step.runner?.description?.trim().split(/[\r\n]/)[0] || '';
  return description === step.name ? '' : description.slice(0, 160);
}

export function failureExplanation(issue, catalog) {
  const mode = catalog[issue.runner]?.inputEnums?.mode?.[issue.mode];
  if (issue.runner === 'sys:regexextract' && issue.kind === 'unknown' && issue.direction === 'outputs'
      && issue.options?.includes('matches') && issue.options.includes('match1')) {
    return t('正则提取没有「{0}」输出。全部匹配文本用 matches，第一个匹配用 match1。', issue.field);
  }
  if (issue.runner === 'sys:csscript' && mode && ['unknown', 'mode'].includes(issue.kind)) {
    const rule = csharpModes[issue.mode];
    if (issue.direction === 'outputs' && rule?.result) {
      return t('「{0}」不能用 {1} 接收脚本结果。返回值应绑定到 {2}，执行是否成功则看 isSuccess。', mode, issue.field, rule.result);
    }
    if (issue.direction === 'outputs' && !rule?.result) {
      return t('「{0}」只编译代码。程序集对象绑定到 rtnAssembly，文件路径绑定到 assemblyPath。', mode);
    }
    if (issue.direction === 'inputs' && rule && issue.field.startsWith('script')) {
      return t('「{0}」请将代码填入 {1}，并移除 {2}。', mode, rule.script, issue.field);
    }
    return issueText({ ...issue, mode });
  }
  return issueText(issue);
}
