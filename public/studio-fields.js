import { createElement as h, Fragment, useLayoutEffect, useRef, useState } from 'react';
import { Icon, renderInto, unmountFrom } from './ui.js';
import { Dropdown, Field, NativeField, Toggle, Tool } from './editor-ui.js';
import { t } from './i18n.js';
import { element as el, icon, iconChoices } from './icons.js';
import { field, normalizeSteps, record, string, variableTypes } from './model.js';
import { put, readJson, setParam, setVariable } from './studio-model.js';
import { parameterLanguage, syntaxEditor } from './syntax.js';
import { stepInputEditor } from './field-editors.js';
import { bindingEditor, inputMode, parameterChoices } from './parameter-menu.js';
import { parameterFields } from './parameter-fields.js';
import { parameterEditor } from './parameter-code.js';
import { subprogramTarget } from './subprogram-target.js';
import { keyEditor } from './key-editor.js';
import { processPicker } from './process-picker.js';
import { trackDraft, trackField } from './editor-guards.js';

export function tool(title, glyph, click, className = 'st-tool', hideText = false) {
  const button = el('button', className);
  button.type = 'button';
  button.title = title;
  button.setAttribute('aria-label', title);
  if (glyph) button.append(icon('fa:Solid_' + glyph, 'fa:Solid_Circle', 'ui-icon'));
  if (!hideText) button.append(el('span', '', title));
  button.addEventListener('click', click);
  return button;
}

export function select(label, values, selected, change) {
  const input = el('select');
  input.setAttribute('aria-label', label);
  for (const [value, text] of values) input.append(new Option(text, value));
  if (selected != null && !Array.from(input.options).some((option) => option.value === String(selected))) {
    input.append(new Option(String(selected), selected));
  }
  input.value = selected ?? '';
  input.addEventListener('change', () => change(input.value, input));
  return input;
}

export function control(label, input, hint) {
  const wrap = el(input.matches('.process-picker,.key-field') ? 'div' : 'label', 'st-field');
  wrap.append(el('span', '', label), input);
  if (hint) wrap.append(el('small', 'st-hint', hint));
  return wrap;
}

export function textInput(label, value, change, rows = 0) {
  const input = el(rows ? 'textarea' : 'input');
  if (rows) input.rows = rows;
  input.value = value ?? '';
  input.setAttribute('aria-label', label);
  input.addEventListener('input', () => change(input.value, input));
  return input;
}

export function check(label, value, change) {
  const wrap = el('label', 'st-check');
  const input = el('input');
  input.type = 'checkbox';
  input.checked = value === true;
  input.addEventListener('change', () => change(input.checked));
  wrap.append(input, el('span', '', label));
  return wrap;
}

export function dialog(title, onSubmit, submitLabel = t('确定')) {
  const modal = document.getElementById('studio-dialog');
  const header = el('div', 'dialog-header');
  const heading = el('h2', '', title);
  heading.id = 'st-dialog-title';
  const close = () => modal.close();
  header.append(heading, tool(t('关闭'), 'Times', close, 'st-tool', true));
  const form = el('form');
  const body = el('div', 'st-dialog-body');
  const error = el('p', 'notice error');
  error.hidden = true;
  error.setAttribute('role', 'alert');
  form.append(body, error);
  if (onSubmit) {
    const footer = el('div', 'dialog-footer');
    const submit = el('button', 'button primary', submitLabel);
    submit.type = 'submit';
    footer.append(tool(t('取消'), '', close), submit);
    form.append(footer);
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!onSubmit) return;
    try {
      if (onSubmit() !== false) close();
    } catch (reason) {
      error.textContent = reason.message;
      error.hidden = false;
    }
  };
  const previous = modal.querySelector('.st-dialog-body');
  if (previous) unmountFrom(previous);
  modal.replaceChildren(header, form);
  if (!modal.open) modal.showModal();
  return body;
}

export function renderDialog(body, view) {
  const modal = body.closest('dialog');
  function cleanup() {
    // 关闭后立刻打开另一个弹窗时，原来的 close 事件可能稍后才送达。
    if (modal.open && body.isConnected) return;
    modal.removeEventListener('close', cleanup);
    unmountFrom(body);
  }
  modal.addEventListener('close', cleanup);
  renderInto(body, view);
}

function VariableFields({ scope, previous, data }) {
  const nameKey = field(data, 'key') == null && field(data, 'name') != null ? 'name' : 'key';
  const typeKey = field(data, 'varType') != null && field(data, 'type') == null ? 'varType' : 'type';
  const [type, setType] = useState(field(data, typeKey) ?? 0);
  const enumName = typeof type === 'string' && Number.isNaN(Number(type));
  const options = Object.entries(variableTypes).map(([id, [key, label]]) =>
    [enumName ? key : id, key === label ? label : label + ' · ' + key]);
  const defaultKey = field(data, 'defaultValue') == null && field(data, 'default') != null ? 'default' : 'defaultValue';
  const [flags, setFlags] = useState({});
  const [info] = useState(() => field(data, 'inputParamInfo') ?? {});
  const flag = (object, key, label) => h(Toggle, { key, label: t(label), value: flags[key] ?? field(object, key),
    onEdit(value) {
      put(object, key, value);
      if (object === info) put(data, 'inputParamInfo', info);
      setFlags((prev) => ({ ...prev, [key]: value }));
    } });
  return h(Fragment, null,
    h('div', { className: 'st-two' },
      h(Field, { label: t('变量名'), value: previous?.name ?? data.key, required: true, onEdit: (value) => put(data, nameKey, value.trim()) }),
      h(Dropdown, { label: t('类型'), name: t('变量类型'), options, value: type, onEdit(value) {
        const next = enumName ? value : Number(value);
        put(data, typeKey, next);
        setType(next);
      } })),
    h(NativeField, { label: t('默认值'), create() {
      const value = field(data, defaultKey) ?? '';
      const write = (next) => put(data, defaultKey, next);
      return /^(7|keyboard)$/i.test(type) && typeof value === 'string' && !/^\$[=$]/.test(value)
        ? keyEditor({ mode: 'sequence', value, label: t('默认值'), onChange: write })
        : syntaxEditor(textInput(t('默认值'), value, write, 2), 'auto', scope);
    } }),
    [['desc', t('说明'), 2, 'description'], ['group', t('分组')], ['paramName', t('参数显示名')]].map(([key, label, rows, alias]) => {
      const target = alias && field(data, key) == null && field(data, alias) != null ? alias : key;
      return h(Field, { key, label, value: field(data, target), rows, onEdit: (value) => put(data, target, value),
        hint: key === 'paramName' ? t('调用子程序时显示，留空使用变量名。') : '' });
    }),
    h('div', { className: 'st-flags' },
      flag(data, 'isInput', '输入参数'), flag(data, 'isOutput', '输出参数'), flag(data, 'saveState', '持久化'), flag(data, 'isLocked', '锁定')),
    record(info) && h('details', { className: 'st-input-options', hidden: !field(data, 'isInput'), open: !!field(info, 'selectionItems') },
      h('summary', null, t('输入参数选项')),
      h(Field, { label: t('下拉选项'), value: field(info, 'selectionItems'), rows: 3, spellCheck: false,
        hint: t('每行一项，按“显示名|值”填写。'), onEdit(value) {
          put(info, 'selectionItems', value);
          put(data, 'inputParamInfo', info);
        } }),
      h('div', { className: 'st-flags' }, flag(info, 'onlyUseSelect', '仅允许选择'), flag(info, 'multiLine', '多行输入'),
        flag(info, 'isRequired', '必填'))));
}

export function editVariable(scope, previous, commit, model, initial = {}) {
  const data = previous ? readJson(JSON.stringify(previous.data)) : { key: '', type: 0, ...initial };
  const body = dialog(previous ? t('编辑变量') : t('新建变量'), () => {
    commit(() => setVariable(scope, previous?.data, data, model));
  });
  const original = JSON.stringify(data);
  trackDraft(body, () => JSON.stringify(data) !== original);
  renderDialog(body, h(VariableFields, { scope, previous, data }));
  const name = body.querySelector('input');
  name.focus();
  name.select();
}

function IconPicker({ initial, update }) {
  const [chosen, setChosen] = useState(initial);
  const [color, setColor] = useState(initial.match(/:([#][0-9a-f]{6})$/i)?.[1] ?? '#2874cf');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(120);
  const grid = useRef(null);
  const matches = iconChoices(query);
  function select(spec) {
    setChosen(spec);
    update(spec);
  }
  return h(Fragment, null,
    h('div', { className: 'st-icon-preview' },
      h('span', null, h(Icon, { spec: chosen, fallback: 'fa:Solid_Bolt', className: 'large' })),
      h('input', { 'aria-label': t('图标规格'), value: chosen, onChange: (e) => select(e.target.value) }),
      h('input', { type: 'color', 'aria-label': t('图标颜色'), value: color, disabled: !/^(qk|fa):/i.test(chosen),
        onChange(e) {
          setColor(e.target.value);
          select(chosen.replace(/:#[0-9a-f]+$/i, '') + ':' + e.target.value);
        } })),
    h('input', { autoFocus: true, 'aria-label': t('搜索图标'), placeholder: t('搜索图标，如试管、文件夹、star'),
      onInput(e) {
        setQuery(e.currentTarget.value);
        setLimit(120);
        grid.current.scrollTop = 0;
      } }),
    h('div', { className: 'st-icon-grid', ref: grid },
      matches.slice(0, limit).map((entry) => h('button', {
        key: entry, title: entry, 'aria-label': entry, type: 'button', className: 'st-icon-option',
        onClick: () => select(/^(qk|fa):/.test(entry) ? entry + ':' + color : entry),
      }, h(Icon, { spec: entry }))),
      !matches.length && h('p', { className: 'muted' }, t('无匹配图标'))),
    matches.length > limit && h(Tool, { label: t('显示更多'), glyph: 'Plus', onClick: () => setLimit(limit + 120) }));
}

function chooseIcon(value, apply) {
  let chosen = value || 'fa:Solid_Bolt';
  const body = dialog(t('选择图标'), () => apply(chosen), t('使用图标'));
  const original = chosen;
  trackDraft(body, () => chosen !== original);
  renderDialog(body, h(IconPicker, { initial: chosen, update: (value) => { chosen = value; } }));
}

export function Appearance({ doc, scope, commit, title }) {
  const local = Boolean(scope?.parent) || doc.type === 2;
  const data = local ? scope.data : field(doc.root, 'presentation') ?? doc.root;
  const nameKey = local ? 'name' : doc.type === 3 ? 'cmdText' : 'title';
  const fallback = local ? 'fa:Solid_Cubes' : 'fa:Solid_Bolt';
  const changeIcon = () => chooseIcon(field(data, 'icon') || fallback, (value) => commit(() => put(data, 'icon', value)));
  const fields = [[nameKey, doc.type === 3 ? t('触发文本') : t('名称')], ['description', t('说明'), 4]];
  if (local) fields.push(['summaryExpression', t('摘要表达式'), 2]);
  return h(Fragment, null,
    doc.type !== 3 && h('div', { className: 'st-look' },
      h('button', { type: 'button', title: t('更换图标'), 'aria-label': t('更换图标'), className: 'st-look-icon', onClick: changeIcon },
        h(Icon, { spec: field(data, 'icon'), fallback, className: 'large' })),
      h('div', null, h('strong', null, title), h('p', { className: 'muted' }, t('点击图标更换')))),
    fields.map(([key, label, rows]) => {
      const onEdit = (value, input) => commit(() => put(data, key, value), input);
      const value = field(data, key);
      return key === 'summaryExpression'
        ? h(NativeField, { key, label, create: () => syntaxEditor(textInput(label, value, onEdit, rows), 'auto', scope) })
        : h(Field, { key, label, value, rows, onEdit });
    }));
}

export function Settings({ doc, scope, commit, items, scenes }) {
  const { root } = doc;
  const change = (object, key) => (value, input) => commit(() => put(object, key, value), input);
  const processField = (key, label, kind) => h(NativeField, { label, create: () => processPicker({
    label, value: string(field(root, key)), kind, items, scenes, onChange: change(root, key),
  }) });
  const flag = (object, key, label, fallback = false) =>
    h(Toggle, { key, label, value: field(object, key) ?? fallback, onEdit: change(object, key) });
  function page() {
    const arrangeKey = field(root, 'arrangeType') !== undefined ? 'arrangeType' : 'actionArrangeType';
    const arrangement = field(root, arrangeKey);
    const followed = arrangement === 1 || string(arrangement).toLowerCase() === 'followed';
    return h(Fragment, null,
      h('h3', null, t('动作页设置')),
      h(Dropdown, { label: t('排列方式'), options: [['0', t('固定位置')], ['1', t('跟随排列')]],
        value: followed ? '1' : '0', hint: t('跟随排列会跳过空位，调整位置时按显示顺序保存。'),
        onEdit: (value) => change(root, arrangeKey)(typeof arrangement === 'string' ? (value === '1' ? 'Followed' : 'Positioned') : Number(value)) }),
      (field(root, 'exeFile') == null || typeof field(root, 'exeFile') === 'string') && processField('exeFile', t('关联程序'), 'exe'),
      [['exeFullPath', t('程序路径')], ['validForMachines', t('适用设备')]].map(([key, label]) =>
        (field(root, key) == null || typeof field(root, key) === 'string') &&
          h(Field, { key, label, value: field(root, key), onEdit: change(root, key) })));
  }
  function section([name, label, entries]) {
    const object = field(root, name) ?? {};
    if (!record(object)) return h('h3', { key: name }, label);
    const write = (key) => (value, input) => commit(() => {
      put(object, key, value);
      put(root, name, object);
    }, input);
    return h(Fragment, { key: name }, h('h3', null, label),
      entries.map(([key, label]) => h(Toggle, { key, label, value: field(object, key), onEdit: write(key) })),
      name === 'options' && [['minQuickerVersion', t('最低版本')], ['contextMenuData', t('右键菜单'), 4]].map(([key, label, rows]) =>
        (field(object, key) == null || typeof field(object, key) === 'string') &&
          h(Field, { key, label, rows, value: field(object, key), onEdit: write(key) })));
  }
  return h(Fragment, null,
    doc.type === 3 && h(Fragment, null,
      h('h3', null, t('触发设置')),
      [['cmdText', t('触发文本')], ['group', t('分组')]].map(([key, label]) =>
        h(Field, { key, label, value: field(root, key), onEdit: change(root, key) })),
      processField('bindingProcessName', t('绑定进程'), 'list'),
      flag(root, 'useRegex', t('正则表达式')), flag(root, 'ignoreCase', t('忽略大小写')), flag(root, 'isDisabled', t('禁用指令'))),
    doc.type === 11 && page(),
    doc.composite && h(Fragment, null,
      h('h3', null, t('程序设置')),
      !scope.parent && doc.type === 1 && flag(scope.data, 'limitSingleInstance', t('限制同时运行多个实例'), true),
      h(NativeField, { label: t('摘要表达式'), create: () => syntaxEditor(textInput(t('摘要表达式'),
        field(scope.data, 'summaryExpression'), change(scope.data, 'summaryExpression'), 3), 'auto', scope) })),
    doc.type === 1 && !scope?.parent && [
      ['options', t('动作选项'), [['doNotClosePanel', t('运行后保留面板')], ['allowScrollTrigger', t('允许滚轮触发')],
        ['enableEvaluateVariable', t('解析变量与表达式')]]],
      ['settings', t('更新与运行'), [['skipWhenStopRunningActions', t('停止动作时跳过')], ['skipCheckUpdate', t('跳过更新检查')],
        ['autoUpdate', t('自动更新')], ['keepInfoWhenUpdate', t('更新时保留外观')]]],
    ].map(section));
}

function bindingInitial(scope, definition, suggested = '') {
  const type = Object.entries(variableTypes).find(([, [key]]) => key === definition.type);
  const stem = suggested.trim() || definition.name || definition.key;
  let name = stem;
  let suffix = 2;
  while (scope.variables.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) {
    name = stem + suffix++;
  }
  return { key: name, type: Number(type?.[0] ?? 0) };
}

function ParamControl({ definition, direction, context }) {
  const { key, name, description, param, type, defaultValue, required } = definition;
  const { step, commit, model, items, scope } = context;
  const label = name || key;
  const target = param?.key ?? key;
  let value = param?.value ?? defaultValue ?? '';
  const choices = direction === 'input' ? parameterChoices(definition, context) : [];

  function write(mode, next, input) {
    if (input) value = next;
    commit(() => setParam(step.data, direction, target, mode, next), input);
  }
  function create(suggested = '') {
    if (context.createBinding) return context.createBinding(definition, direction, suggested);
    editVariable(scope, null, (mutate) => commit(() => {
      mutate();
      const variable = field(scope.data, 'variables').at(-1);
      setParam(step.data, direction, target, 'variable', variable.key);
    }), model, bindingInitial(scope, definition, suggested));
  }
  function makeEditor(manual, heading) {
    const expression = inputMode('', value) === 'expression';
    const change = (next, input) => write('value', next, input);
    if (!expression && !definition.choices) {
      const editor = stepInputEditor({ runner: step.key, key, label, value, type, items, scenes: context.scenes, onChange: change });
      if (editor) return editor;
    }
    if (!expression && choices.length && !manual) return null;
    if (typeof value === 'object') {
      return tool(t('编辑 {0} JSON', label), 'Code', () => {
        const editor = el('textarea', 'st-code');
        editor.setAttribute('aria-label', label + ' JSON');
        editor.value = JSON.stringify(value, null, 2);
        dialog(label, () => write('value', readJson(editor.value))).append(syntaxEditor(editor, 'json'));
        trackField(editor);
        editor.focus();
      });
    }
    const template = string(value).startsWith('$$');
    const language = expression || template ? 'auto' : parameterLanguage(step, definition);
    // 原生单行 input 在触发 input 事件前已删除粘贴内容的换行，无法再恢复表达式。
    const multiline = definition.multiLine ?? ['Text', 'Any'].includes(type);
    const input = textInput(label, value, change, multiline ? 2 : 1);
    if (defaultValue != null) input.placeholder = String(defaultValue);
    return parameterEditor(input, language, scope, heading);
  }
  function mount(host) {
    if (!host) return;
    const heading = host.firstElementChild;
    const binding = bindingEditor({ definition, direction, scope, choices, read: () => value, write, create,
      makeEditor: (manual) => makeEditor(manual, heading) });
    heading.after(binding);
    return () => {
      binding.remove();
      heading.querySelector('.parameter-tools')?.remove();
    };
  }
  const createOnDoubleClick = direction === 'output' && !param?.variable;
  return h('div', { className: 'st-param', ref: mount },
    h('div', { className: 'st-param-heading' },
      h('span', { title: createOnDoubleClick ? t('双击新建并绑定变量') : key,
        onDoubleClick: createOnDoubleClick ? () => create() : undefined }, label + (required ? ' *' : ''))),
    description && description !== name && h('small', { className: 'st-hint' }, description));
}

function StepParameters({ context, target, empty }) {
  const [resolved, setResolved] = useState(null);
  useLayoutEffect(() => {
    if (!target?.then) return;
    let active = true;
    target.then((value) => { if (active) setResolved({ target, value }); });
    return () => { active = false; };
  }, [target]);
  if (target?.then && resolved?.target !== target) return h('p', { className: 'st-hint' }, t('正在读取子程序参数…'));
  const signature = target?.then ? resolved.value : target;
  const groups = ['input', 'output'].map((direction) => ({
    direction, definitions: parameterFields(context.step, direction, signature),
  })).filter(({ definitions }) => definitions.length);
  const { collapsed = new Set() } = context;
  return h(Fragment, null,
    target?.then && !signature && h('p', { className: 'st-hint' }, t('未取得子程序定义，已显示原参数名。')),
    !groups.length ? empty : groups.map(({ direction, definitions }) => {
      const fields = h('div', { className: 'st-param-list' },
        definitions.map((definition) => h(ParamControl, { key: definition.key, definition, direction, context })));
      if (groups.length === 1 && definitions.length === 1 && direction === 'input') {
        return h('div', { key: direction, className: 'st-single-param' }, fields);
      }
      return h('details', { key: direction, className: 'step-section', open: !collapsed.has(direction),
        onToggle: (event) => {
          if (event.currentTarget.open) collapsed.delete(direction);
          else collapsed.add(direction);
        } },
      h('summary', { className: 'st-section-title' },
        direction === 'input' ? t('输入参数') : t('输出变量'),
        h('small', null, definitions.length),
        h('span', { 'aria-hidden': true }, definitions.map((def) => def.name || def.key).join(' · '))),
      fields);
    }));
}

function StepNote({ step, commit }) {
  const note = field(step.data, 'remark') != null && field(step.data, 'note') == null ? 'remark' : 'note';
  return h(Field, { label: t('步骤备注'), value: step.note,
    onEdit: (value, input) => commit(() => put(step.data, note, value), input) });
}

function StepDelay({ step, commit }) {
  return h(Field, { label: t('延迟（毫秒）'), 'aria-label': t('执行后延迟（毫秒）'), value: step.delay ?? 0,
    type: 'number', min: 0, max: 2147483647, onEdit(value, input) {
      if (input.validity.valid) commit(() => put(step.data, 'delayMs', Number(value)), input);
    } });
}

export function StepFields({ context, edit }) {
  const { step, commit, goScope, target } = context;
  if (!step) return h('p', { className: 'st-empty' }, t('选择步骤编辑参数，或点击「添加步骤」搜索模块、子程序或交给 Agent。'));
  return h(Fragment, null,
    h('div', { className: 'st-step-heading' },
      h(Icon, { spec: step.icon, fallback: 'fa:Solid_Cube' }),
      h('div', null, h('h3', null, step.name),
        step.runner?.description !== step.name && h('p', { className: 'st-hint' }, step.runner?.description || step.key)),
      h(Tool, { label: t('弹窗编辑步骤'), glyph: 'ExpandAlt', onClick: edit, iconOnly: true })),
    target?.path && target.path !== 'main' && h(Tool, { label: t('编辑子程序 · {0}', target.name), glyph: 'Cubes',
      onClick: () => goScope(target.path), className: 'st-tool st-tint' }),
    h(StepNote, { step, commit }),
    h(StepParameters, { context, target }),
    h('h4', { className: 'st-section-title' }, t('运行设置')),
    h(StepDelay, { step, commit }),
    h(Toggle, { label: t('禁用此步骤'), value: step.disabled, onEdit: context.toggleDisabled }),
    h(Tool, { label: t('编辑步骤 JSON'), glyph: 'Code', onClick: context.editStepJson, className: 'st-tool st-tint' }));
}

function StepDialog({ context, target, addVariable, editJson, dismiss, apply, close }) {
  const { step, commit } = context;
  const description = step.runner?.description;
  const showDescription = description && description !== step.name;
  const follow = target?.path && target.path !== 'main';
  const disable = (disabled) => {
    const enabled = field(step.data, 'enabled');
    if (enabled !== undefined) put(step.data, 'enabled', !disabled);
    if (enabled === undefined || field(step.data, 'disabled') !== undefined) put(step.data, 'disabled', disabled);
  };
  return h(Fragment, null,
    h('header', null,
      h(Icon, { spec: step.icon, fallback: 'fa:Solid_Cube' }),
      h('h2', { id: 'step-dialog-title' }, t('编辑步骤 · {0}', step.name)),
      h(Tool, { label: t('新建变量'), glyph: 'Plus', onClick: () => addVariable() }),
      h(Tool, { label: t('编辑步骤 JSON'), glyph: 'Code', iconOnly: true, onClick: editJson }),
      h(Tool, { label: t('关闭步骤编辑'), glyph: 'Times', iconOnly: true, onClick: dismiss })),
    h('div', { className: 'step-editor-body' },
      showDescription && h('p', { className: 'st-hint' }, description),
      follow && h(Tool, { label: t('应用并打开子程序 · {0}', target.name), glyph: 'Cubes', className: 'st-link', onClick: () => apply(target.path) }),
      h(StepParameters, { context, target, empty: !showDescription && !follow && h('p', { className: 'muted' }, t('此步骤没有输入或输出参数。')) })),
    h('p', { className: 'notice error', role: 'alert', hidden: true }),
    h('footer', null,
      h('div', { className: 'step-editor-meta' },
        h(StepNote, { step, commit }), h(StepDelay, { step, commit }),
        h('label', { className: 'st-check' }, h('input', { type: 'checkbox', defaultChecked: step.disabled,
          onChange: (e) => disable(e.target.checked) }), h('span', null, t('禁用')))),
      h('div', { className: 'step-editor-actions' },
        h(Tool, { label: t('取消'), onClick: close, className: 'button secondary' }),
        h(Tool, { label: t('应用'), glyph: 'Check', onClick: () => apply(), className: 'button primary',
          'aria-keyshortcuts': 'Alt+S', title: t('应用修改 (Alt+S)') }))));
}

export function editStep(context) {
  const { step, catalog, model, items } = context;
  const original = JSON.stringify(step.data);
  let data = readJson(original);
  // 变量和步骤一起提交。新增变量只写入临时作用域，取消不会修改原程序。
  const addedVariables = [];
  const collapsed = new Set();
  const scope = { ...context.scope, data: { variables: addedVariables }, variables: [...context.scope.variables] };
  const modal = el('dialog');
  modal.id = 'step-dialog';
  modal.setAttribute('aria-labelledby', 'step-dialog-title');
  let generation = 0;
  modal.addEventListener('close', () => {
    document.removeEventListener('keydown', applyShortcut);
    unmountFrom(modal);
    modal.remove();
  }, { once: true });

  const dirty = () => addedVariables.length || JSON.stringify(data) !== original;
  function dismiss() {
    if (!dirty() || window.confirm(t('放弃本次步骤修改？'))) modal.close();
  }
  function apply(path) {
    const invalid = modal.querySelector(':invalid');
    if (invalid) {
      invalid.reportValidity();
      return;
    }
    try {
      if (dirty() && context.apply(data, addedVariables) === false) return;
      modal.close();
      if (path) context.goScope(path);
    } catch (reason) {
      const error = modal.querySelector('.notice.error');
      error.textContent = reason.message;
      error.hidden = false;
    }
  }

  function addVariable(definition, direction, suggested) {
    const initial = definition ? bindingInitial(scope, definition, suggested) : {};
    editVariable(scope, null, (mutate) => {
      mutate();
      const variable = addedVariables.at(-1);
      scope.variables.push({ data: variable, name: variable.key });
      if (definition) setParam(data, direction, definition.param?.key ?? definition.key, 'variable', variable.key);
      render();
    }, model, initial);
  }

  function editJson() {
    const editor = el('textarea', 'st-code');
    editor.setAttribute('aria-label', t('步骤 JSON'));
    editor.value = JSON.stringify(data, null, 2);
    editor.spellcheck = false;
    dialog(t('编辑步骤 JSON'), () => {
      const value = readJson(editor.value);
      if (!record(value) || !string(field(value, 'stepRunnerKey') ?? field(value, 'key')).trim()) {
        throw new Error(t('请输入含有效模块标识的步骤对象。'));
      }
      for (const key of ['inputParams', 'outputParams', 'inputs', 'outputs']) {
        if (field(value, key) != null && !record(field(value, key))) throw new Error(t('{0} 需要为对象。', key));
      }
      data = value;
      render();
    }, t('更新参数')).append(syntaxEditor(editor, 'json'));
    trackField(editor);
    editor.focus();
  }

  function commit(mutate, input) {
    mutate();
    if (!input) render();
  }

  function render() {
    const scroll = modal.querySelector('.step-editor-body')?.scrollTop ?? 0;
    const [draft] = normalizeSteps([data], catalog, { remaining: 2400 });
    const target = subprogramTarget({ ...context, step: draft, scope });
    renderInto(modal, h(StepDialog, {
      key: ++generation, target, addVariable, editJson, apply, dismiss, close: () => modal.close(),
      context: { step: draft, scope, model, items, scenes: context.scenes, commit, collapsed, createBinding: addVariable },
    }));
    modal.querySelector('.step-editor-body').scrollTop = scroll;
  }

  modal.addEventListener('cancel', (event) => {
    event.preventDefault();
    dismiss();
  });
  function applyShortcut(event) {
    if (!modal.open || document.querySelector('dialog[open]:not(#step-dialog)')) return;
    if (event.altKey && !event.isComposing && event.key.toLowerCase() === 's') {
      event.preventDefault();
      apply();
    }
  }
  render();
  document.body.append(modal);
  modal.showModal();
  trackDraft(modal, dirty);
  document.addEventListener('keydown', applyShortcut);
  modal.querySelector('.st-binding :is(input,textarea,button):not([hidden])')?.focus({ preventScroll: true });
}
