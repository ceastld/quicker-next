import { sourceLabel, t } from './i18n.js';
import { element as el, icon } from './icons.js';

function button(label, className, handler) {
  const node = el('button', className, label);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

function matches(entries, query) {
  const words = query.trim().toLowerCase().split(/\s+/);
  if (!words[0]) return entries;
  const primary = [];
  const secondary = [];
  for (const entry of entries) {
    const name = (entry.name + ' ' + (entry.sourceName || '') + ' ' + entry.key).toLowerCase();
    const text = name + ' ' + entry.description.toLowerCase();
    if (words.every((word) => name.includes(word))) primary.push(entry);
    else if (words.every((word) => text.includes(word))) secondary.push(entry);
  }
  return primary.concat(secondary);
}

export function createStepCommands(host, actions) {
  let panel;
  let listeners;
  let origin;
  const currentStep = () => host.querySelector('.st-node[aria-pressed="true"]');

  function close(restoreFocus = true) {
    if (!panel) return;
    listeners.abort();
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
    host.querySelector('.st-canvas').addEventListener('wheel', outside, options);
    window.addEventListener('resize', () => {
      if (window.innerWidth && window.innerHeight && panel) {
        const rect = panel.getBoundingClientRect();
        place(rect.left, rect.top);
      }
    }, options);
    panel.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape' && !event.isComposing) {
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

  function quickInsert(before = false) {
    const title = before ? t('在步骤前插入') : t('在步骤后插入');
    open('step-quick', title);
    const modules = Object.entries(actions.catalog()).filter(([key]) => key.startsWith('sys:'))
      .map(([key, runner]) => ({
        name: runner.name || key, sourceName: sourceLabel(runner.name || key), key, description: runner.description || '', icon: runner.icon,
        run: () => actions.insert(key, before),
      }));
    const programs = actions.programs().map((program) => ({
      name: program.name || program.id, key: program.id, icon: program.icon,
      description: program.id.startsWith('%%') ? t('公共子程序') : t('内嵌子程序'),
      run: () => actions.call(program.id, before),
    }));
    const heading = el('div', 'step-quick-title');
    const dismiss = button('', 'step-quick-close', () => close());
    dismiss.setAttribute('aria-label', t('关闭快速插入'));
    dismiss.append(icon('fa:Solid_Times', '', 'ui-icon'));
    heading.append(el('strong', '', title), dismiss);
    const input = el('input');
    input.type = 'search';
    input.autocomplete = 'off';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-autocomplete', 'list');
    const scopes = el('div', 'step-quick-scopes');
    const moduleTab = button(t('模块'), 'step-quick-tab', () => switchTo(false));
    const programTab = button(t('子程序'), 'step-quick-tab', () => switchTo(true));
    const hint = el('span', 'step-quick-hint', t('Tab 切换　↑↓ 选择　Enter 插入'));
    scopes.append(moduleTab, programTab, hint);
    const list = el('div', 'step-quick-list');
    list.id = host.id + '-quick-choices';
    list.setAttribute('role', 'listbox');
    input.setAttribute('aria-controls', list.id);
    panel.append(heading, input, scopes, list);
    let inPrograms = false;
    let selected;
    let results;

    function highlight(index) {
      if (!results.length) return;
      list.children[selected]?.setAttribute('aria-selected', 'false');
      selected = (index + results.length) % results.length;
      const row = list.children[selected];
      row.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', row.id);
      row.scrollIntoView({ block: 'nearest' });
    }

    function render() {
      results = matches(inPrograms ? programs : modules, input.value);
      list.replaceChildren();
      list.scrollTop = 0;
      input.removeAttribute('aria-activedescendant');
      if (!results.length) {
        list.append(el('p', 'step-quick-empty', inPrograms ? t('没有匹配的子程序') : t('没有匹配的模块')));
        return;
      }
      const fragment = document.createDocumentFragment();
      results.forEach((entry, index) => {
        const row = button('', 'step-choice', () => run(entry.run));
        row.tabIndex = -1;
        row.id = list.id + '-' + index;
        row.title = entry.description;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', 'false');
        row.append(icon(entry.icon, inPrograms ? 'fa:Solid_Cubes' : 'fa:Solid_Cube'),
          el('span', 'step-choice-name', entry.name),
          el('small', '', inPrograms ? entry.description : entry.key.slice(4)));
        fragment.append(row);
      });
      list.append(fragment);
      highlight(0);
    }

    function switchTo(programsOnly) {
      inPrograms = programsOnly;
      moduleTab.setAttribute('aria-pressed', String(!inPrograms));
      programTab.setAttribute('aria-pressed', String(inPrograms));
      const label = inPrograms ? t('搜索子程序') : t('搜索模块');
      input.placeholder = label + '…';
      input.setAttribute('aria-label', label);
      list.setAttribute('aria-label', inPrograms ? t('子程序搜索结果') : t('模块搜索结果'));
      render();
      input.focus({ preventScroll: true });
    }

    input.addEventListener('input', (event) => { if (!event.isComposing) render(); });
    input.addEventListener('compositionend', render);
    input.addEventListener('dblclick', () => {
      input.value = '';
      render();
    });
    input.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      switch (event.key) {
        case 'Tab': switchTo(!inPrograms); break;
        case 'ArrowDown': highlight(selected + 1); break;
        case 'ArrowUp': highlight(selected - 1); break;
        case 'Enter':
          if (results.length) run(results[selected].run);
          break;
        default: return;
      }
      event.preventDefault();
    });
    switchTo(false);
    const anchor = (currentStep() ?? host.querySelector('.st-canvas') ?? host).getBoundingClientRect();
    const x = anchor.left + (anchor.width - panel.offsetWidth) / 2;
    const y = before ? anchor.top - panel.offsetHeight - 5 : anchor.bottom + 5;
    place(x, y < 8 ? anchor.bottom + 5 : y, anchor.top - 5);
  }

  return { quickInsert, menu, close };
}
