import { t } from './i18n.js';
import { element as el, icon } from './icons.js';
import { field, kinds, pageSize, pageTitle, slotId, string } from './model.js';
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
  const count = Math.min(10000, pageSize(model));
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

export function createPageEditor({ state, selectIndex, write, openRelated, canvas, showPane, notify }) {
  let drag;
  let capacity = 0;
  const count = () => Math.max(capacity, pageSize(state().model));
  const focus = () => canvas.querySelector('.page-cell[aria-pressed=true]')?.focus({ preventScroll: true });
  function choose(index, focusCell = false) {
    const cells = canvas.querySelectorAll('.page-cell');
    if (!cells[index]) return;
    for (const [i, cell] of cells.entries()) {
      cell.setAttribute('aria-pressed', String(i === index));
      cell.tabIndex = i === index ? 0 : -1;
    }
    selectIndex(index);
    if (focusCell) {
      focus();
      cells[index].scrollIntoView({ block: 'nearest' });
    }
  }
  function change(target, operation) {
    capacity = count();
    write(target, operation);
    showPane('flow');
    focus();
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
    if (event.ctrlKey || event.metaKey || event.isComposing) return;
    const key = event.key;
    const delta = { ArrowUp: -4, ArrowDown: 4, ArrowLeft: -1, ArrowRight: 1 }[key];
    const { model } = state();
    const occupied = Boolean(slotId(model.slots[index]));
    if (delta) {
      event.preventDefault();
      const target = index + delta;
      if (target < 0 || target >= count()) return;
      if (event.altKey && occupied) change(target, { from: index });
      else choose(target, true);
    } else if (key === 'Enter' || key === 'F2' || key === 'Delete') {
      event.preventDefault();
      if (event.repeat) return;
      if (key === 'Enter') open(index);
      if (key === 'F2') pick(index);
      if (key === 'Delete' && occupied) change(index, { id: null });
    }
  }

  function link(container) {
    const { model, items, doc } = state();
    const page = items.find((item) => item.type === 11 && slotId(item.id) === model.alias && item.id !== doc.item?.id);
    if (page) container.append(tool(t('打开引用页 · {0}', pageTitle(page.title)), 'ExternalLinkAlt',
      () => openRelated(page.key), 'st-tool st-tint'));
    else container.append(el('p', 'st-hint', t('目录中未找到被引用的动作页。')));
  }

  function render() {
    const { model, items, index } = state();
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
      const cell = tool(position(i) + ' · ' + title, '', () => choose(i), 'page-cell', true);
      cell.title = [title, item?.description || (!item && id), item ? t('双击打开动作') : t('双击选择动作')]
        .filter(Boolean).join('\n');
      cell.setAttribute('aria-pressed', String(index === i));
      cell.tabIndex = i === index ? 0 : -1;
      tile(cell, item, id);
      cell.ondblclick = () => open(i);
      cell.onkeydown = (event) => keydown(event, i);
      cell.oncontextmenu = (event) => {
        event.preventDefault();
        choose(i);
        showPane('inspector');
        const first = document.querySelector('.page-selection button:enabled');
        first?.focus();
      };
      cell.draggable = Boolean(id);
      cell.ondragstart = (event) => {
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
    const hint = el('p', 'page-help', t('双击打开动作或选择空位，拖动可交换位置。'));
    shell.append(grid, hint);
    const mobile = el('div', 'page-mobile');
    mobile.append(tool(t('打开或添加'), 'ExternalLinkAlt', () => open(state().index), 'st-tool st-tint'),
      tool(t('调整位置'), 'SlidersH', () => showPane('inspector')));
    shell.append(mobile);
    canvas.append(shell);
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
        if (count() >= 10000) return notify(t('已达到网页编辑上限。'));
        const start = count();
        capacity = start + 4;
        canvas.replaceChildren();
        render();
        choose(start, true);
        canvas.scrollTop = canvas.scrollHeight;
      }, 'st-link'));
    }
  }

  function inspector(panel) {
    const { index, model, items } = state();
    if (model.alias) return link(panel);
    const id = slotId(model.slots[index]);
    const actions = actionsById(items);
    const action = actions.get(id);
    const block = el('div', 'page-selection');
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
        tool(t('清空位置'), 'TrashAlt', () => change(index, { id: null }), 'st-tool page-remove'));
    }
    if (!model.positioned) block.append(el('p', 'st-hint', t('跟随排列会跳过空位，新动作自动排在末尾。')));
    panel.append(block);
  }

  function libraryRow(item) {
    const row = tool(label(item.title), '', () => change(state().index, { id: item.id }), 'st-module');
    row.prepend(icon(item.icon, kinds[1].icon));
    row.title = t('点击放在选中位置，或拖到指定格子');
    row.draggable = true;
    row.ondragstart = (event) => {
      drag = { id: item.id };
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData('text/plain', label(item.title));
    };
    row.ondragend = () => { drag = null; };
    return row;
  }
  return { render, toolbar, inspector, libraryRow, pick,
    reset(size = 0) { capacity = size; drag = null; },
    capacity: () => capacity,
  };
}
