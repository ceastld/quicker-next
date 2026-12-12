import { t, locale, sourceLabel } from './i18n.js';
import { element as el, icon } from './icons.js';
import { display, displayPath, field, flattenSteps, kinds, makeViewer, operationLabel, record, resolveStepTarget, string } from './model.js';
import { previewPage } from './panels.js';
import { highlight, parameterLanguage } from './syntax.js';
import { parameterFields } from './parameter-fields.js';
import { subprogramTarget } from './subprogram-target.js';
import { stepInputPreview } from './field-editors.js';

const tabNames = {
  flow: '流程预览', vars: '变量', scopes: '子程序', meta: '属性', source: '源码',
  page: '动作面板', command: '触发设置',
};
const fields = {
  basic: [
    ['operationType', '操作类型'], ['useSource', '使用来源版本'], ['externalImport', '由外部导入'],
    ['userLimitation', '使用限制'], ['summaryExpression', '摘要表达式'], ['isProtected', '受保护'],
    ['templateId', '模板 ID'], ['templateRevision', '模板版本'], ['useServerVersion', '使用云端版本'],
    ['sharedId', '分享 ID'], ['lastEditTimeUtc', '最后编辑'],
  ],
  options: [
    ['minQuickerVersion', '最低 Quicker 版本'], ['doNotClosePanel', '运行时保留面板'],
    ['allowScrollTrigger', '允许滚轮触发'], ['contextMenuData', '右键菜单'],
    ['enableEvaluateVariable', '解析变量与表达式'],
  ],
  settings: [
    ['skipWhenStopRunningActions', '停止动作时跳过'], ['skipCheckUpdate', '跳过更新检查'],
    ['autoUpdate', '自动更新'], ['keepInfoWhenUpdate', '更新时保留外观'],
  ],
  page: [
    ['exeFile', '关联程序'], ['exeFullPath', '程序路径'], ['validForMachines', '适用设备'],
    ['aliasOfProfile', '引用动作页'], ['listOrder', '排列顺序'],
  ],
  command: [
    ['cmdText', '触发文本'], ['useRegex', '正则表达式'], ['ignoreCase', '忽略大小写'],
    ['bindingProcessName', '关联程序'], ['group', '分组'], ['triggerKey', '触发键'],
    ['isDisabled', '已禁用'], ['extractFirstMatchGroup', '提取首个捕获组'],
    ['useBackspaceWhenImeOpen', '输入法打开时使用退格键'],
  ],
};

function button(label, handler, className = 'button secondary', glyph = '') {
  const result = el('button', className, label);
  result.type = 'button';
  if (glyph) result.prepend(icon(glyph, glyph, 'ui-icon'));
  result.addEventListener('click', handler);
  return result;
}

function heading(title, description) {
  const header = el('div', 'view-section-title');
  header.append(el('h3', '', title));
  if (description) header.append(el('p', 'muted', description));
  return header;
}

function code(value, language = 'auto', scope, maximum = 240_000) {
  const text = display(value);
  const node = highlight(el('pre', 'viewer-code'), text.slice(0, maximum), language, scope);
  if (text.length > maximum) node.append('\n… ' + t('请下载完整 JSON 查看剩余内容。'));
  return node;
}

function properties(title, data, labels, scope) {
  if (!record(data)) return null;
  const names = new Map((labels ?? []).map(([key, label]) => [key.toLowerCase(), t(label)]));
  const entries = Object.entries(data).filter(([, value]) => value !== undefined && value !== null);
  if (!entries.length) return null;
  const section = el('section', 'property-section');
  const list = el('dl', 'property-list');
  if (title) section.append(el('h4', '', title));
  for (const [key, value] of entries) {
    const row = el('div');
    const label = el('dt', '', names.get(key.toLowerCase()) || key);
    if (label.textContent !== key) label.title = key;
    const content = el('dd');
    const structured = record(value) || Array.isArray(value);
    if (structured || string(value).includes('\n')) {
      const details = el('details', 'property-expand');
      details.append(el('summary', '', structured ? t('展开内容') : value.split('\n')[0].slice(0, 80)),
        code(value, structured ? 'json' : 'auto', scope));
      content.append(details);
    } else if (/^(defaultValue|summaryExpression)$/i.test(key)) {
      highlight(content, display(value) || t('（空）'), 'auto', scope);
    } else if (/^lastEditTimeUtc$/i.test(key) && typeof value === 'string' && Number.isFinite(Date.parse(value))) {
      const utc = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value + 'Z';
      content.textContent = Number.isFinite(Date.parse(utc)) ? new Date(utc).toLocaleString(locale()) : value;
      content.title = value;
    } else {
      content.textContent = display(value) || t('（空）');
    }
    row.append(label, content);
    list.append(row);
  }
  section.append(list);
  return section;
}

function selected(data, labels) {
  return Object.fromEntries(labels.map(([key]) => [key, field(data, key)]));
}

function rawDetails(title, value) {
  const details = el('details', 'raw-details');
  details.append(el('summary', '', title), code(value, 'json'));
  return details;
}

function docsLink(raw) {
  try {
    if (new URL(raw).origin !== 'https://docs.getquicker.net') return null;
  } catch {
    return null;
  }
  const link = el('a', 'help-link', t('模块文档 ↗'));
  link.href = raw;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function getByKey(data, key) {
  return field(data, key);
}

function paramList(title, step, scope, direction, target) {
  const params = parameterFields(step, direction, target).filter((definition) => definition.param);
  const labels = step.runner?.[direction + 'Labels'];
  const enums = step.runner?.[direction + 'Enums'];
  const section = el('section', 'property-section');
  section.append(el('h4', '', title));
  if (!params.length) {
    section.append(el('p', 'muted', t('无')));
    return section;
  }
  const list = el('dl', 'param-list');
  for (const def of params) {
    const param = def.param;
    const label = def.name || getByKey(labels, param.key) || param.key;
    const row = el('div');
    const name = el('dt', '', label);
    name.title = [param.key, def?.type, def?.description].filter(Boolean).join(' · ');
    const value = el('dd');
    if (param.variable) {
      value.append(highlight(el('code', 'binding'), '{' + param.variable + '}', 'binding', scope));
    } else {
      const choices = getByKey(enums, param.key);
      const translated = def.choices?.find(([value]) => String(param.value) === value)?.[1]
        ?? (choices && getByKey(choices, String(param.value)));
      const text = display(param.value);
      const language = record(param.value) || Array.isArray(param.value) ? 'json' : parameterLanguage(step, def ?? param);
      value.append(text.includes('\n') || text.length > 130
        ? code(text, language, scope, 35_000)
        : highlight(el('code', 'param-value'), translated ? translated + ' · ' + text : text || t('（空）'), language, scope));
    }
    row.append(name, value);
    list.append(row);
  }
  section.append(list);
  return section;
}

function inspector(container, step, scope, model, actions) {
  container.replaceChildren();
  const bar = el('div', 'inspector-heading');
  bar.append(el('p', 'pane-label', t('步骤详情')),
    button(t('返回流程'), actions.focusFlow, 'button text-button small inspector-back'));
  container.append(bar);
  if (!step) {
    container.append(el('p', 'muted', t('选择步骤可查看输入、输出和运行配置。')));
    return;
  }
  const header = el('div', 'inspector-title');
  const text = heading(step.name, step.key);
  header.append(icon(step.icon, 'fa:Solid_ArrowRight'), text);
  container.append(header);
  if (step.runner?.description && step.runner.description !== step.name) {
    container.append(el('p', 'muted inspect-description', step.runner.description));
  }
  if (step.note) container.append(el('p', 'inspect-note', step.note));
  const badges = el('div', 'viewer-badges');
  if (step.disabled) badges.append(el('span', 'badge warning', t('已禁用')));
  if (step.delay > 0) badges.append(el('span', 'badge', t('延迟 {0} ms', step.delay)));
  if (badges.children.length) container.append(badges);
  const target = resolveStepTarget(step, scope, model, actions.items());
  if (target) container.append(button(t('查看 {0}', target.title), () => actions.follow(target), 'button secondary follow-link'));
  const link = docsLink(step.runner?.helpLink);
  if (link) container.append(link);
  const callee = subprogramTarget({ step, scope, model, items: actions.items(), loadSubprogram: actions.loadSubprogram });
  const params = (target) => [
    paramList(t('输入参数'), step, scope, 'input', target),
    paramList(t('输出到变量'), step, scope, 'output', target),
  ];
  if (callee?.then) {
    const pending = el('p', 'muted', t('正在读取子程序参数…'));
    container.append(pending);
    callee.then((result) => { if (pending.isConnected) pending.replaceWith(...params(result)); });
  } else container.append(...params(callee));
  if (step.source) {
    const language = (step.op || step.key).toLowerCase() === 'script.csharp' ? 'csharp' : 'auto';
    container.append(heading(t('代码或脚本行')), code(step.source, language, scope));
  }
  const reason = string(field(step.data, 'unsupportedReason'));
  if (reason) container.append(el('p', 'viewer-warning', reason));
  container.append(rawDetails(t('步骤原始数据'), step.data));
}

function matches(step, query) {
  return [step.name, sourceLabel(step.name), step.note, step.key].some((value) => value.toLowerCase().includes(query));
}

function stepHint(step) {
  if (step.note) return step.note;
  const preview = stepInputPreview(step);
  if (preview) return preview.slice(0, 110);
  const sub = step.key.toLowerCase() === 'sys:subprogram';
  const first = step.inputs.find((entry) => !sub || entry.key.toLowerCase() !== 'summary') ?? step.outputs[0];
  if (!first) return '';
  const value = first.variable ? '{' + first.variable + '}' : display(first.value);
  const label = getByKey(step.runner?.inputLabels, first.key) || (sub ? first.key.replace(/^var:/i, '') : first.key);
  return label + ' · ' + value.replace(/\s+/g, ' ').slice(0, 110);
}

function renderFlow(panel, scope, model, state, actions) {
  if (model.source && scope.path === 'main') {
    panel.append(heading(t('脚本源码'), operationLabel(model.operationType)), code(model.source, 'csharp', scope));
    const config = parseScriptConfig(model.root);
    if (config) panel.append(config);
    return;
  }
  if (!scope.steps.length) {
    panel.append(el('p', 'viewer-empty', t('这个作用域没有步骤。')));
    return;
  }
  const all = flattenSteps(scope.steps);
  const toolbar = el('div', 'flow-toolbar');
  const flowPanel = el('section', 'flow-panel');
  flowPanel.setAttribute('aria-label', t('流程'));
  flowPanel.tabIndex = -1;
  const search = el('input');
  search.type = 'search';
  search.value = state.query;
  search.placeholder = t('搜索步骤、模块或备注');
  search.setAttribute('aria-label', t('搜索步骤'));
  const count = el('span', 'figure');
  const flowHeading = el('div', 'flow-heading');
  flowHeading.append(el('h3', '', t('流程')), count);
  const columns = el('div', 'designer-body');
  const tree = el('div', 'flow-tree');
  const details = el('aside', 'step-inspector');
  details.setAttribute('aria-label', t('步骤详情'));
  details.tabIndex = -1;
  columns.append(flowPanel, details);
  let selectedStep = all.find((step) => step.path === state.step) ?? all[0];
  const opened = state.branches;
  const openAll = (open) => {
    for (const details of tree.querySelectorAll('details.flow-branch')) {
      opened.set(details.dataset.path, open);
      details.open = open;
    }
  };
  const controls = el('div', 'flow-utilities');
  controls.append(button(t('展开'), () => openAll(true), 'button text-button small', 'fa:Solid_ExpandAlt'),
    button(t('折叠'), () => openAll(false), 'button text-button small', 'fa:Solid_CompressAlt'));
  controls.children[0].setAttribute('aria-label', t('展开全部分支'));
  controls.children[1].setAttribute('aria-label', t('折叠全部分支'));
  toolbar.append(search, controls);
  flowPanel.append(flowHeading, toolbar, tree);
  panel.append(columns);
  const queryHits = new Set();
  const visible = new Set();
  const inspectorActions = { ...actions, focusFlow: () => flowPanel.focus({ preventScroll: false }) };

  function setSelection(step) {
    state.step = step.path;
    selectedStep = step;
    for (const row of tree.querySelectorAll('.step-row')) {
      row.setAttribute('aria-pressed', String(row.dataset.path === step.path));
    }
    inspector(details, step, scope, model, inspectorActions);
  }

  function makeRows(steps, query, depth = 0) {
    const list = el('ol', 'step-list');
    for (const step of steps) {
      if (query && !visible.has(step)) continue;
      const li = el('li', 'step-block');
      const row = button('', () => {
        setSelection(step);
        if (matchMedia('(max-width: 1000px)').matches) details.focus({ preventScroll: false });
      }, 'step-row');
      row.dataset.path = step.path;
      row.setAttribute('aria-pressed', String(selectedStep.path === step.path));
      const number = el('span', 'step-number', step.path.split('.').at(-1));
      number.title = displayPath(step.path);
      row.append(number, icon(step.icon, 'fa:Solid_ArrowRight'));
      const names = el('span', 'step-name-group');
      names.append(el('strong', 'step-name', step.name));
      const hint = stepHint(step);
      if (hint) names.append(el('span', 'step-hint', hint));
      row.append(names);
      if (step.disabled) row.append(el('span', 'badge warning', t('已禁用')));
      if (queryHits.has(step)) row.classList.add('search-hit');
      li.append(row);
      for (const branch of step.branches) {
        if (query && !branch.steps.some((child) => visible.has(child))) continue;
        const branchView = el('details', 'flow-branch' + (depth > 4 ? ' flat' : ''));
        const path = branch.steps[0].path;
        branchView.dataset.path = path;
        branchView.open = Boolean(query) || (opened.get(path) ?? !step.collapsed);
        branchView.addEventListener('toggle', () => {
          if (!search.value.trim()) opened.set(path, branchView.open);
        });
        const summary = el('summary', 'branch-caption');
        summary.append(el('span', '', branch.name), el('small', 'branch-count', String(branch.steps.length)));
        branchView.append(summary, makeRows(branch.steps, query, depth + 1));
        li.append(branchView);
      }
      list.append(li);
    }
    return list;
  }

  function renderTree() {
    const query = search.value.trim().toLowerCase();
    visible.clear();
    queryHits.clear();
    if (query) {
      const visit = (steps) => {
        for (const step of steps) {
          const hit = matches(step, query);
          if (hit) queryHits.add(step);
          for (const branch of step.branches) visit(branch.steps);
          if (hit || step.branches.some((branch) => branch.steps.some((child) => visible.has(child)))) visible.add(step);
        }
      };
      visit(scope.steps);
    }
    count.textContent = query ? t('{0} / {1} 步', queryHits.size, all.length) : t('{0} 步', all.length);
    tree.replaceChildren(query && !visible.size ? el('p', 'viewer-empty', t('没有匹配的步骤。')) : makeRows(scope.steps, query));
  }
  search.addEventListener('input', () => { state.query = search.value; renderTree(); });
  renderTree();
  inspector(details, selectedStep, scope, model, inspectorActions);
}

function parseScriptConfig(root) {
  const data = field(root, 'operationPayload') ?? field(field(root, 'operation'), 'operationPayload');
  const labels = [
    ['engine', '执行引擎'], ['languageProfile', '语言配置'], ['apiVersion', 'API 版本'],
    ['minimumHostVersion', '最低主程序版本'], ['timeoutMs', '超时（毫秒）'],
  ];
  return properties(t('脚本配置'), selected(data, labels), labels);
}

function renderVariables(panel, scope) {
  const variables = scope.variables;
  panel.append(heading(t('作用域变量'), t('{0} · {1} 项', scope.name, variables.length)));
  if (!variables.length) {
    panel.append(el('p', 'viewer-empty', t('这个作用域没有变量。')));
    return;
  }
  const groups = new Map();
  for (const variable of variables) {
    const group = variable.group || t('未分组');
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(variable);
  }
  for (const [group, entries] of groups) {
    if (groups.size > 1) panel.append(el('h4', 'variable-group', group));
    const list = el('div', 'variable-list');
    for (const variable of entries) {
      const details = el('details', 'variable');
      const summary = el('summary');
      summary.append(icon(variable.icon, 'fa:Solid_Tag'), el('code', 'variable-key', variable.name || t('未命名变量')),
        el('span', 'muted', variable.type));
      for (const flag of variable.flags) summary.append(el('span', 'badge', t(flag)));
      if (variable.defaultValue != null) {
        const value = display(variable.defaultValue).replace(/\s+/g, ' ');
        summary.append(el('span', 'variable-default', value.slice(0, 80)));
      }
      const data = properties('', variable.data, [
        ['key', '变量名'], ['name', '变量名'], ['type', '类型'], ['varType', '类型'], ['customType', '自定义类型'],
        ['defaultValue', '默认值'], ['default', '默认值'], ['isLocked', '锁定'], ['saveState', '保存状态'],
        ['isInput', '输入'], ['isOutput', '输出'], ['desc', '说明'], ['paramName', '参数名称'],
        ['inputParamInfo', '输入配置'], ['outputParamInfo', '输出配置'], ['tableDef', '表定义'], ['group', '分组'],
      ], scope);
      details.append(summary);
      if (variable.description) details.append(el('p', 'muted variable-description', variable.description));
      if (data) details.append(data);
      list.append(details);
    }
    panel.append(list);
  }
}

function renderScopes(panel, model, state, follow) {
  const list = el('ul', 'scope-list');
  for (const entry of model.scopes.slice(1)) {
    const li = el('li');
    const row = button('', () => follow({ scope: entry.path }), 'scope-row');
    row.setAttribute('aria-pressed', String(entry.path === state.scope));
    const parent = model.scopes.find((scope) => scope.path === entry.parent);
    row.append(icon(entry.icon, kinds[2].icon));
    const title = el('span', 'scope-title');
    title.append(el('strong', '', entry.name));
    if (entry.level > 1) title.append(el('span', 'muted', t('在 {0} 内', parent?.name)));
    if (entry.description) title.append(el('span', 'muted', entry.description));
    row.append(title, el('small', 'muted', t('{0} 步', flattenSteps(entry.steps).length)));
    li.append(row);
    list.append(li);
  }
  panel.append(heading(t('内嵌子程序'), t('{0} 项', list.children.length)), list);
}

function renderPage(panel, model, actions) {
  const detail = model.positioned ? t('固定位置') : t('跟随排列');
  panel.append(heading(t('动作面板'), detail));
  if (model.alias) {
    const target = actions.items().find((item) => item.type === 11 && item.id.toLowerCase() === model.alias.toLowerCase());
    if (target) panel.append(button(t('查看引用动作页 · {0}', target.title), () => actions.open(target.key)));
    else panel.append(el('p', 'viewer-warning', t('所引用的动作页未出现在云端目录。')));
  }
  if (!model.alias) previewPage(panel, model, actions.items(), actions.open);
}

function renderMeta(panel, item, model, scope) {
  const hide = new Set(['id', 'steps', 'variables', 'subprograms', 'operationpayload', 'data',
    'presentation', 'options', 'settings', 'operation', 'actionrecords']);
  if (item.type === 11) {
    const details = properties(t('动作页属性'), { id: item.id, ...selected(model.root, fields.page) }, [['id', '条目 ID'], ...fields.page]);
    if (details) panel.append(details);
    return;
  }
  const data = item.type === 2 || scope?.path !== 'main' ? scope.data : model.root;
  const detail = { id: field(data, 'id') ?? item.id, ...Object.fromEntries(Object.entries(record(data) ? data : {})
    .filter(([key]) => !hide.has(key.toLowerCase()))) };
  const sections = [
    properties(t('显示属性'), model.presentation === model.root ? null : model.presentation, [
      ['title', '标题'], ['description', '说明'], ['icon', '图标规格'],
    ]),
    properties(t('基本信息'), detail, [['id', '条目 ID'], ...fields.basic], scope),
    properties(t('动作选项'), field(data, 'options'), fields.options),
    properties(t('运行设置'), field(data, 'settings'), fields.settings),
  ];
  panel.append(heading(t('条目属性')), ...sections.filter(Boolean));
}

export function createDesigner(container, actions) {
  let current;
  let model;
  const state = { tab: 'flow', scope: 'main', step: '', query: '', branches: new Map() };

  function follow(target) {
    if (target.key) {
      actions.open(target.key);
      return;
    }
    state.tab = 'flow';
    state.scope = target.scope;
    state.step = state.query = '';
    state.branches.clear();
    render();
    container.querySelector('.scope-picker select')?.focus();
  }

  function renderSource(panel) {
    panel.append(heading(t('云端正文 JSON')));
    if (!current.truncated) {
      const copy = button(t('复制 JSON'), async () => {
        try {
          await navigator.clipboard.writeText(current.content);
          copy.textContent = t('已复制');
        } catch {
          copy.textContent = t('复制失败');
        }
      });
      panel.append(copy);
    }
    panel.append(code(current.content, 'json'));
  }

  function render() {
    if (!current) {
      container.replaceChildren();
      return;
    }
    const { item } = current;
    const advanced = actions.stage() >= 2;
    const tabs = !model ? ['source'] : item.type === 11 ? ['page', 'meta', 'source']
      : [
        ...(item.type === 3 ? ['command'] : []),
        ...(advanced ? ['flow', 'vars', ...(model.scopes.length > 1 ? ['scopes'] : [])] : []),
        'meta', 'source',
      ];
    if (!tabs.includes(state.tab)) state.tab = tabs[0];
    const nav = el('nav', 'viewer-tabs');
    nav.setAttribute('aria-label', t('查看内容'));
    for (const tab of tabs) {
      const choice = button(t(tabNames[tab]), () => {
        state.tab = tab;
        render();
        container.querySelector('[data-tab="' + tab + '"]')?.focus();
      }, 'viewer-tab');
      choice.dataset.tab = tab;
      choice.setAttribute('aria-pressed', String(tab === state.tab));
      nav.append(choice);
    }
    const panel = el('section', 'viewer-panel');
    panel.setAttribute('aria-label', t(tabNames[state.tab]));
    container.replaceChildren(nav, panel);
    const scope = model?.scopes?.find((entry) => entry.path === state.scope);
    if (current.truncated || model?.truncated) panel.append(el('p', 'viewer-warning',
      t('部分内容超过网页预览上限。下载 JSON 可查看完整数据。')));
    if (!model && !current.truncated) panel.append(el('p', 'viewer-warning', t('正文的格式无法解析，可在源码中查看原始内容。')));
    if (advanced && scope && model.scopes.length > 1 && ['flow', 'vars', 'meta'].includes(state.tab)) {
      const label = el('label', 'scope-picker', t('作用域'));
      const selector = el('select');
      for (const entry of model.scopes) {
        const label = entry.path === 'main' ? t('{0}（主程序）', entry.name) : '　'.repeat(entry.level) + entry.name;
        const choice = el('option', '', label);
        choice.value = entry.path;
        choice.selected = entry.path === state.scope;
        selector.append(choice);
      }
      selector.addEventListener('change', () => {
        state.scope = selector.value;
        state.step = state.query = '';
        state.branches.clear();
        render();
        container.querySelector('.scope-picker select')?.focus();
      });
      label.append(selector);
      panel.append(label);
    }
    switch (state.tab) {
      case 'source': renderSource(panel); break;
      case 'page': renderPage(panel, model, actions); break;
      case 'flow': renderFlow(panel, scope, model, state, { ...actions, follow }); break;
      case 'vars': renderVariables(panel, scope); break;
      case 'scopes': renderScopes(panel, model, state, follow); break;
      case 'meta': renderMeta(panel, item, model, scope); break;
      case 'command': {
        const section = properties(t('文本指令'), selected(model.root, fields.command), fields.command);
        if (section) panel.append(section);
        else panel.append(el('p', 'viewer-empty', t('此条目没有触发配置。')));
        break;
      }
    }
  }

  return {
    refreshLanguage(catalog = current?.catalog) {
      if (!current) return;
      const scroll = [...container.querySelectorAll('.viewer-panel,.flow-tree,.step-inspector,.viewer-code')]
        .map((node) => [node.scrollTop, node.scrollLeft]);
      const opened = [...container.querySelectorAll('details:not(.flow-branch)')].map((node) => node.open);
      current.catalog = catalog;
      model = current.truncated ? null : makeViewer(current.item, current.content, catalog);
      render();
      container.querySelectorAll('details:not(.flow-branch)').forEach((node, i) => { node.open = Boolean(opened[i]); });
      container.querySelectorAll('.viewer-panel,.flow-tree,.step-inspector,.viewer-code').forEach((node, i) => {
        if (scroll[i]) [node.scrollTop, node.scrollLeft] = scroll[i];
      });
    },
    outline() {
      return (model?.scopes ?? []).slice(1).map(({ path, name, level, icon }) => ({ path, name, level, icon }));
    },
    set(item, result, catalog) {
      Object.assign(state, { tab: item.type === 3 ? 'command' : 'flow', scope: 'main', step: '', query: '' });
      state.branches.clear();
      current = { item, ...result, catalog };
      model = result.truncated ? null : makeViewer(item, result.content, catalog);
      render();
      return model?.presentation;
    },
    clear() {
      current = model = null;
      render();
    },
  };
}
