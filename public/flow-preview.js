import { t, sourceLabel } from './i18n.js';
import { display, field, flattenSteps, resolveStepTarget, string, subprogramReference } from './model.js';
import { parameterFields } from './parameter-fields.js';
import { stepInputPreview } from './field-editors.js';

const identifier = /^(?:%%)?(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
const brief = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 130);
const valueOf = (param) => param.variable ? '{' + param.variable + '}' : brief(display(param.value));
const outputs = (step) => step.outputs.filter((p) => p.variable).map(valueOf).join(', ');

// 备注和摘要补充调用信息，不能替代被调用的程序名。summary 是保存的文本，绝不执行摘要表达式。
export function callPresentation(step, link, signature) {
  const { raw, external, dynamic, target } = subprogramReference(step);
  const kind = dynamic ? t('动态调用') : t(external ? '公共子程序' : '内嵌子程序');
  const friendly = [signature?.name, link?.title, target].find((name) => name && !identifier.test(name));
  const title = dynamic ? brief(dynamic) : friendly || (link ? t('子程序') : t('未找到子程序'));
  const summary = step.inputs.find((p) => p.key.toLowerCase() === 'summary');
  const text = !summary?.variable && string(summary?.value).trim();
  const custom = string(field(step.data, 'title') ?? field(step.data, 'displayName'));
  const note = step.note || (custom !== title && custom) || (text && !/^\$[=$]|^%%/.test(text) && !identifier.test(text) ? text : '');
  const params = parameterFields(step, 'input', signature)
    .filter(({ param }) => param && !/^(subprogram|skipdebugoutput|stopiffail)$/i.test(param.key))
    .map(({ name, param, choices }) => {
      const option = !param.variable && choices?.find(([key]) => key === String(param.value));
      return { name, value: option?.[1] || valueOf(param) || t('（空）') };
    });
  const result = outputs(step);
  const hint = [
    note && brief(note), ...params.slice(0, 3).map(({ name, value }) => name + ' = ' + value),
    params.length > 3 && '+' + (params.length - 3), result && '→ ' + result,
  ].filter(Boolean).join('  ·  ');
  return { raw, kind, title, note, params, result, hint, dynamic, external };
}

// 画布和悬浮提示只放摘要。搜索和参数详情仍使用完整原文。
export function previewText(text) {
  return text.length > 350 ? text.slice(0, 350) + '…' : text;
}

export function primaryInput(step) {
  return step.inputs.find((p) => /^(condition|msg|input|content|delayms|url|note|count|text)$/i.test(p.key))
    ?? step.inputs.find((p) => (p.variable || p.value != null && p.value !== '') && !/^(stopIfFail|skipDebugOutput|summary)$/i.test(p.key));
}

function stepHint(step, link, primary) {
  const label = primary && (field(step.runner?.inputLabels, primary.key) || primary.key);
  const value = primary && !primary.variable && field(field(step.runner?.inputEnums, primary.key), String(primary.value));
  const input = link?.title || stepInputPreview(step) || (primary && label + ' · ' + (value || valueOf(primary)));
  const output = outputs(step);
  return [step.note || input, output && '→ ' + output].filter(Boolean).join('  ');
}

// 公共调用只显示目录信息和已有参数签名。只有当前文档的内嵌作用域可以手动展开。
export function previewTree({ model, scope, items, cachedSignature, expanded }) {
  const all = [];
  const programs = new Map(items.filter((entry) => entry.type === 2).map((entry) => [entry.key, entry]));
  const ancestors = new Set([scope.path]);
  const counts = new Map();
  let remaining = 2400;
  let branchCount = 0;
  function visit(scope, steps, prefix, parent, depth) {
    return steps.map((step) => {
      const id = prefix + step.path;
      const link = resolveStepTarget(step, scope, model, items);
      const row = { step, id, parent, scope, link, title: step.name, icon: step.icon };
      all.push(row);
      row.branches = step.branches.map((branch) => {
        branchCount++;
        return { name: branch.name, id: prefix + branch.steps[0].path, rows: visit(scope, branch.steps, prefix, row, depth) };
      });
      if (step.key.toLowerCase() !== 'sys:subprogram') {
        const primary = primaryInput(step);
        row.hint = stepHint(step, link, primary);
        if (!link && !primary?.variable && /^\$[=$]/.test(string(primary?.value))) {
          row.expression = previewText(primary.value);
          row.output = outputs(step);
        }
        return row;
      }
      const item = programs.get(link?.key);
      const local = link?.scope && model.scopes.find((s) => s.path === link.scope);
      const signature = local || (item && cachedSignature?.(item));
      const call = callPresentation(step, link, signature);
      row.call = call;
      row.title = call.title;
      row.icon = signature?.icon || item?.icon || step.icon;
      row.hint = call.hint;
      row.signature = signature;
      if (call.dynamic) call.message = t('子程序由运行时的参数决定。');
      else if (!link) call.message = t(call.external ? '当前目录中没有这个公共子程序。' : '当前流程中没有这个内嵌子程序。');
      if (!local) return row;

      if (ancestors.has(local.path)) call.message = t('检测到递归调用，已停止展开。');
      else if (depth >= 8) call.message = t('嵌套层级过多，请单独打开子程序。');
      else {
        if (!counts.has(local)) counts.set(local, flattenSteps(local.steps).length);
        call.count = counts.get(local);
        if (!call.count) call.message = field(local.data, 'isProtected')
          ? t('受保护的子程序没有可预览的步骤。') : t('这个作用域没有步骤。');
      }
      call.open = expanded.get(id) === true;
      if (call.open && call.count) {
        if (call.count > remaining || model.truncated) {
          call.message = t('部分内容超过网页预览上限。下载 JSON 可查看完整数据。');
        } else {
          remaining -= call.count;
          ancestors.add(local.path);
          call.rows = visit(local, local.steps, id + '/', row, depth + 1);
          ancestors.delete(local.path);
        }
      }
      return row;
    });
  }
  const rows = visit(scope, scope.steps, '', null, 0);
  return { rows, all, branchCount };
}

export function searchPreview(all, query) {
  const hits = new Set(), visible = new Set(), revealed = new Set();
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return { hits, visible };
  for (const row of all) {
    const { step, call } = row;
    const text = [step.name, sourceLabel(step.name), step.note, step.key, row.title, row.hint, call?.kind,
      ...step.inputs.flatMap((p) => [p.key, p.variable || display(p.value)]),
      ...(call?.params ?? []).flatMap((p) => [p.name, p.value])].join(' ').toLowerCase();
    if (!terms.every((term) => text.includes(term))) continue;
    hits.add(row);
    for (let current = row; current && !visible.has(current); current = current.parent) visible.add(current);
  }
  // 搜索命中调用自身时，展开仍能看到完整的被调流程。
  for (const row of all) {
    if (row.parent && (hits.has(row.parent) && row.parent.call?.open || revealed.has(row.parent))) {
      revealed.add(row);
      visible.add(row);
    }
  }
  return { hits, visible };
}
