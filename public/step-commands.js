import { sourceLabel, t } from './i18n.js';
import { element as el, icon } from './icons.js';
import { distinct, normalize, rank } from './module-search.js';

function button(label, className, handler) {
  const node = el('button', className, label);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

// 模块可同时属于多个分类。全部列表按分类中首次出现的顺序排列，未分类项放到最后。
export function completionGroups(catalog, groups = []) {
  const byKey = new Map(Object.entries(catalog).filter(([key]) => key.startsWith('sys:')).map(([key, runner]) => {
    const name = runner.name || key;
    return [key, { key, name, sourceName: runner.sourceName || sourceLabel(name),
      description: runner.description || '', icon: runner.icon }];
  }));
  const all = new Set();
  const categories = [];
  for (const [name, keys] of groups) {
    const entries = new Set();
    for (const key of keys.split(/\s+/)) {
      const entry = byKey.get('sys:' + key);
      if (!entry) continue;
      entries.add(entry);
      all.add(entry);
    }
    if (entries.size) categories.push({ name, entries: [...entries] });
  }
  const others = [...byKey.values()].filter((entry) => !all.has(entry));
  if (categories.length && others.length) categories.push({ name: t('其他模块'), entries: others });
  return { modules: [...all, ...others], categories };
}

export function rankCompletions(entries, query, catalog) {
  const text = normalize(query);
  if (!text) return entries;
  const words = text.split(/\s+/);
  const ranked = [];
  for (const entry of entries) {
    const key = normalize(entry.key);
    const labels = [normalize(entry.name), normalize(entry.sourceName), key, key.replace(/^(sys:|%%)/, '')];
    const description = normalize(entry.description);
    let score = 0;
    for (const word of words) {
      if (labels.includes(word)) continue;
      if (labels.some((label) => label.startsWith(word))) score += 1;
      else if (labels.some((label) => label.includes(word))) score += 2;
      else if (description.includes(word)) score += 6;
      else { score = Infinity; break; }
    }
    if (Number.isFinite(score)) ranked.push({ entry, score: labels.includes(text) ? -1 : score });
  }
  const results = ranked.sort((a, b) => a.score - b.score).map(({ entry }) => entry);
  if (!catalog) return results;
  // 保留子程序和目录精确匹配的顺序，按 Agent 使用的参数、枚举、别名补充当前分类中的候选。
  const eligible = new Map(entries.filter((e) => !e.kind).map((e) => [e.key, e]));
  for (const { key, score } of rank(catalog, text)) {
    const entry = eligible.get(key);
    if (!entry || score < 80) continue;
    const type = catalog[key].inputEnums?.type;
    if (key === 'sys:listoperations' && type?.distinct && distinct.test(text)) {
      const index = results.indexOf(entry);
      if (index >= 0) results.splice(index, 1);
      results.unshift({ ...entry, description: t(type.distinct) + ' · distinct', preset: 'distinct' });
    } else if (!results.includes(entry)) results.push(entry);
  }
  return results;
}

// 优先保留插入位置可见；软键盘挤压可视区时缩短列表。
export function completionBounds(anchor, viewport, before) {
  const { width, height, offsetTop = 0, offsetLeft = 0 } = viewport;
  const w = Math.min(440, width - 16);
  const left = Math.max(offsetLeft + 8, Math.min(anchor.left, offsetLeft + width - w - 8));
  const top = offsetTop + 8, bottom = offsetTop + height - 8;
  const above = anchor.top - 5 - top, below = bottom - anchor.bottom - 5;
  const useAbove = before ? above >= 345 || above > below : below < 345 && above > below;
  const room = useAbove ? above : below;
  const h = Math.min(394, bottom - top, room < 215 ? Infinity : room);
  const ideal = useAbove ? anchor.top - 5 - h : anchor.bottom + 5;
  return { left, top: Math.max(top, Math.min(ideal, bottom - h)), width: w, height: h };
}

export function createStepCommands(host, actions) {
  let panel;
  let listeners;
  let origin;
  let insertionAnchor;
  let composing = false;
  const currentStep = () => host.querySelector('.st-node[aria-pressed="true"]');

  function close(restoreFocus = true) {
    if (!panel) return;
    listeners.abort();
    insertionAnchor?.classList.remove('st-inserting');
    insertionAnchor = null;
    composing = false;
    panel.remove();
    panel = null;
    if (restoreFocus && !host.hidden) {
      const target = origin?.isConnected ? origin : currentStep() ?? host;
      target.focus({ preventScroll: true });
    }
    origin = null;
  }

  function run(action) {
    close();
    action();
    // 步骤重绘会移除原焦点。若命令已打开新面板或弹窗，保留其焦点。
    if (document.activeElement === document.body && !host.hidden) {
      (currentStep() ?? host).focus({ preventScroll: true });
    }
  }

  function open(kind, label) {
    close();
    origin = host.contains(document.activeElement) ? document.activeElement : currentStep();
    panel = el('div', 'step-commands ' + kind);
    panel.setAttribute('aria-label', label);
    panel.setAttribute('role', kind === 'step-menu' ? 'menu' : 'dialog');
    host.append(panel);
    listeners = new AbortController();
    const outside = (event) => {
      if (!panel.contains(event.target)) close(false);
    };
    const options = { capture: true, signal: listeners.signal };
    document.addEventListener('pointerdown', outside, options);
    document.addEventListener('focusin', outside, options);
    host.querySelector('.st-canvas')?.addEventListener('wheel', outside, options);
    window.addEventListener('resize', () => {
      if (kind === 'step-menu' && window.innerWidth && window.innerHeight && panel) {
        const rect = panel.getBoundingClientRect();
        place(rect.left, rect.top);
      }
    }, options);
    panel.addEventListener('keydown', (event) => {
      if (kind === 'step-menu') event.stopPropagation();
      if (event.key === 'Escape' && !event.isComposing && !composing && event.keyCode !== 229
          && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.stopPropagation();
        event.preventDefault();
        close();
      }
    });
  }

  function place(x, y, above = y) {
    const margin = 8;
    const left = Math.max(margin, Math.min(x, window.innerWidth - panel.offsetWidth - margin));
    const lastTop = window.innerHeight - panel.offsetHeight - margin;
    if (y > lastTop && above - panel.offsetHeight >= margin) y = above - panel.offsetHeight;
    panel.style.left = Math.round(left) + 'px';
    panel.style.top = Math.round(Math.max(margin, Math.min(y, lastTop))) + 'px';
  }

  function menu(event) {
    event.preventDefault();
    event.stopPropagation();
    open('step-menu', t('步骤操作'));
    const enabled = [];
    for (const command of actions.commands()) {
      const row = button('', 'step-choice', () => run(command.run));
      row.setAttribute('role', 'menuitem');
      row.tabIndex = -1;
      row.disabled = Boolean(command.disabled);
      row.append(icon(command.icon, 'fa:Solid_Circle'), el('span', 'step-choice-name', command.label));
      if (command.shortcut) row.append(el('kbd', '', command.shortcut));
      if (!row.disabled) enabled.push(row);
      panel.append(row);
    }
    // 通过键盘菜单键打开时，浏览器可能没有指针坐标。
    const anchor = currentStep()?.getBoundingClientRect() ?? host.getBoundingClientRect();
    if (event.clientX || event.clientY) place(event.clientX + 2, event.clientY + 2);
    else place(anchor.left + 12, anchor.bottom, anchor.top);
    const focus = (index) => {
      const row = enabled[(index + enabled.length) % enabled.length];
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: 'nearest' });
    };
    if (!enabled.length) {
      panel.tabIndex = -1;
      panel.focus({ preventScroll: true });
      return;
    }
    panel.addEventListener('keydown', (event) => {
      const index = enabled.indexOf(document.activeElement);
      switch (event.key) {
        case 'ArrowDown': focus(index + 1); break;
        case 'ArrowUp': focus(index - 1); break;
        case 'Home': focus(0); break;
        case 'End': focus(enabled.length - 1); break;
        case 'Tab': close(); break;
        default: return;
      }
      event.preventDefault();
    });
    focus(0);
  }

  function quickInsert(before = false, options = {}) {
    const title = options.title || (before ? t('在步骤前插入') : t('在步骤后插入'));
    open('step-quick', title);
    insertionAnchor = options.anchor ?? currentStep();
    if (insertionAnchor) {
      insertionAnchor.classList.add('st-inserting');
      if (insertionAnchor.tabIndex >= 0) origin = insertionAnchor;
    }
    const catalog = actions.catalog();
    const { modules, categories } = completionGroups(catalog, options.groups);
    const programs = actions.programs().map((program) => {
      const external = program.id.startsWith('%%');
      const kind = external ? t('公共子程序') : t('内嵌子程序');
      return {
        key: program.id, name: program.name || program.id, icon: program.icon, kind, external,
        description: program.description || kind,
      };
    });
    const all = [...modules, ...programs];
    const input = el('input');
    input.type = 'search';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.value = options.query ?? '';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-autocomplete', 'list');

    const heading = el('div', 'step-quick-title');
    heading.append(el('strong', '', title));
    if (actions.ask) {
      const ask = button(t('交给 Agent'), 'step-quick-ask', () => run(() => actions.ask(input.value.trim(), before, options.target)));
      ask.prepend(icon('fa:Regular_CommentDots', '', 'ui-icon'));
      heading.append(ask);
    }
    const dismiss = button('', 'step-quick-close', () => close());
    dismiss.setAttribute('aria-label', t('关闭快速插入'));
    dismiss.append(icon('fa:Solid_Times', '', 'ui-icon'));
    heading.append(dismiss);
    const search = el('div', 'step-quick-search');
    const count = el('span', 'step-quick-count');
    count.setAttribute('role', 'status');
    search.append(icon('fa:Solid_Search', '', 'ui-icon'), input, count);

    const scopes = el('div', 'step-quick-scopes');
    const tabs = [t('全部'), t('模块'), t('子程序')].map((name, index) =>
      button(name, 'step-quick-tab', () => switchTo(index)));
    const category = el('select', 'step-quick-category');
    scopes.append(...tabs, category);
    const list = el('div', 'step-quick-list');
    list.id = host.id + '-quick-choices';
    list.setAttribute('role', 'listbox');
    input.setAttribute('aria-controls', list.id);
    const hint = el('div', 'step-quick-hint');
    hint.append(el('kbd', '', '↑↓'), t('选择'), el('kbd', '', 'Enter'), el('kbd', '', 'Tab'), t('插入'),
      el('kbd', '', 'Esc'), t('关闭'));
    // Tab 用于接受建议，Shift+Tab 从输入框返回分类和其他工具。
    panel.append(heading, scopes, search, list, hint);

    let source = all;
    let selected = 0;
    let results = [];
    function accept(entry) {
      run(() => {
        if (entry.kind) actions.call(entry.key, before, options.target);
        else if (entry.preset) actions.insert(entry.key, before, options.target, entry.preset);
        else actions.insert(entry.key, before, options.target);
      });
    }

    function appendRows() {
      const start = list.childElementCount;
      const fragment = document.createDocumentFragment();
      for (const [offset, entry] of results.slice(start, start + 60).entries()) {
        const index = start + offset;
        const row = button('', 'step-choice', () => accept(entry));
        row.tabIndex = -1;
        row.id = list.id + '-' + index;
        row.title = [entry.name, entry.description, entry.key].filter(Boolean).join('\n');
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', 'false');
        row.setAttribute('aria-setsize', results.length);
        row.setAttribute('aria-posinset', index + 1);
        const label = el('span', 'step-quick-label');
        label.append(el('span', 'step-choice-name', entry.name));
        if (entry.description && entry.description !== entry.kind && entry.description !== entry.name) {
          label.append(el('small', '', entry.description));
        }
        row.append(icon(entry.icon, entry.kind ? 'fa:Solid_Cubes' : 'fa:Solid_Cube'), label,
          el('small', entry.kind ? 'step-quick-kind' : 'step-quick-key', entry.kind || entry.key.slice(4)));
        row.addEventListener('pointermove', (event) => {
          if (event.pointerType === 'mouse' && selected !== index) highlight(index, false);
        });
        fragment.append(row);
      }
      list.append(fragment);
    }

    function highlight(index, scroll = true) {
      if (!results.length) return;
      list.children[selected]?.setAttribute('aria-selected', 'false');
      selected = (index + results.length) % results.length;
      while (list.childElementCount <= selected) appendRows();
      const row = list.children[selected];
      row.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', row.id);
      if (!scroll) return;
      const bounds = list.getBoundingClientRect(), rect = row.getBoundingClientRect();
      if (rect.top < bounds.top) list.scrollTop -= bounds.top - rect.top;
      else if (rect.bottom > bounds.bottom) list.scrollTop += rect.bottom - bounds.bottom;
    }

    function render() {
      results = rankCompletions(source, input.value, catalog);
      count.textContent = String(results.length);
      list.replaceChildren();
      list.scrollTop = 0;
      input.removeAttribute('aria-activedescendant');
      selected = 0;
      if (!results.length) {
        list.append(el('p', 'step-quick-empty', t('没有匹配项，请尝试其他关键词或分类。')));
        return;
      }
      appendRows();
      highlight(0, false);
    }

    function switchTo(index, group = '') {
      tabs.forEach((tab, i) => tab.setAttribute('aria-pressed', String(index === i)));
      const label = [t('搜索模块或子程序'), t('搜索模块'), t('搜索子程序')][index];
      input.placeholder = label + '…';
      input.setAttribute('aria-label', label);
      list.setAttribute('aria-label', label);
      const base = [all, modules, programs][index];
      const groups = index === 2 ? [
        { name: t('内嵌子程序'), entries: programs.filter((item) => !item.external) },
        { name: t('公共子程序'), entries: programs.filter((item) => item.external) },
      ] : categories;
      category.setAttribute('aria-label', index === 2 ? t('子程序分类') : t('模块分类'));
      category.hidden = !groups.length;
      category.replaceChildren(new Option(t('全部分类'), ''));
      for (const [i, group] of groups.entries()) category.add(new Option(group.name, String(i)));
      category.value = group;
      category.onchange = () => switchTo(index || 1, category.value);
      source = group ? groups[Number(group)].entries : base;
      render();
      input.focus({ preventScroll: true });
    }

    list.addEventListener('scroll', () => {
      if (list.childElementCount < results.length && list.scrollHeight - list.scrollTop - list.clientHeight < 120) appendRows();
    });
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => { composing = false; render(); });
    input.addEventListener('input', (event) => { if (!composing && !event.isComposing) render(); });
    input.addEventListener('keydown', (event) => {
      if (composing || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey
          || event.metaKey || event.shiftKey || !results.length) return;
      switch (event.key) {
        case 'ArrowDown': highlight(selected + 1); break;
        case 'ArrowUp': highlight(selected - 1); break;
        case 'Enter':
        case 'Tab':
          if (!event.repeat) accept(results[selected]);
          break;
        default: return;
      }
      event.preventDefault();
      event.stopPropagation();
    });

    function position() {
      const viewport = window.visualViewport ?? { width: window.innerWidth, height: window.innerHeight };
      const anchor = insertionAnchor ?? host.querySelector('.st-canvas') ?? host;
      if (!anchor.isConnected) return close(false);
      const bounds = completionBounds(anchor.getBoundingClientRect(), viewport, before);
      for (const [key, value] of Object.entries(bounds)) panel.style[key] = Math.round(value) + 'px';
    }
    const events = { signal: listeners.signal };
    window.addEventListener('resize', position, events);
    window.visualViewport?.addEventListener('resize', position, events);
    window.visualViewport?.addEventListener('scroll', position, events);
    host.querySelector('.st-canvas')?.addEventListener('scroll', position, events);
    position();
    if (panel) switchTo(0);
  }

  return { quickInsert, menu, close };
}
