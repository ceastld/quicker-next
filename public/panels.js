import { t } from './i18n.js';
import { element as el, icon } from './icons.js';
import { kinds, pageSize, pageTitle, slotId, string } from './model.js';
import { occupiedPositions, pageLimit } from './page-management.js';
import { pageSaveButton } from './page-save.js';
import { control, dialog, select, textInput, tool } from './studio-fields.js';

const label = (title) => string(title).trim().replaceAll('\\n', '\n') || t('未命名动作');
const position = (i) => t('第 {0} 行 · 第 {1} 列', Math.floor(i / 4) + 1, i % 4 + 1);
const actionsById = (items) => new Map(items.filter((item) => item.type === 1).map((item) => [slotId(item.id), item]));

function tile(cell, action, id) {
  cell.classList.toggle('occupied', Boolean(id));
  cell.classList.toggle('missing', Boolean(id && !action));
  if (id) {
    cell.append(icon(action?.icon, action ? kinds[1].icon : 'fa:Solid_QuestionCircle'),
      el('span', 'page-label', action ? label(action.title) : t('未同步')));
  } else cell.append(icon('fa:Solid_Plus', '', 'ui-icon'));
}

export function previewPage(panel, model, items, open) {
  const actions = actionsById(items);
  const grid = el('div', 'page-grid');
  const count = Math.min(pageLimit, pageSize(model));
  for (let i = 0; i < count; i++) {
    const id = slotId(model.slots[i]);
    const item = actions.get(id);
    const cell = el(item ? 'button' : 'div', 'page-cell');
    cell.title = item ? label(item.title) : id || position(i);
    if (item) {
      cell.type = 'button';
      cell.onclick = () => open(item.key);
    }
    tile(cell, item, id);
    grid.append(cell);
  }
  panel.append(grid);
}

export function createPageEditor({ state, selectIndex, write, openRelated, canvas, showPane, notify, onSaved }) {
  let drag;
  let capacity = 0;
  let selection = null, anchor, selectionDoc;
  const count = () => Math.min(pageLimit, Math.max(capacity, pageSize(state().model)));
  const focus = () => canvas.querySelector('.page-cell[tabindex="0"]')?.focus({ preventScroll: true });
  const scopeHint = () => state().saveApi
    ? t('保存到云端后才会同步，移除位置不会删除动作本身。')
    : t('仅修改当前动作页副本，不会删除动作本身。');

  function choose(index, focusCell = false) {
    const cells = canvas.querySelectorAll('.page-cell');
    if (!cells[index]) return;
    for (const [i, cell] of cells.entries()) {
      cell.setAttribute('aria-pressed', String(selection ? selection.has(i) : i === index));
      cell.tabIndex = i === index ? 0 : -1;
    }
    selectIndex(index);
    updateBar();
    if (focusCell) {
      focus();
      cells[index].scrollIntoView({ block: 'nearest' });
    }
  }

  function selectCell(i, event) {
    const { model, index } = state();
    const add = event.ctrlKey || event.metaKey;
    if (event.shiftKey) {
      if (!selection) anchor = index;
      const range = occupiedPositions(model.slots, anchor, i);
      selection = new Set(add && selection ? [...selection, ...range] : range);
    } else if (selection || add) {
      selection ??= new Set(occupiedPositions(model.slots, index, index));
      if (slotId(model.slots[i]) && !selection.delete(i)) selection.add(i);
      anchor = i;
    }
    choose(i, true);
  }

  function selectGroup(mode) {
    const { model, index } = state();
    anchor = index;
    if (mode === 'toggle') selection = selection ? null : new Set();
    else {
      const positions = occupiedPositions(model.slots);
      selection = new Set(mode === 'all' ? positions : positions.filter((i) => !selection.has(i)));
    }
    choose(index);
    focus();
  }

  function change(target, operation) {
    capacity = count();
    const wasSelecting = selection;
    selection = null;
    write(target, operation);
    if (wasSelecting && canvas.querySelector('.page-frame.selecting')) choose(state().index);
    showPane('flow');
    focus();
  }

  function remove() {
    const { index, model, items } = state();
    const indices = selection ? [...selection] : occupiedPositions(model.slots, index, index);
    if (!indices.length) return;
    const actions = actionsById(items);
    const missing = indices.filter((i) => !actions.has(slotId(model.slots[i]))).length;
    const apply = () => change(Math.min(...indices), { remove: indices });
    if (indices.length === 1 && model.count > 1 && !missing) return apply();
    const body = dialog(indices.length === model.count ? t('清空当前动作页？') : t('移除选中位置？'),
      () => {
        apply();
        // 原来的格子已重建，模态框关闭后再把键盘焦点交给新格子。
        body.closest('dialog').addEventListener('close', focus, { once: true });
      }, t('移除 {0} 项', indices.length));
    body.append(el('p', '', t('将从此页移除 {0} 项。', indices.length) + ' ' + scopeHint()));
    if (missing) body.append(el('p', 'page-warning', t('其中有 {0} 个未同步的动作。', missing)));
    body.closest('form').querySelector('.dialog-footer button').focus();
  }

  function updateBar() {
    const { index, model, items } = state();
    const frame = canvas.querySelector('.page-frame');
    frame.classList.toggle('selecting', Boolean(selection));
    const bar = frame.querySelector('.page-edit-bar');
    const id = slotId(model.slots[index]);
    const selected = selection ? selection.size : Number(Boolean(id));
    const removeButton = tool(selection ? t('移除 {0} 项', selected) : t('移除'), 'TrashAlt', remove, 'st-tool page-remove');
    removeButton.disabled = !selected;
    removeButton.title += ' (Delete) · ' + scopeHint();
    const toggle = tool(selection ? t('完成') : t('多选'), selection ? 'Check' : 'CheckSquare',
      () => selectGroup('toggle'), 'st-tool page-manage');
    toggle.setAttribute('aria-pressed', String(Boolean(selection)));
    bar.replaceChildren(toggle);
    if (selection) {
      bar.append(tool(t('全选'), '', () => selectGroup('all')), tool(t('反选'), '', () => selectGroup('invert')));
    } else {
      if (id && items.some((item) => item.type === 1 && slotId(item.id) === id)) {
        bar.append(tool(t('打开'), 'ExternalLinkAlt', () => open(index)));
      }
      bar.append(tool(id ? t('替换') : t('添加'), id ? 'ExchangeAlt' : 'Plus', () => pick(index)));
      if (model.positioned) {
        const compact = tool(t('整理空位'), 'Broom', () => change(index, { compact: true }));
        const last = model.slots.findLastIndex(slotId);
        compact.disabled = last < model.count || last >= pageLimit;
        compact.title = t('按原顺序向前挪动动作，将空位集中到末尾。');
        bar.append(compact);
      }
    }
    bar.append(el('span', 'st-spacer'), removeButton);
    const hint = frame.querySelector('.page-help');
    hint.textContent = selection ? t('Shift 连选 · Delete 移除 · Esc 退出多选') : t('双击打开动作或选择空位，拖动可交换位置。');
  }

  function pick(index) {
    const { items, model } = state();
    const current = slotId(model.slots[index]);
    const body = dialog((current ? t('替换动作') : t('添加动作')) + ' · ' + position(index));
    const modal = body.closest('dialog');
    const search = textInput(t('搜索可用动作'), '', fill);
    search.type = 'search';
    search.placeholder = t('搜索名称、说明、标签或 ID');
    const results = el('div', 'page-picker');
    const actions = items.filter((item) => item.type === 1);
    function fill() {
      const query = search.value.toLowerCase().trim();
      results.replaceChildren();
      const matches = actions.filter((item) => !query || [item.title, item.description, item.id, ...(item.tags ?? [])]
        .some((text) => text?.toLowerCase().includes(query)));
      let limit = 0;
      function next() {
        for (const item of matches.slice(limit, limit + 80)) {
          const row = tool(label(item.title), '', () => {
            modal.close();
            change(index, { id: item.id });
          }, 'st-tool');
          row.prepend(icon(item.icon, kinds[1].icon));
          if (item.id === current) row.append(icon('fa:Solid_Check', '', 'ui-icon'));
          row.title = [label(item.title), item.description].filter(Boolean).join('\n');
          results.append(row);
        }
        limit += 80;
        if (matches.length > limit) {
          const more = tool(t('显示更多'), 'ChevronDown', () => { more.remove(); next(); }, 'st-link');
          results.append(more);
        }
      }
      next();
      if (!matches.length) results.append(el('p', 'st-empty', actions.length ? t('没有匹配的动作。') : t('当前目录中没有可用动作。')));
    }
    search.onkeydown = (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter' || event.key === 'ArrowDown') {
        event.preventDefault();
        const first = results.querySelector('button');
        if (event.key === 'Enter') first?.click();
        else first?.focus();
      }
    };
    body.append(search, results);
    fill();
    search.focus();
  }

  function open(index) {
    const { items, model } = state();
    const id = slotId(model.slots[index]);
    const action = actionsById(items).get(id);
    if (action) openRelated(action.key);
    else pick(index);
  }

  function keydown(event, index) {
    if (event.isComposing) return;
    const key = event.key;
    const delta = { ArrowUp: -4, ArrowDown: 4, ArrowLeft: -1, ArrowRight: 1 }[key];
    const { model } = state();
    const occupied = Boolean(slotId(model.slots[index]));
    if (event.ctrlKey || event.metaKey) {
      if (key.toLowerCase() === 'a') {
        event.preventDefault();
        selectGroup('all');
      }
    } else if (delta) {
      event.preventDefault();
      const target = index + delta;
      if (target < 0 || target >= count()) return;
      if (event.shiftKey) selectCell(target, event);
      else if (event.altKey && occupied && !selection) change(target, { from: index });
      else choose(target, true);
    } else if (key === 'Escape' && selection) {
      event.preventDefault();
      selectGroup('toggle');
    } else if (key === 'Enter' || key === 'F2' || key === 'Delete') {
      event.preventDefault();
      if (event.repeat) return;
      if (key === 'Enter') selection ? selectCell(index, event) : open(index);
      if (key === 'F2' && !selection) pick(index);
      if (key === 'Delete') remove();
    }
  }

  function contextMenu(event, i, item, id) {
    event.preventDefault();
    const cell = event.currentTarget;
    if (!selection?.has(i)) selection = null;
    choose(i);
    const frame = cell.closest('.page-frame');
    frame.querySelector('.page-menu')?.remove();
    const menu = el('div', 'page-menu');
    menu.popover = 'auto';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', position(i));
    function command(title, glyph, run, danger = false) {
      const button = tool(title, glyph, () => {
        menu.hidePopover();
        focus();
        run();
      }, danger ? 'st-tool page-remove' : 'st-tool');
      button.setAttribute('role', 'menuitem');
      menu.append(button);
    }
    if (!selection || selection.size === 1) {
      if (item) command(t('打开动作设计器'), 'ExternalLinkAlt', () => open(i));
      command(id ? t('替换动作') : t('添加动作'), id ? 'ExchangeAlt' : 'Plus', () => pick(i));
    } else command(t('退出多选'), 'Times', () => selectGroup('toggle'));
    if (id) command(selection ? t('移除 {0} 项', selection.size) : t('移除'), 'TrashAlt', remove, true);
    frame.append(menu);
    menu.showPopover();
    const rect = cell.getBoundingClientRect();
    const x = event.clientX || rect.left, y = event.clientY || rect.bottom;
    menu.style.left = Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 6)) + 'px';
    menu.style.top = Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 6)) + 'px';
    menu.onkeydown = (keyEvent) => {
      const buttons = [...menu.children];
      const n = buttons.indexOf(keyEvent.target);
      if (keyEvent.key === 'Escape' || keyEvent.key === 'Tab') {
        menu.hidePopover();
        focus();
      } else if (keyEvent.key === 'ArrowUp' || keyEvent.key === 'ArrowDown') {
        const step = keyEvent.key === 'ArrowDown' ? 1 : -1;
        buttons[(n + step + buttons.length) % buttons.length].focus();
      } else return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
    };
    menu.ontoggle = () => { if (!menu.matches(':popover-open')) menu.remove(); };
    menu.firstElementChild.focus();
  }

  function link(container) {
    const { model, items, doc } = state();
    const page = items.find((item) => item.type === 11 && slotId(item.id) === model.alias && item.id !== doc.item?.id);
    if (page) container.append(tool(t('打开引用页 · {0}', pageTitle(page.title)), 'ExternalLinkAlt',
      () => openRelated(page.key), 'st-tool st-tint'));
    else container.append(el('p', 'st-hint', t('目录中未找到被引用的动作页。')));
  }

  function render() {
    const { model, items, index, doc } = state();
    if (selectionDoc !== doc) selection = null;
    selectionDoc = doc;
    const shell = el('section', 'page-frame');
    if (model.alias) {
      shell.append(el('h3', '', t('此页引用其他动作页')));
      link(shell);
      canvas.append(shell);
      return;
    }
    const actions = actionsById(items);
    const grid = el('div', 'page-grid');
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', t('动作位置'));
    const size = count();
    for (let i = 0; i < size; i++) {
      const id = slotId(model.slots[i]);
      const item = actions.get(id);
      const title = item ? label(item.title) : id ? t('未同步的动作') : t('空位');
      const cell = tool(position(i) + ' · ' + title, '', (event) => selectCell(i, event), 'page-cell', true);
      cell.title = [title, item?.description || (!item && id), item ? t('双击打开动作') : t('双击选择动作')]
        .filter(Boolean).join('\n');
      cell.setAttribute('aria-pressed', String(selection ? selection.has(i) : index === i));
      cell.tabIndex = i === index ? 0 : -1;
      tile(cell, item, id);
      cell.ondblclick = () => { if (!selection) open(i); };
      cell.onkeydown = (event) => keydown(event, i);
      cell.oncontextmenu = (event) => contextMenu(event, i, item, id);
      cell.draggable = Boolean(id);
      cell.ondragstart = (event) => {
        if (selection) return event.preventDefault();
        drag = { from: i };
        event.dataTransfer.setData('text/plain', title);
        event.dataTransfer.effectAllowed = 'move';
      };
      cell.ondragend = () => {
        drag = null;
        grid.querySelector('.drop-target')?.classList.remove('drop-target');
      };
      cell.ondragover = (event) => {
        if (!drag) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = drag.id ? 'copy' : 'move';
        if (drag.from !== i) cell.classList.add('drop-target');
      };
      cell.ondragleave = () => cell.classList.remove('drop-target');
      cell.ondrop = (event) => {
        if (!drag) return;
        event.preventDefault();
        cell.classList.remove('drop-target');
        const value = drag;
        drag = null;
        if (value.from !== i) change(i, value);
      };
      grid.append(cell);
    }
    const bar = el('div', 'page-edit-bar');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', t('管理动作位置'));
    bar.onkeydown = (event) => {
      if (['Escape', 'Delete'].includes(event.key) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')) {
        keydown(event, state().index);
      }
    };
    shell.append(bar, grid, el('p', 'page-help'), el('p', 'page-scope', scopeHint()));
    const mobile = el('div', 'page-mobile');
    mobile.append(tool(t('调整位置'), 'SlidersH', () => showPane('inspector')));
    shell.append(mobile);
    canvas.append(shell);
    updateBar();
  }

  function toolbar(bar) {
    const { model } = state();
    const info = el('span', 'page-info');
    info.append(icon('fa:Solid_' + (model.exe === '_global' ? 'Globe' : 'Desktop'), '', 'ui-icon'),
      el('strong', '', model.exe === '_global' ? t('全局面板') : model.exe === 'common' ? t('通用面板') : model.group || t('未指定程序')),
        el('span', '', model.positioned ? t('固定位置') : t('跟随排列')));
    bar.append(info, el('span', 'st-spacer'));
    if (!model.alias) {
      bar.append(el('span', 'page-count', t('{0} 个动作', model.count)));
      if (model.positioned) bar.append(tool(t('加一行'), 'Plus', () => {
        if (count() >= pageLimit) return notify(t('已达到网页编辑上限。'));
        const start = count();
        capacity = start + 4;
        selection = null;
        canvas.replaceChildren();
        render();
        choose(start, true);
        canvas.scrollTop = canvas.scrollHeight;
      }, 'st-link'));
      const save = pageSaveButton({ ...state(), onSaved, notify });
      if (save) bar.append(save);
    }
  }

  function inspector(panel) {
    const { index, model, items } = state();
    if (model.alias) return link(panel);
    const id = slotId(model.slots[index]);
    const actions = actionsById(items);
    const action = actions.get(id);
    const block = el('div', 'page-selection');
    if (selection) {
      block.append(el('h3', '', t('已选 {0} 项', selection.size)), el('p', 'st-hint', scopeHint()));
      const missing = [...selection].filter((i) => !actions.has(slotId(model.slots[i]))).length;
      if (missing) block.append(el('p', 'page-warning', t('其中有 {0} 个未同步的动作。', missing)));
      const clear = tool(t('移除 {0} 项', selection.size), 'TrashAlt', remove, 'st-tool page-remove');
      clear.disabled = !selection.size;
      block.append(clear, tool(t('退出多选'), 'Times', () => selectGroup('toggle')));
      panel.append(block);
      return;
    }
    const summary = el('div', 'page-action-name');
    summary.append(icon(action?.icon, id ? kinds[1].icon : 'fa:Solid_Plus'),
      el('strong', '', action ? label(action.title) : id ? t('未同步的动作') : t('空位')));
    block.append(el('h3', '', position(index)), summary);
    if (action?.description) block.append(el('p', 'st-hint', action.description));
    if (id && !action) block.append(el('code', 'st-hint', id));
    if (action) block.append(tool(t('打开动作设计器'), 'ExternalLinkAlt', () => open(index), 'st-tool st-tint'));
    block.append(tool(id ? t('替换动作') : t('选择动作'), 'Plus', () => pick(index), 'st-tool page-choose'));
    if (id) {
      const options = Array.from({ length: model.positioned ? count() : model.slots.length }, (_, i) => {
        const value = slotId(model.slots[i]);
        const name = actions.get(value)?.title || (value ? t('未同步') : t('空位'));
        return [i, (i + 1) + ' · ' + name];
      });
      block.append(control(t('与其他位置交换'), select(t('交换位置'), options, index, (value) => change(Number(value), { from: index }))),
        tool(t('清空位置'), 'TrashAlt', remove, 'st-tool page-remove'));
    }
    if (!model.positioned) block.append(el('p', 'st-hint', t('跟随排列会跳过空位，新动作自动排在末尾。')));
    panel.append(block);
  }

  // 动作页直接接受资源树中的动作，不需要单独挂载一个动作工具箱。
  function dragResource(key) {
    drag = null;
    if (!key || selection) return false;
    const item = state().items.find((entry) => entry.type === 1 && entry.key === key);
    if (!item) return false;
    drag = { id: item.id };
    return true;
  }
  return { render, toolbar, inspector, dragResource, pick,
    reset(size = 0) { capacity = size; drag = selection = selectionDoc = null; },
    capacity: () => capacity,
  };
}
