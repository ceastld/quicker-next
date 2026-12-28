import { t } from './i18n.js';
import { element as el, icon } from './icons.js';
import { field, string, variableTypes } from './model.js';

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

export function parameterChoices(definition, { step, model, items }) {
  const key = definition.key.toLowerCase();
  const runner = step.key.toLowerCase();
  if (runner === 'sys:subprogram' && key === 'subprogram') {
    return [...model.scopes.slice(1).map((entry) => [entry.id || entry.name, entry.name]),
      ...items.filter((item) => item.type === 2).map((item) => ['%%' + item.id, t('公共 · {0}', item.title)])];
  }
  if (runner === 'sys:runaction' && key === 'actionid' && items.some((item) => item.type === 1)) {
    return items.filter((item) => item.type === 1).map((item) => [item.id, item.title]);
  }
  if (definition.choices) return definition.choices;
  const enums = field(step.runner?.inputEnums, definition.key);
  if (enums) return Object.entries(enums);
  if (definition.type === 'Boolean') return [['true', t('是')], ['false', t('否')]];
  return [];
}

export function inputMode(variable, value) {
  return variable ? 'variable' : string(value).startsWith('$=') ? 'expression' : 'value';
}

export function matchParameters(choices, variables, query) {
  const filter = query.toLowerCase().trim();
  if (!filter) return { choices, variables };
  const terms = filter.split(/\s+/);
  const matches = (parts) => {
    const text = parts.join(' ').toLowerCase();
    return terms.every((term) => text.includes(term));
  };
  return {
    choices: choices.filter(matches),
    variables: variables.filter((item) => matches([item.name, item.type, item.description, item.group])),
  };
}

function button(title, glyph, handler, className, hideText = false) {
  const node = el('button', className);
  node.type = 'button';
  node.title = title;
  node.setAttribute('aria-label', title);
  if (glyph) node.append(icon('fa:Solid_' + glyph, '', 'ui-icon'));
  if (!hideText) node.append(el('span', '', title));
  node.onclick = handler;
  return node;
}

function pressToOpen(event, open, trigger) {
  if (event.isComposing || event.keyCode === 229) return;
  if ((event.key === 'F4' && !event.altKey) || (event.altKey || event.target === trigger)
      && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault();
    event.stopPropagation();
    open();
  } else if (event.target === trigger && event.key.length === 1 && event.key.trim()
      && !event.altKey && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    event.stopPropagation();
    open(event.key);
  }
}

// 一行对应一个来源。固定值在原位编辑；枚举或已绑定变量直接用整行展开。
export function bindingEditor({ definition, direction, scope, choices = [], read, write, create, makeEditor }) {
  const { param, onlyUseSelect } = definition;
  const output = direction === 'output';
  const label = definition.name || definition.key;
  const bound = param?.variable || '';
  const marker = direction + ':' + (param?.key ?? definition.key);
  const custom = !!definition.choices && !onlyUseSelect;
  const root = el('div', 'st-binding');
  root.dataset.binding = marker;
  root.dataset.mode = output ? 'output' : inputMode(bound, read());
  const open = (query = '') => showMenu({ anchor: root, trigger, label, choices, output, bound, onlyUseSelect, custom,
    query, read, write, create, scope, editCustom: () => render(true) });
  let trigger;
  function render(manual = false) {
    root.replaceChildren();
    const raw = read();
    const initial = choices.find(([key]) => key === String(raw));
    const editor = !output && !bound && makeEditor(manual || (custom && !initial && !!raw));
    if (editor) {
      trigger = button(t('选择参数值 · {0}', label), 'ChevronDown', () => open(), 'st-binding-arrow', true);
      const holder = el('div', 'st-binding-value');
      holder.append(editor);
      root.append(holder, trigger);
      root.classList.remove('is-picker');
    } else {
      root.classList.add('is-picker');
      trigger = button(label, '', () => open(), 'st-var-picker', true);
      if (bound) {
        const entry = scope.variables.find((variable) => variable.name === bound);
        variableContents(trigger, entry ? variableInfo(entry) : { name: bound, type: t('未找到') });
      } else {
        const text = output ? t('不保存') : initial ? initial[1] || initial[0] || t('（空）') : String(raw) || t('请选择');
        trigger.append(el('span', !output && (initial || raw) ? 'st-choice-name' : 'st-var-empty', text));
        trigger.title = label + ' · ' + text;
      }
      trigger.setAttribute('aria-description', trigger.title);
      trigger.append(icon('fa:Solid_ChevronDown', '', 'ui-icon'));
      root.append(trigger);
    }
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-keyshortcuts', 'Alt+ArrowDown F4');
  }
  render();
  root.onkeydown = (event) => pressToOpen(event, open, trigger);
  root.addEventListener('input', (event) => {
    if (!output && !bound) root.dataset.mode = inputMode('', event.target.value);
  });
  return root;
}

function showMenu({ anchor, trigger, label, choices, output, bound, onlyUseSelect, custom,
  query, read, write, create, scope, editCustom }) {
  if (!anchor.isConnected || trigger.getAttribute('aria-expanded') === 'true') return;
  // 步骤弹窗修改绑定后会重建整个正文，恢复焦点时从稳定的外层查找新控件。
  const pane = anchor.closest('#step-dialog, .st-properties');
  const marker = anchor.dataset.binding;
  const raw = read();
  const mode = inputMode(bound, raw);
  const menu = el('dialog', 'st-var-menu');
  menu.setAttribute('aria-label', output ? t('选择变量 · {0}', label) : t('选择参数值 · {0}', label));
  const input = el('input');
  input.type = 'search';
  input.value = query;
  input.placeholder = output ? t('按变量名、类型或说明搜索') : onlyUseSelect ? t('搜索选项') : t('搜索选项或变量');
  input.autocomplete = 'off';
  input.setAttribute('aria-label', input.placeholder);
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'true');
  const list = el('div', 'st-var-options');
  list.id = 'st-parameter-options';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', output ? t('可用变量') : label);
  input.setAttribute('aria-controls', list.id);
  const variables = onlyUseSelect ? [] : scope.variables.filter((entry) => entry.name).map(variableInfo);
  const search = el('div', 'st-var-search');
  search.append(icon('fa:Solid_Search', '', 'ui-icon'), input);
  const actions = el('div', 'st-binding-actions');
  if (!onlyUseSelect) {
    const add = button(t('新建并绑定变量'), 'Plus', () => finish(() => create(input.value)), 'st-binding-add', true);
    search.append(add);
  }
  if (!output) {
    const action = (label, glyph, task) => actions.append(button(label, glyph, () => finish(task, true), 'st-binding-command'));
    if (!onlyUseSelect && mode !== 'value' && (!choices.length || custom)) {
      action(t('固定值'), 'Pen', () => write('value', bound ? raw : string(raw).slice(2)));
    } else if (custom && mode === 'value' && anchor.classList.contains('is-picker')) {
      action(t('手动填写'), 'Pen', editCustom);
    }
    if (!onlyUseSelect && mode !== 'expression') {
      const text = typeof raw === 'object' ? '' : String(raw ?? '');
      action(t('表达式'), 'Code', () => write('expression', bound ? '$={' + bound + '}' : '$=' + text));
    }
    action(t('恢复默认'), 'Undo', () => write('unset', undefined));
  }
  menu.append(search, list);
  if (actions.childElementCount) menu.append(actions);

  let active = -1;
  let options = [];
  let composing = false;
  function finish(action, edit = false) {
    if (!menu.open) return;
    menu.close();
    trigger.setAttribute('aria-expanded', 'false');
    if (!anchor.isConnected) return;
    action?.();
    const restore = () => {
      const replacement = anchor.isConnected ? anchor : [...(pane?.querySelectorAll('[data-binding]') ?? [])]
        .find((node) => node.dataset.binding === marker);
      const target = replacement?.querySelector('input:not([hidden]),textarea:not([hidden]),button:not([hidden])');
      target?.focus({ preventScroll: true });
      if (edit && target?.setSelectionRange) {
        const start = target.value.startsWith('$=') ? 2 : 0;
        target.setSelectionRange(start, target.value.length);
      }
    };
    const modal = document.getElementById('studio-dialog');
    if (modal?.open) modal.addEventListener('close', restore, { once: true });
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

  function option(selected, apply, render) {
    const row = el('div', 'st-var-option');
    row.id = list.id + '-' + options.length;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(selected));
    row.onclick = () => finish(apply);
    render(row);
    if (selected) row.append(icon('fa:Solid_Check', '', 'ui-icon'));
    options.push(row);
    list.append(row);
  }

  function filter() {
    const query = input.value.trim();
    const matches = matchParameters(choices, variables, query);
    list.replaceChildren();
    active = -1;
    options = [];
    if (output && !query) {
      option(!bound, bound ? () => write('unset', '') : null, (row) =>
        row.append(icon('fa:Solid_Ban', '', 'ui-icon'), el('span', 'st-var-empty', t('不保存'))));
    }
    if (matches.choices.length && !onlyUseSelect) list.append(el('div', 'st-binding-caption', t('固定值')));
    for (const [value, title] of matches.choices) {
      // 显式选择空字符串也是固定值；仅“恢复默认”清除输入参数。
      option(mode === 'value' && String(raw) === value, () => write('value', value), (row) => {
        row.append(el('span', 'st-choice-name', title || value || t('（空）')));
        row.title = title || value;
      });
    }
    if (!output && matches.variables.length) list.append(el('div', 'st-binding-caption', t('变量')));
    for (const variable of matches.variables) {
      const selected = bound === variable.name;
      option(selected, selected ? null : () => write('variable', variable.name), (row) => variableContents(row, variable));
    }
    if (!options.length) {
      const empty = onlyUseSelect ? t('没有匹配的选项') : output ? t('没有匹配的变量') : t('没有匹配的选项或变量');
      list.append(el('p', 'st-var-no-match', query || onlyUseSelect ? empty : t('暂无变量，可点击加号新建')));
    }
    const index = options.findIndex((node) => node.getAttribute('aria-selected') === 'true');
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
    const size = Math.min(width - 16, Math.max(300, Math.min(610, area.width)));
    const above = Math.min(height - 16, area.top - y - 14);
    const below = Math.min(height - 16, height + y - area.bottom - 14);
    const space = Math.max(above, below);
    const maxHeight = Math.min(375, space < 225 ? height - 16 : space);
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
    trigger.setAttribute('aria-expanded', 'false');
    menu.remove();
  }, { once: true });
  document.body.append(menu);
  trigger.setAttribute('aria-expanded', 'true');
  position();
  menu.showModal();
  filter();
  input.focus({ preventScroll: true });
}
