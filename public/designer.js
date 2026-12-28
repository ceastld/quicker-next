import { createElement as h, Fragment, lazy, Suspense, useRef, useState } from 'react';
import { Icon, renderInto } from './ui.js';
import { Syntax } from './editor-ui.js';
import { t, locale } from './i18n.js';
import { display, field, flattenSteps, kinds, makeViewer, operationLabel, record, string } from './model.js';
import { PagePreview } from './panels.js';
import { parameterLanguage } from './syntax.js';
import { parameterFields } from './parameter-fields.js';
import { parameterLayout, showParameterCode } from './parameter-code.js';

const FlowPreview = lazy(() => import('./FlowPreview.jsx'));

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

function Heading({ title, description }) {
  return h('div', { className: 'view-section-title' }, h('h3', null, title),
    description && h('p', { className: 'muted' }, description));
}

function Code({ value, language = 'auto', scope, maximum = 240_000 }) {
  const text = display(value);
  return h('pre', { className: 'viewer-code' },
    h(Syntax, { text: text.slice(0, maximum), language, scope }),
    text.length > maximum && '\n… ' + t('请下载完整 JSON 查看剩余内容。'));
}

function PropertyValue({ name, value, scope }) {
  const structured = record(value) || Array.isArray(value);
  if (structured || string(value).includes('\n')) {
    return h('dd', null, h('details', { className: 'property-expand' },
      h('summary', null, structured ? t('展开内容') : value.split('\n')[0].slice(0, 80)),
      h(Code, { value, language: structured ? 'json' : 'auto', scope })));
  }
  const text = display(value) || t('（空）');
  if (/^(defaultValue|summaryExpression)$/i.test(name)) return h('dd', null, h(Syntax, { text, scope }));
  if (/^lastEditTimeUtc$/i.test(name) && typeof value === 'string' && Number.isFinite(Date.parse(value))) {
    const utc = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value + 'Z';
    return h('dd', { title: value }, Number.isFinite(Date.parse(utc)) ? new Date(utc).toLocaleString(locale()) : value);
  }
  return h('dd', null, text);
}

function Properties({ title, data, labels, scope, empty = null }) {
  if (!record(data)) return empty;
  const names = new Map((labels ?? []).map(([key, label]) => [key.toLowerCase(), t(label)]));
  const entries = Object.entries(data).filter(([, value]) => value !== undefined && value !== null);
  if (!entries.length) return empty;
  return h('section', { className: 'property-section' }, title && h('h4', null, title),
    h('dl', { className: 'property-list' }, entries.map(([name, value]) => {
      const label = names.get(name.toLowerCase()) || name;
      return h('div', { key: name }, h('dt', { title: label !== name ? name : undefined }, label),
        h(PropertyValue, { name, value, scope }));
    })));
}

function selected(data, labels) {
  return Object.fromEntries(labels.map(([key]) => [key, field(data, key)]));
}

function DocsLink({ raw }) {
  try {
    if (new URL(raw).origin !== 'https://docs.getquicker.net') return null;
  } catch { return null; }
  return h('a', { className: 'help-link', href: raw, target: '_blank', rel: 'noopener noreferrer' }, t('模块文档 ↗'));
}

function ParamValue({ step, def, scope, direction }) {
  const param = def.param;
  if (param.variable) return h('code', { className: 'binding' },
    h(Syntax, { text: '{' + param.variable + '}', language: 'binding', scope }));
  const choices = field(step.runner?.[direction + 'Enums'], param.key);
  const translated = def.choices?.find(([value]) => String(param.value) === value)?.[1]
    ?? (choices && field(choices, String(param.value)));
  const text = display(param.value);
  const expression = /^\$[=$]/.test(text);
  const language = expression ? 'auto' : record(param.value) || Array.isArray(param.value) ? 'json' : parameterLanguage(step, def);
  if (parameterLayout(text).wide) {
    return h(Fragment, null,
      h('button', { type: 'button', className: 'parameter-action', title: t('放大预览'),
        'aria-label': t('放大预览'), 'aria-haspopup': 'dialog',
        onClick: () => showParameterCode({ label: def.name || def.key, text, language, scope }) },
      h(Icon, { spec: 'fa:Solid_ExpandAlt', className: 'ui-icon' })),
      h(Code, { value: text, language, scope, maximum: 35_000 }));
  }
  return h('code', { className: 'param-value' },
    h(Syntax, { text: translated ? translated + ' · ' + text : text || t('（空）'), language, scope }));
}

function ParamList({ title, step, scope, direction, target }) {
  const call = step.key.toLowerCase() === 'sys:subprogram';
  const params = parameterFields(step, direction, target).filter((def) =>
    (def.param && !(call && direction === 'input' && def.key.toLowerCase() === 'subprogram'))
    || (call && direction === 'input' && /^var:/i.test(def.key) && def.defaultValue != null));
  const labels = step.runner?.[direction + 'Labels'];
  return h('section', { className: 'property-section' }, h('h4', null, title),
    !params.length ? h('p', { className: 'muted' }, t('无')) :
      h('dl', { className: 'param-list' }, params.map((def) =>
        h('div', { key: def.key },
          h('dt', { title: [def.key, def.type, def.description].filter(Boolean).join(' · ') },
            def.name || field(labels, def.key) || def.key),
          h('dd', null, !def.param && h('small', { className: 'param-default' }, t('默认值')),
            h(ParamValue, { step, def: def.param ? def : { ...def, param: { key: def.key, value: def.defaultValue } }, scope, direction }))))));
}

function StepInspector({ row, actions, focusFlow }) {
  const { step, scope, signature, link: target, call } = row;
  const reason = string(field(step.data, 'unsupportedReason'));
  return h(Fragment, null,
    h('div', { className: 'inspector-heading' }, h('p', { className: 'pane-label' }, t('步骤详情')),
      h('button', { type: 'button', onClick: focusFlow, className: 'button text-button small inspector-back' }, t('返回流程'))),
    h('div', { className: 'inspector-title' }, h(Icon, { spec: row.icon, fallback: 'fa:Solid_ArrowRight' }),
      h(Heading, { title: row.title, description: call?.kind || step.key })),
    call && signature?.description && h('p', { className: 'muted inspect-description' }, signature.description),
    call && !target && call.raw && !call.dynamic && h('code', { className: 'unresolved-ref' }, call.raw),
    !call && step.runner?.description && step.runner.description !== step.name
      && h('p', { className: 'muted inspect-description' }, step.runner.description),
    (call?.note || step.note) && h('p', { className: 'inspect-note' }, call?.note || step.note),
    (step.disabled || step.delay > 0) && h('div', { className: 'viewer-badges' },
      step.disabled && h('span', { className: 'badge warning' }, t('已禁用')),
      step.delay > 0 && h('span', { className: 'badge' }, t('延迟 {0} ms', step.delay))),
    target && h('button', { type: 'button', className: 'button secondary follow-link', onClick: () => actions.follow(target) },
      h(Icon, { spec: 'fa:Solid_ExternalLinkAlt', className: 'ui-icon' }), call ? t('打开子程序') : t('查看 {0}', target.title)),
    h(DocsLink, { raw: step.runner?.helpLink }),
    h(ParamList, { title: t('输入参数'), step, scope, direction: 'input', target: signature }),
    h(ParamList, { title: t('输出到变量'), step, scope, direction: 'output', target: signature }),
    step.source && h(Fragment, null, h(Heading, { title: t('代码或脚本行') }),
      h(Code, { value: step.source, language: (step.op || step.key).toLowerCase() === 'script.csharp' ? 'csharp' : 'auto', scope })),
    reason && h('p', { className: 'viewer-warning' }, reason),
    h('details', { className: 'raw-details' }, h('summary', null, t('步骤原始数据')), h(Code, { value: step.data, language: 'json' })));
}

function Flow({ scope, model, state, actions }) {
  if (model.source && scope.path === 'main') {
    const data = field(model.root, 'operationPayload') ?? field(field(model.root, 'operation'), 'operationPayload');
    const labels = [
      ['engine', '执行引擎'], ['languageProfile', '语言配置'], ['apiVersion', 'API 版本'],
      ['minimumHostVersion', '最低主程序版本'], ['timeoutMs', '超时（毫秒）'],
    ];
    return h(Fragment, null, h(Heading, { title: t('脚本源码'), description: operationLabel(model.operationType) }),
      h(Code, { value: model.source, language: 'csharp', scope }),
      h(Properties, { title: t('脚本配置'), data: selected(data, labels), labels }));
  }
  if (!scope.steps.length) return h('p', { className: 'viewer-empty' }, t('这个作用域没有步骤。'));
  return h(Suspense, { fallback: h('p', { className: 'viewer-empty', role: 'status' }, t('正在加载…')) },
    h(FlowPreview, { model, scope, actions, state, Inspector: StepInspector }));
}

const variableLabels = [
  ['key', '变量名'], ['name', '变量名'], ['type', '类型'], ['varType', '类型'], ['customType', '自定义类型'],
  ['defaultValue', '默认值'], ['default', '默认值'], ['isLocked', '锁定'], ['saveState', '保存状态'],
  ['isInput', '输入'], ['isOutput', '输出'], ['desc', '说明'], ['paramName', '参数名称'],
  ['inputParamInfo', '输入配置'], ['outputParamInfo', '输出配置'], ['tableDef', '表定义'], ['group', '分组'],
];

function Variables({ scope }) {
  const groups = new Map();
  for (const variable of scope.variables) {
    const group = variable.group || t('未分组');
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(variable);
  }
  return h(Fragment, null, h(Heading, { title: t('作用域变量'), description: t('{0} · {1} 项', scope.name, scope.variables.length) }),
    !groups.size && h('p', { className: 'viewer-empty' }, t('这个作用域没有变量。')),
    [...groups].map(([group, entries]) => h(Fragment, { key: group },
      groups.size > 1 && h('h4', { className: 'variable-group' }, group),
      h('div', { className: 'variable-list' }, entries.map((v, i) =>
        h('details', { key: i, className: 'variable' },
          h('summary', null, h(Icon, { spec: v.icon, fallback: 'fa:Solid_Tag' }),
            h('code', { className: 'variable-key' }, v.name || t('未命名变量')),
            h('span', { className: 'muted' }, v.type),
            v.flags.map((flag) => h('span', { key: flag, className: 'badge' }, t(flag))),
            v.defaultValue != null && h('span', { className: 'variable-default' }, display(v.defaultValue).replace(/\s+/g, ' ').slice(0, 80))),
          v.description && h('p', { className: 'muted variable-description' }, v.description),
          h(Properties, { data: v.data, labels: variableLabels, scope })))))));
}

function Scopes({ model, state, follow }) {
  return h(Fragment, null,
    h(Heading, { title: t('内嵌子程序'), description: t('{0} 项', model.scopes.length - 1) }),
    h('ul', { className: 'scope-list' }, model.scopes.slice(1).map((entry) => {
      const parent = model.scopes.find((scope) => scope.path === entry.parent);
      return h('li', { key: entry.path },
        h('button', { type: 'button', className: 'scope-row', 'aria-pressed': entry.path === state.scope,
          onClick: () => follow({ scope: entry.path }) },
        h(Icon, { spec: entry.icon, fallback: kinds[2].icon }),
        h('span', { className: 'scope-title' }, h('strong', null, entry.name),
          entry.level > 1 && h('span', { className: 'muted' }, t('在 {0} 内', parent?.name)),
          entry.description && h('span', { className: 'muted' }, entry.description)),
        h('small', { className: 'muted' }, t('{0} 步', flattenSteps(entry.steps).length))));
    })));
}

function Page({ model, actions }) {
  const target = model.alias && actions.items().find((item) => item.type === 11 && item.id.toLowerCase() === model.alias.toLowerCase());
  return h(Fragment, null, h(Heading, { title: t('动作面板'), description: model.positioned ? t('固定位置') : t('跟随排列') }),
    !model.alias ? h(PagePreview, { model, items: actions.items(), open: actions.open })
      : target ? h('button', { className: 'button secondary', type: 'button', onClick: () => actions.open(target.key) },
        t('查看引用动作页 · {0}', target.title))
        : h('p', { className: 'viewer-warning' }, t('所引用的动作页未出现在云端目录。')));
}

function Metadata({ item, model, scope }) {
  const hide = new Set(['id', 'steps', 'variables', 'subprograms', 'operationpayload', 'data',
    'presentation', 'options', 'settings', 'operation', 'actionrecords']);
  if (item.type === 11) return h(Properties, { title: t('动作页属性'), data: { id: item.id, ...selected(model.root, fields.page) },
    labels: [['id', '条目 ID'], ...fields.page] });
  const data = item.type === 2 || scope?.path !== 'main' ? scope.data : model.root;
  const detail = { id: field(data, 'id') ?? item.id, ...Object.fromEntries(Object.entries(record(data) ? data : {})
    .filter(([key]) => !hide.has(key.toLowerCase()))) };
  return h(Fragment, null, h(Heading, { title: t('条目属性') }),
    h(Properties, { title: t('显示属性'), data: model.presentation === model.root ? null : model.presentation, labels: [
      ['title', '标题'], ['description', '说明'], ['icon', '图标规格'],
    ] }),
    h(Properties, { title: t('基本信息'), data: detail, labels: [['id', '条目 ID'], ...fields.basic], scope }),
    h(Properties, { title: t('动作选项'), data: field(data, 'options'), labels: fields.options }),
    h(Properties, { title: t('运行设置'), data: field(data, 'settings'), labels: fields.settings }));
}

function Source({ current }) {
  const [label, setLabel] = useState('复制 JSON');
  async function copy() {
    try {
      await navigator.clipboard.writeText(current.content);
      setLabel('已复制');
    } catch { setLabel('复制失败'); }
  }
  return h(Fragment, null,
    h(Heading, { title: t('云端正文 JSON') }),
    !current.truncated && h('button', { type: 'button', className: 'button secondary', onClick: copy }, t(label)),
    h(Code, { value: current.content, language: 'json' }));
}

function Viewer({ current, model, state, actions }) {
  const { item } = current;
  const advanced = actions.stage() >= 2;
  const tabs = !model ? ['source'] : item.type === 11 ? ['page', 'meta', 'source']
    : [
      ...(item.type === 3 ? ['command'] : []),
      ...(advanced ? ['flow', 'vars', ...(model.scopes.length > 1 ? ['scopes'] : [])] : []),
      'meta', 'source',
    ];
  const [tab, setTab] = useState(tabs.includes(state.tab) ? state.tab : tabs[0]);
  const [path, setPath] = useState(state.scope);
  const scope = model?.scopes?.find((entry) => entry.path === path);
  const picker = useRef(null);
  function follow(target) {
    if (target.key) return actions.open(target.key);
    state.step = state.query = '';
    state.branches.clear();
    state.expanded = new Map();
    state.scope = target.scope;
    setPath(target.scope);
    if (tab === 'scopes') setTab('flow');
    requestAnimationFrame(() => picker.current?.focus());
  }
  function content() {
    switch (tab) {
      case 'source': return h(Source, { current });
      case 'page': return h(Page, { model, actions });
      case 'flow': return h(Flow, { key: locale() + scope.path + '@' + current.references, scope, model, state,
        actions: { ...actions, follow } });
      case 'vars': return h(Variables, { key: scope.path, scope });
      case 'scopes': return h(Scopes, { model, state, follow });
      case 'meta': return h(Metadata, { item, model, scope });
      case 'command': return h(Properties, { title: t('文本指令'), data: selected(model.root, fields.command), labels: fields.command,
        empty: h('p', { className: 'viewer-empty' }, t('此条目没有触发配置。')) });
    }
  }
  return h(Fragment, null,
    h('nav', { className: 'viewer-tabs', 'aria-label': t('查看内容') }, tabs.map((name) =>
      h('button', { key: name, type: 'button', className: 'viewer-tab', 'data-tab': name,
        'aria-pressed': tab === name, onClick: () => setTab(name) }, t(tabNames[name])))),
    h('section', { className: 'viewer-panel', 'aria-label': t(tabNames[tab]) },
      (current.truncated || model?.truncated) && h('p', { className: 'viewer-warning' },
        t('部分内容超过网页预览上限。下载 JSON 可查看完整数据。')),
      !model && !current.truncated && h('p', { className: 'viewer-warning' }, t('正文的格式无法解析，可在源码中查看原始内容。')),
      advanced && scope && model.scopes.length > 1 && ['flow', 'vars', 'meta'].includes(tab)
        && h('label', { className: 'scope-picker' }, t('作用域'),
          h('select', { ref: picker, value: path, onChange: (e) => follow({ scope: e.target.value }) },
            model.scopes.map((entry) => h('option', { key: entry.path, value: entry.path },
              entry.path === 'main' ? t('{0}（主程序）', entry.name) : '　'.repeat(entry.level) + entry.name)))),
      content()));
}

export function createDesigner(container, actions) {
  let current;
  let model;
  let generation = 0;
  const state = { tab: 'flow', scope: 'main', step: '', query: '', branches: new Map(), expanded: new Map() };

  function render() {
    renderInto(container, current && h(Viewer, { key: generation, current, model, actions, state }));
  }

  return {
    refreshReferences() {
      if (!current) return;
      current.references++;
      render();
    },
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
      generation++;
      Object.assign(state, { tab: item.type === 3 ? 'command' : 'flow', scope: 'main', step: '', query: '', expanded: new Map() });
      state.branches.clear();
      current = { item, ...result, catalog, references: 0 };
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
