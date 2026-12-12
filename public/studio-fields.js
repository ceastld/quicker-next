import { t } from './i18n.js';
import { element as el, icon, iconChoices } from './icons.js';
import { field, normalizeSteps, record, resolveStepTarget, string, variableTypes } from './model.js';
import { put, readJson, setParam, setVariable } from './studio-model.js';
import { parameterLanguage, syntaxEditor } from './syntax.js';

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
  const wrap = el('label', 'st-field');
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
  modal.replaceChildren(header, form);
  if (!modal.open) modal.showModal();
  return body;
}

export function editVariable(scope, previous, commit, model, initial = {}) {
  const data = previous ? readJson(JSON.stringify(previous.data)) : { key: '', type: 0, ...initial };
  const nameKey = field(data, 'key') == null && field(data, 'name') != null ? 'name' : 'key';
  const typeKey = field(data, 'varType') != null && field(data, 'type') == null ? 'varType' : 'type';
  const name = textInput(t('变量名'), previous?.name ?? data.key, (value) => put(data, nameKey, value.trim()));
  name.required = true;
  const body = dialog(previous ? t('编辑变量') : t('新建变量'), () => {
    commit(() => setVariable(scope, previous?.data, data, model));
  });
  const type = field(data, typeKey) ?? 0;
  const types = Object.entries(variableTypes);
  const enumName = typeof type === 'string' && Number.isNaN(Number(type));
  const choices = types.map(([id, [key, label]]) => [enumName ? key : id, key === label ? label : label + ' · ' + key]);
  const selector = select(t('变量类型'), choices, type, (value) => put(data, typeKey, enumName ? value : Number(value)));
  const grid = el('div', 'st-two');
  grid.append(control(t('变量名'), name), control(t('类型'), selector));
  body.append(grid);
  for (const [key, label, rows, alias] of [['defaultValue', t('默认值'), 2, 'default'], ['desc', t('说明'), 2, 'description'],
    ['group', t('分组')], ['paramName', t('参数显示名')]]) {
    const target = alias && field(data, key) == null && field(data, alias) != null ? alias : key;
    const input = textInput(label, field(data, target), (value) => put(data, target, value), rows);
    body.append(control(label, key === 'defaultValue' ? syntaxEditor(input, 'auto', scope) : input));
  }
  const flags = el('div', 'st-flags');
  for (const [key, label] of [['isInput', t('输入参数')], ['isOutput', t('输出参数')], ['saveState', t('持久化')], ['isLocked', t('锁定')]]) {
    flags.append(check(label, field(data, key), (value) => put(data, key, value)));
  }
  body.append(flags);
  name.focus();
  name.select();
}

function chooseIcon(value, apply) {
  const options = iconChoices();
  let chosen = value || 'fa:Solid_Bolt';
  const body = dialog(t('选择图标'), () => apply(chosen), t('使用图标'));
  const preview = el('div', 'st-icon-preview');
  const color = el('input');
  color.type = 'color';
  color.setAttribute('aria-label', t('图标颜色'));
  color.value = chosen.match(/:([#][0-9a-f]{6})$/i)?.[1] ?? '#2874cf';
  const spec = textInput(t('图标规格'), chosen, (next) => {
    chosen = next;
    show();
  });
  const display = el('span');
  function show() {
    display.replaceChildren(icon(chosen, 'fa:Solid_Bolt', 'large'));
    spec.value = chosen;
    color.disabled = !/^(qk|fa):/i.test(chosen);
  }
  color.oninput = () => {
    chosen = chosen.replace(/:#[0-9a-f]+$/i, '') + ':' + color.value;
    show();
  };
  preview.append(display, spec, color);
  const results = el('div', 'st-icon-grid');
  let count;
  const more = tool(t('显示更多'), 'Plus', () => { count += 120; fill(); });
  const filter = textInput(t('搜索图标'), '', reset);
  filter.placeholder = t('搜索图标英文名，例如 folder、star、code');
  function reset() {
    count = 120;
    results.scrollTop = 0;
    fill();
  }
  function fill() {
    results.replaceChildren();
    const matches = options.filter((entry) => entry.toLowerCase().includes(filter.value.trim().toLowerCase()));
    for (const entry of matches.slice(0, count)) {
      const button = tool(entry, '', () => {
        chosen = /^(qk|fa):/.test(entry) ? entry + ':' + color.value : entry;
        show();
      }, 'st-icon-option', true);
      button.append(icon(entry));
      results.append(button);
    }
    if (!matches.length) results.append(el('p', 'muted', t('无匹配图标')));
    more.hidden = count >= matches.length;
  }
  show();
  reset();
  body.append(preview, filter, results, more);
  filter.focus();
}

export function appearance(panel, { doc, scope, commit, title }) {
  const local = Boolean(scope?.parent) || doc.type === 2;
  const data = local ? scope.data : field(doc.root, 'presentation') ?? doc.root;
  const nameKey = local ? 'name' : doc.type === 3 ? 'cmdText' : 'title';
  const heading = el('div', 'st-look');
  const preview = tool(t('更换图标'), '', () => chooseIcon(field(data, 'icon') || (local ? 'fa:Solid_Cubes' : 'fa:Solid_Bolt'), (value) =>
    commit(() => put(data, 'icon', value))), 'st-look-icon', true);
  preview.append(icon(field(data, 'icon'), local ? 'fa:Solid_Cubes' : 'fa:Solid_Bolt', 'large'));
  const label = el('div');
  label.append(el('strong', '', title), el('p', 'muted', t('点击图标更换')));
  heading.append(preview, label);
  if (doc.type !== 3) panel.append(heading);
  const fields = [[nameKey, doc.type === 3 ? t('触发文本') : t('名称')], ['description', t('说明'), 4]];
  if (local) fields.push(['summaryExpression', t('摘要表达式'), 2]);
  for (const [key, text, rows] of fields) {
    const input = textInput(text, field(data, key), (value, input) => commit(() => put(data, key, value), input), rows);
    panel.append(control(text, key === 'summaryExpression' ? syntaxEditor(input, 'auto', scope) : input));
  }
}

export function settings(panel, { doc, scope, commit }) {
  const add = (object, name, label, fallback = false) => {
    panel.append(check(label, field(object, name) ?? fallback, (value) => commit(() => put(object, name, value))));
  };
  if (doc.type === 3) {
    panel.append(el('h3', '', t('触发设置')));
    for (const [key, label] of [['cmdText', t('触发文本')], ['group', t('分组')], ['bindingProcessName', t('关联程序')]]) {
      panel.append(control(label, textInput(label, field(doc.root, key), (value, input) =>
        commit(() => put(doc.root, key, value), input))));
    }
    for (const [key, label] of [['useRegex', t('正则表达式')], ['ignoreCase', t('忽略大小写')], ['isDisabled', t('禁用指令')]]) {
      add(doc.root, key, label);
    }
  }
  if (doc.type === 11) {
    panel.append(el('h3', '', t('动作页设置')));
    const arrangeKey = field(doc.root, 'arrangeType') !== undefined ? 'arrangeType' : 'actionArrangeType';
    const arrangement = field(doc.root, arrangeKey);
    const followed = arrangement === 1 || string(arrangement).toLowerCase() === 'followed';
    panel.append(control(t('排列方式'), select(t('排列方式'), [['0', t('固定位置')], ['1', t('跟随排列')]],
      followed ? '1' : '0', (value) => commit(() => {
        put(doc.root, arrangeKey, typeof arrangement === 'string' ? (value === '1' ? 'Followed' : 'Positioned') : Number(value));
      })), t('跟随排列会跳过空位，调整位置时按显示顺序保存。')));
    for (const [key, label] of [['exeFile', t('关联程序')], ['exeFullPath', t('程序路径')], ['validForMachines', t('适用设备')]]) {
      if (field(doc.root, key) != null && typeof field(doc.root, key) !== 'string') continue;
      panel.append(control(label, textInput(label, field(doc.root, key), (value, input) =>
        commit(() => put(doc.root, key, value), input))));
    }
  }
  if (doc.composite) {
    panel.append(el('h3', '', t('程序设置')));
    if (!scope.parent && doc.type === 1) add(scope.data, 'limitSingleInstance', t('限制同时运行多个实例'), true);
    const summary = textInput(t('摘要表达式'), field(scope.data, 'summaryExpression'),
      (value, input) => commit(() => put(scope.data, 'summaryExpression', value), input), 3);
    panel.append(control(t('摘要表达式'), syntaxEditor(summary, 'auto', scope)));
  }
  if (doc.type !== 1 || scope?.parent) return;
  for (const [name, label, entries] of [
    ['options', t('动作选项'), [['doNotClosePanel', t('运行后保留面板')], ['allowScrollTrigger', t('允许滚轮触发')],
      ['enableEvaluateVariable', t('解析变量与表达式')]]],
    ['settings', t('更新与运行'), [['skipWhenStopRunningActions', t('停止动作时跳过')], ['skipCheckUpdate', t('跳过更新检查')],
      ['autoUpdate', t('自动更新')], ['keepInfoWhenUpdate', t('更新时保留外观')]]],
  ]) {
    panel.append(el('h3', '', label));
    const object = field(doc.root, name) ?? {};
    if (!record(object)) continue;
    const change = (key, value, input) => commit(() => {
      put(object, key, value);
      put(doc.root, name, object);
    }, input);
    for (const [key, text] of entries) {
      panel.append(check(text, field(object, key), (value) => change(key, value)));
    }
    if (name === 'options') {
      for (const [key, label, rows] of [['minQuickerVersion', t('最低版本')], ['contextMenuData', t('右键菜单'), 4]]) {
        if (field(object, key) != null && typeof field(object, key) !== 'string') continue;
        panel.append(control(label, textInput(label, field(object, key), (value, input) => change(key, value, input), rows)));
      }
    }
  }
}

function parameterFields(step, direction, target) {
  const result = new Map();
  const entries = step[direction + 's'];
  for (const definition of step.runner?.[direction + 'Definitions'] ?? []) {
    if (definition.key.toLowerCase() === 'subprogram') result.set('subprogram', definition);
  }
  for (const variable of target?.variables ?? []) {
    if (field(variable.data, direction === 'input' ? 'isInput' : 'isOutput')) {
      result.set(variable.name.toLowerCase(), { key: variable.name, name: variable.name, description: variable.description });
    }
  }
  for (const definition of step.runner?.[direction + 'Definitions'] ?? []) {
    const key = definition.key.toLowerCase();
    if (step.key.toLowerCase() === 'sys:subprogram' && key === 'summary') continue;
    if (!result.has(key)) result.set(key, definition);
  }
  for (const entry of entries) {
    if (!result.has(entry.key.toLowerCase())) result.set(entry.key.toLowerCase(), { key: entry.key, name: entry.key });
  }
  return Array.from(result.values(), (definition) => ({
    ...definition, param: entries.find((param) => param.key.toLowerCase() === definition.key.toLowerCase()),
  }));
}

function variableInfo(entry) {
  const type = field(entry.data, 'type') ?? field(entry.data, 'varType');
  const spec = Object.hasOwn(variableTypes, type) ? variableTypes[type] : null;
  return {
    name: entry.name,
    type: entry.type ?? spec?.[1] ?? string(type),
    description: entry.description ?? string(field(entry.data, 'desc')),
    group: entry.group ?? string(field(entry.data, 'group')),
    icon: entry.icon ?? 'res:Var/' + (spec?.[0]?.toLowerCase() ?? 'any') + '.png',
  };
}

function variableContents(node, variable) {
  const copy = el('span', 'st-var-copy');
  copy.append(el('span', 'st-var-name', variable.name));
  const hint = [variable.group, variable.description].filter(Boolean).join(' · ');
  if (hint) copy.append(el('small', '', hint));
  node.title = [variable.name, variable.type, hint].filter(Boolean).join(' · ');
  node.append(icon(variable.icon, 'fa:Solid_Cube'), copy);
  if (variable.type) node.append(el('small', 'st-var-type', variable.type));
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

function variablePicker(definition, direction, context, write) {
  const { scope, step, commit, model } = context;
  const label = definition.name || definition.key;
  const bound = definition.param?.variable || '';
  const unbound = direction === 'output' ? t('不保存') : t('未绑定');
  const key = definition.param?.key ?? definition.key;
  const marker = direction + ':' + key;
  const current = scope.variables.find((variable) => variable.name === bound);
  const trigger = tool(label, '', () => open(trigger), 'st-var-picker', true);
  trigger.dataset.binding = marker;
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  if (bound) {
    variableContents(trigger, current ? variableInfo(current) : { name: bound, type: t('未找到') });
  } else {
    trigger.append(el('span', 'st-var-empty', unbound));
  }
  trigger.append(icon('fa:Solid_ChevronDown', '', 'ui-icon'));
  trigger.onkeydown = (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open(trigger);
    }
  };

  function create(suggested = '') {
    if (context.createBinding) return context.createBinding(definition, direction, suggested);
    editVariable(scope, null, (mutate) => commit(() => {
      mutate();
      const variable = field(scope.data, 'variables').at(-1);
      setParam(step.data, direction, key, 'variable', variable.key);
    }), model, bindingInitial(scope, definition, suggested));
  }

  function open(anchor) {
    if (anchor.matches(':disabled') || !anchor.isConnected) return;
    const pane = anchor.closest('.step-editor-body, .st-properties');
    const menu = el('dialog', 'st-var-menu');
    menu.setAttribute('aria-label', t('选择变量 · {0}', label));
    const input = el('input');
    input.type = 'search';
    input.placeholder = t('按变量名、类型或说明搜索');
    input.autocomplete = 'off';
    input.setAttribute('aria-label', t('搜索可用变量'));
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'true');
    const list = el('div', 'st-var-options');
    list.id = 'st-variable-options';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', t('可用变量'));
    input.setAttribute('aria-controls', list.id);
    const variables = scope.variables.filter((entry) => entry.name).map(variableInfo);
    const add = tool(t('新建并绑定变量'), 'Plus', () => finish(() => create(input.value)), 'st-var-add');
    const search = el('div', 'st-var-search');
    search.append(icon('fa:Solid_Search', '', 'ui-icon'), input);
    menu.append(search, list, add);

    let active = -1;
    let options = [];
    let composing = false;
    function restore() {
      if (anchor.isConnected) return anchor.focus({ preventScroll: true });
      if (!pane?.isConnected) return;
      const replacement = [...pane.querySelectorAll('[data-binding]')].find((node) => node.dataset.binding === marker);
      replacement?.focus({ preventScroll: true });
    }
    function finish(action) {
      const available = anchor.isConnected && !anchor.matches(':disabled');
      menu.close();
      if (!available) return;
      action?.();
      const editor = document.getElementById('studio-dialog');
      if (editor?.open) editor.addEventListener('close', restore, { once: true });
      else restore();
    }
    function highlight(index) {
      options[active]?.classList.remove('is-active');
      active = index;
      const option = options[active];
      if (!option) {
        input.removeAttribute('aria-activedescendant');
        return;
      }
      option.classList.add('is-active');
      input.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({ block: 'nearest' });
    }
    function filter() {
      const query = input.value.trim().toLowerCase();
      const matches = variables.filter((entry) => [entry.name, entry.type, entry.description, entry.group]
        .some((value) => value.toLowerCase().includes(query)));
      if (!query) matches.unshift(null);
      list.replaceChildren();
      active = -1;
      options = matches.map((entry, index) => {
        const name = entry?.name || '';
        const row = el('div', 'st-var-option');
        row.id = list.id + '-' + index;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(bound === name));
        if (entry) variableContents(row, entry);
        else row.append(icon('fa:Solid_Ban', '', 'ui-icon'), el('span', 'st-var-empty', unbound));
        if (bound === name) row.append(icon('fa:Solid_Check', '', 'ui-icon'));
        row.onclick = () => finish(() => {
          if (bound !== name) write(name ? 'variable' : 'unset', name);
        });
        list.append(row);
        return row;
      });
      if (!options.length) list.append(el('p', 'st-var-no-match', t('没有匹配的变量')));
      const index = matches.findIndex((item) => item?.name === bound);
      position();
      highlight(query ? 0 : Math.max(index, 0));
    }

    const viewport = window.visualViewport;
    function position() {
      const area = anchor.getBoundingClientRect();
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const x = viewport?.offsetLeft ?? 0;
      const y = viewport?.offsetTop ?? 0;
      const size = Math.min(width - 16, Math.max(300, Math.min(440, area.width)));
      const above = Math.min(height - 16, area.top - y - 14);
      const below = Math.min(height - 16, height + y - area.bottom - 14);
      const space = Math.max(above, below);
      const maxHeight = Math.min(345, space < 195 ? height - 16 : space);
      menu.style.width = size + 'px';
      menu.style.maxHeight = maxHeight + 'px';
      const top = below >= above ? area.bottom + 6 : area.top - menu.offsetHeight - 6;
      menu.style.left = Math.max(x + 8, Math.min(area.left, x + width - size - 8)) + 'px';
      menu.style.top = Math.max(y + 8, Math.min(top, y + height - menu.offsetHeight - 8)) + 'px';
    }
    input.oncompositionstart = () => { composing = true; };
    input.oncompositionend = () => { composing = false; filter(); };
    input.oninput = () => { if (!composing) filter(); };
    menu.onkeydown = (event) => {
      event.stopPropagation();
      if (event.isComposing || composing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        finish();
      } else if (event.target === input && event.key === 'Enter') {
        event.preventDefault();
        options[active]?.click();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        input.focus();
        if (options.length) highlight((active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
      }
    };
    menu.oncancel = (event) => {
      event.preventDefault();
      if (!composing) finish();
    };
    menu.onclick = (event) => {
      if (event.target !== menu) return;
      const rect = menu.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
        finish();
      }
    };
    const events = new AbortController();
    for (const target of [viewport, window]) {
      target?.addEventListener('resize', position, { signal: events.signal });
      target?.addEventListener('scroll', position, { signal: events.signal });
    }
    menu.addEventListener('close', () => {
      events.abort();
      anchor.setAttribute('aria-expanded', 'false');
      menu.remove();
    }, { once: true });
    document.body.append(menu);
    anchor.setAttribute('aria-expanded', 'true');
    position();
    menu.showModal();
    filter();
    input.focus({ preventScroll: true });
  }
  return { trigger, open, create };
}

function paramControl(definition, direction, context) {
  const { key, name, description, param, type, defaultValue, required } = definition;
  const { step, commit, model, items } = context;
  const label = name || key;
  const write = (mode, value, input) => commit(() => setParam(step.data, direction, param?.key ?? key, mode, value), input);
  const picker = variablePicker(definition, direction, context, write);
  if (direction === 'output') {
    const output = el('div', 'st-field');
    output.append(el('span', '', label), picker.trigger);
    if (description) output.append(el('small', 'st-hint', description));
    if (!context.createBinding) return output;
    const create = () => picker.create();
    const caption = output.firstChild;
    if (!param?.variable) {
      caption.title = t('双击新建并绑定变量');
      caption.addEventListener('dblclick', create);
    }
    const row = el('div', 'step-output');
    row.append(output, tool(t('新建并绑定 {0}', label), 'Plus', create, 'st-tool', true));
    return row;
  }
  let value = param?.value ?? defaultValue ?? '';
  const mode = param?.variable ? 'variable' : string(value).startsWith('$=') ? 'expression' : 'value';
  const wrap = el('div', 'st-param');
  const heading = el('div', 'st-param-heading');
  const caption = el('span', '', label + (required ? ' *' : ''));
  caption.title = key;
  const source = select(t('{0} 的来源', label), [['value', t('固定值')], ['variable', t('变量')], ['expression', t('表达式')],
    ['unset', t('恢复默认')]], mode, (next) => {
    if (next === 'variable') {
      source.value = mode;
      picker.open(source);
      return;
    }
    if (next === 'expression') write(next, '$=' + (param?.variable ? '{' + param.variable + '}' : ''));
    else write(next, next === 'unset' ? undefined : string(value).replace(/^\$=/, ''));
  });
  source.className = 'st-param-source';
  source.dataset.mode = mode;
  if (mode !== 'variable') source.dataset.binding = direction + ':' + (param?.key ?? key);
  heading.append(caption, source);
  wrap.append(heading);
  const enums = field(step.runner?.inputEnums, key);
  let choices = enums ? Object.entries(enums) : null;
  if (type === 'Boolean') choices = [['true', t('是')], ['false', t('否')]];
  if (step.key.toLowerCase() === 'sys:subprogram' && key.toLowerCase() === 'subprogram') {
    choices = [...model.scopes.slice(1).map((entry) => [entry.id || entry.name, entry.name]),
      ...items.filter((item) => item.type === 2).map((item) => ['%%' + item.id, t('公共 · {0}', item.title)])];
  }
  if (step.key.toLowerCase() === 'sys:runaction' && key.toLowerCase() === 'actionid' && items.some((item) => item.type === 1)) {
    choices = items.filter((item) => item.type === 1).map((item) => [item.id, item.title]);
  }
  if (mode === 'variable') {
    wrap.append(picker.trigger);
  } else if (mode === 'value' && choices?.length) {
    wrap.append(select(label, [['', t('请选择')], ...choices], String(value), (next) => write(next ? 'value' : 'unset', next)));
  } else if (typeof value === 'object') {
    wrap.append(tool(t('编辑 {0} JSON', label), 'Code', () => {
      const editor = el('textarea', 'st-code');
      editor.setAttribute('aria-label', label + ' JSON');
      editor.value = JSON.stringify(value, null, 2);
      dialog(label, () => write('value', readJson(editor.value))).append(syntaxEditor(editor, 'json'));
      editor.focus();
    }));
  } else {
    const language = mode === 'expression' ? 'auto' : parameterLanguage(step, definition);
    const rows = language !== 'auto' ? 8
      : mode === 'expression' || String(value).includes('\n') || ['Text', 'Any'].includes(type) ? 2 : 0;
    const input = textInput(label, value, (next, input) => {
      value = next;
      write('value', next, input);
    }, rows);
    if (mode === 'expression') input.classList.add('st-expression');
    if (defaultValue != null) input.placeholder = String(defaultValue);
    wrap.append(rows ? syntaxEditor(input, language, context.scope) : input);
  }
  if (description && description !== name) wrap.append(el('small', 'st-hint', description));
  return wrap;
}

function renderStepParams(panel, context, target) {
  for (const direction of ['input', 'output']) {
    const definitions = parameterFields(context.step, direction, target);
    if (!definitions.length) continue;
    const group = el('details', 'step-section');
    group.open = true;
    const label = direction === 'input' ? t('输入参数') : t('输出变量');
    group.append(el('summary', 'st-section-title', label));
    for (const definition of definitions) group.append(paramControl(definition, direction, context));
    panel.append(group);
  }
}

function stepNote(step, commit) {
  const note = field(step.data, 'remark') != null && field(step.data, 'note') == null ? 'remark' : 'note';
  return control(t('步骤备注'), textInput(t('步骤备注'), step.note, (value, input) =>
    commit(() => put(step.data, note, value), input)));
}

function stepDelay(step, commit) {
  const delay = textInput(t('执行后延迟（毫秒）'), step.delay ?? 0, (value, input) => {
    if (input.validity.valid) commit(() => put(step.data, 'delayMs', Number(value)), input);
  });
  delay.type = 'number';
  delay.min = '0';
  delay.max = '2147483647';
  return control(t('延迟（毫秒）'), delay);
}

export function stepFields(panel, context) {
  const { step, scope, model, items, commit, goScope } = context;
  if (!step) {
    panel.append(el('p', 'st-empty', t('选择步骤以编辑参数，或从左侧工具箱添加模块。')));
    return;
  }
  const heading = el('div', 'st-step-heading');
  const title = el('div');
  title.append(el('h3', '', step.name));
  if (step.runner?.description !== step.name) title.append(el('p', 'st-hint', step.runner?.description || step.key));
  heading.append(icon(step.icon, 'fa:Solid_Cube'), title);
  panel.append(heading);
  const link = resolveStepTarget(step, scope, model, items);
  const target = model.scopes.find((entry) => entry.path === link?.scope);
  if (target) panel.append(tool(t('编辑子程序 · {0}', target.name), 'Cubes', () => goScope(target.path), 'st-tool st-tint'));
  panel.append(stepNote(step, commit));
  renderStepParams(panel, context, target);
  panel.append(el('h4', 'st-section-title', t('运行设置')));
  panel.append(stepDelay(step, commit), check(t('禁用此步骤'), step.disabled, context.toggleDisabled));
  panel.append(tool(t('编辑步骤 JSON'), 'Code', context.editStepJson, 'st-tool st-tint'));
}

export function editStep(context) {
  const { step, catalog, model, items } = context;
  const original = JSON.stringify(step.data);
  let data = readJson(original);
  // 变量和步骤一起提交。新增变量只写入临时作用域，取消不会修改原程序。
  const addedVariables = [];
  const scope = { ...context.scope, data: { variables: addedVariables }, variables: [...context.scope.variables] };
  const modal = el('dialog');
  modal.id = 'step-dialog';
  modal.setAttribute('aria-labelledby', 'step-dialog-title');
  const header = el('header');
  const heading = el('h2');
  heading.id = 'step-dialog-title';
  const body = el('div', 'step-editor-body');
  const error = el('p', 'notice error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const footer = el('footer');
  const meta = el('div', 'step-editor-meta');
  const submit = tool(t('应用'), 'Check', () => apply(), 'button primary');
  submit.setAttribute('aria-keyshortcuts', 'Alt+S');
  submit.title = t('应用修改 (Alt+S)');
  const cancel = tool(t('取消'), '', () => modal.close(), 'button secondary');
  const buttons = el('div', 'step-editor-actions');
  buttons.append(cancel, submit);
  footer.append(meta, buttons);
  modal.append(header, body, error, footer);
  modal.addEventListener('close', () => {
    document.removeEventListener('keydown', applyShortcut);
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
      if (definition) setParam(data, direction, definition.key, 'variable', variable.key);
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
    editor.focus();
  }

  function commit(mutate, input) {
    mutate();
    if (!input) render();
  }

  function render() {
    const scroll = body.scrollTop;
    const collapsed = new Set(Array.from(body.querySelectorAll('details:not([open])'), (node) => node.firstChild.textContent));
    const [draft] = normalizeSteps([data], catalog, { remaining: 2400 });
    const link = resolveStepTarget(draft, scope, model, items);
    const target = model.scopes.find((entry) => entry.path === link?.scope);
    heading.textContent = t('编辑步骤 · {0}', draft.name);
    header.replaceChildren(icon(draft.icon, 'fa:Solid_Cube'), heading,
      tool(t('新建变量'), 'Plus', () => addVariable()),
      tool(t('编辑步骤 JSON'), 'Code', editJson, 'st-tool', true),
      tool(t('关闭步骤编辑'), 'Times', dismiss, 'st-tool', true));
    body.replaceChildren();
    if (draft.runner?.description && draft.runner.description !== draft.name) {
      body.append(el('p', 'st-hint', draft.runner.description));
    }
    if (target) body.append(tool(t('应用并打开子程序 · {0}', target.name), 'Cubes', () => apply(target.path), 'st-link'));
    renderStepParams(body, { step: draft, scope, model, items, commit, createBinding: addVariable }, target);
    for (const group of body.querySelectorAll('details')) {
      if (collapsed.has(group.firstChild.textContent)) group.open = false;
    }
    if (!body.childElementCount) body.append(el('p', 'muted', t('此步骤没有输入或输出参数。')));
    body.scrollTop = scroll;
    meta.replaceChildren(stepNote(draft, commit), stepDelay(draft, commit), check(t('禁用'), draft.disabled, (disabled) => {
      const enabled = field(data, 'enabled');
      if (enabled !== undefined) put(data, 'enabled', !disabled);
      if (enabled === undefined || field(data, 'disabled') !== undefined) put(data, 'disabled', disabled);
    }));
    error.hidden = true;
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
  document.addEventListener('keydown', applyShortcut);
  body.querySelector('.st-param > :is(input,textarea,select), .st-param .syntax-editor textarea, .st-var-picker')?.focus({ preventScroll: true });
}
