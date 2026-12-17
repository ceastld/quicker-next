import { element as el, icon } from './icons.js';
import { displayPath, normalizeSteps, variableTypes } from './model.js';
import { t } from './i18n.js';
import { highlight, parameterLanguage } from './syntax.js';
import { issueText } from './agent-contract.js';

const glyph = (key) => icon('fa:Solid_' + key, '', 'ui-icon');
function action(name, run, symbol) {
  const button = el('button', 'agent-link', t(name));
  button.type = 'button';
  if (symbol) button.prepend(glyph(symbol));
  button.onclick = run;
  return button;
}

function section(title) {
  const box = el('section', 'proposal-section');
  box.append(el('h4', '', t(title)));
  return box;
}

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

function flowLine(step) {
  const { inputs, outputs } = bindings(step);
  const row = el('span', 'proposal-flow');
  function group(names, title) {
    if (!names.length) return;
    row.append(el('small', '', t(title)));
    for (const name of names) row.append(el('span', '', name));
  }
  group(inputs, '输入');
  if (inputs.length && outputs.length) row.append(glyph('ArrowRight'));
  group(outputs, '输出');
  return row;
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

function fields(step, scope) {
  const body = el('div', 'proposal-fields');
  for (const [direction, params] of [['input', step.inputs], ['output', step.outputs]]) {
    for (const p of params) {
      const def = step.runner?.[direction + 'Definitions']?.find((d) => d.key === p.key);
      const value = p.variable ? '{' + p.variable + '}' : String(p.value ?? '');
      const language = p.variable ? 'binding' : parameterLanguage(step, def || p);
      const name = el('span', 'proposal-field-name', direction === 'output' ? t('输出 · {0}', def?.name || p.key) : def?.name || p.key);
      name.append(el('small', '', p.key));
      const code = highlight(el('code'), value || '""', language, scope);
      const pair = el('div', 'proposal-field' + (value.length > 68 || value.includes('\n') ? ' is-code' : ''));
      pair.append(name, code);
      body.append(pair);
    }
  }
  if (!body.childElementCount) body.append(el('span', '', t('使用模块默认设置')));
  body.append(el('small', 'proposal-key', step.key));
  return body;
}

function variableSection(variables) {
  const box = el('details', 'proposal-section proposal-variables');
  const title = el('summary', '', t('变量与用途'));
  title.append(el('small', '', String(variables.length)));
  box.append(title);
  for (const v of variables) {
    const row = el('div', 'proposal-variable');
    row.append(el('strong', '', v.key), el('small', '', variableTypes[v.type][1]));
    if (v.desc) row.append(el('span', '', v.desc));
    if (v.defaultValue !== undefined) row.append(el('code', '', t('初始值') + ' · ' + (v.defaultValue || '""')));
    box.append(row);
  }
  return box;
}

function openPreview(data) {
  const dialog = el('dialog', 'agent-data proposal-modal');
  const bar = el('header', 'agent-header');
  const close = action('关闭详情', () => dialog.close(), 'Times');
  bar.append(el('h2', '', t('预览方案')), close);
  const content = el('article', 'agent-card');
  dialog.setAttribute('aria-label', data.proposal.title);
  dialog.append(bar, content);
  renderPlan(content, data, true);
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
  close.focus({ preventScroll: true });
}

export function renderPlan(card, data, enlarged = false) {
  const { proposal, target, catalog, changes = [], showData } = data;
  const { variables, steps, warnings, checks } = proposal;
  const normalized = normalizeSteps(steps, catalog, { remaining: 80 });
  const scope = { variables: [...(target.context.variables ?? []), ...variables.map((v) => ({ name: v.key }))] };
  const stepsUI = [];
  function tree(rows) {
    const box = el('div', 'agent-tree');
    for (const step of rows) {
      const item = el('details', 'agent-step');
      const line = el('summary');
      const info = el('span', 'proposal-step');
      const heading = el('strong');
      heading.append(icon(step.icon, 'fa:Solid_Cube'), step.name);
      info.append(heading);
      const note = purpose(step);
      if (note) info.append(el('span', 'proposal-purpose', note));
      const flow = flowLine(step);
      if (flow.childElementCount) info.append(flow);
      line.title = step.key;
      line.append(el('span', 'proposal-index', displayPath(step.path)), info);
      item.append(line);
      // 脚本和长文本仅在第一次展开时高亮。
      item.ontoggle = () => {
        if (item.open && !item.querySelector('.proposal-fields')) item.append(fields(step, scope));
        updateToggle();
      };
      stepsUI.push(item);
      box.append(item);
      for (const branch of step.branches) {
        const body = tree(branch.steps);
        body.prepend(el('div', 'agent-branch', t(branch.name)));
        box.append(body);
      }
    }
    return box;
  }
  const outline = tree(normalized);
  const header = el('div', 'proposal-header');
  header.append(el('h3', '', proposal.title));
  if (!enlarged) header.append(action('放大预览', () => openPreview(data), 'ExpandAlt'));
  header.append(action('查看 JSON', () => showData('待应用的步骤与变量', { variables, steps })));
  const meta = el('div', 'proposal-meta');
  const status = el('span', 'proposal-status', t('已检查结构，尚未运行'));
  status.prepend(glyph('Check'));
  meta.append(status, el('span', '', t('{0} 个步骤 · 新增 {1} 个变量', stepsUI.length, variables.length)));
  card.append(header, meta);
  if (proposal.description) card.append(el('p', 'proposal-description', proposal.description));
  if (target.hasChildren) card.append(el('p', 'agent-warning', t('替换时会同时移除原步骤内的所有分支。')));
  for (const item of changes) card.append(el('p', 'proposal-correction',
    t('第 {0} 步已将 {1} 修正为 {2}', displayPath(item.path), item.from, item.to)));
  const process = section('执行步骤');
  const toggle = action('展开详情', () => {
    const open = stepsUI.some((row) => !row.open);
    for (const row of stepsUI) row.open = open;
    updateToggle();
  });
  function updateToggle() {
    const all = stepsUI.every((row) => row.open);
    toggle.textContent = t(all ? '收起详情' : '展开详情');
    toggle.setAttribute('aria-expanded', String(all));
  }
  updateToggle();
  process.firstElementChild.append(toggle);
  process.append(outline);
  card.append(process);
  if (variables.length) card.append(variableSection(variables));
  if (warnings.length) {
    const risks = section('运行前检查');
    risks.classList.add('proposal-warnings');
    for (const warning of warnings) risks.append(el('p', '', warning));
    card.append(risks);
  }
  if (checks?.length) {
    const verify = section('手动验证');
    const list = el('ol');
    for (const item of checks) list.append(el('li', '', item));
    verify.append(list, el('small', '', t('输入样例和预期结果由模型给出，请在桌面端验证。')));
    card.append(verify);
  }
}

export function renderFailure(box, issue, repeated, catalog) {
  box.replaceChildren();
  const name = catalog[issue.runner]?.name || issue.runner;
  const heading = el('strong', '', t('第 {0} 步 · {1}', displayPath(issue.path), name));
  heading.prepend(glyph('ExclamationTriangle'));
  box.append(heading, el('p', '', issueText(issue)));
  const details = el('details');
  const address = [issue.address, issue.direction, issue.field].filter(Boolean).join('.');
  details.append(el('summary', '', t('查看校验详情')), el('code', '', address));
  if (issue.mode) details.append(el('code', '', 'mode = ' + issue.mode));
  box.append(details, el('small', '', t(repeated >= 3 ? '已停止重复修正，未改动动作。' : '本轮未修改动作。需求已保留，可编辑后重新发送。')));
}
