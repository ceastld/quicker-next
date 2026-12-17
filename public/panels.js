import { t } from './i18n.js';
import { createElement as h, Fragment, useState } from 'react';
import { element as el } from './icons.js';
import { Icon, renderInto } from './ui.js';
import { Tool } from './editor-ui.js';
import { kinds, pageSize, pageTitle, slotId, string } from './model.js';
import { occupiedPositions, pageLimit } from './page-management.js';
import { PageSaveButton } from './page-save.js';
import { dialog, renderDialog, tool } from './studio-fields.js';

const label = (title) => string(title).trim().replaceAll('\\n', '\n') || t('未命名动作');
const position = (i) => t('第 {0} 行 · 第 {1} 列', Math.floor(i / 4) + 1, i % 4 + 1);
const actionsById = (items) => new Map(items.filter((item) => item.type === 1).map((item) => [slotId(item.id), item]));

function Tile({ action, id, as = 'button', ...props }) {
  const className = 'page-cell' + (id ? ' occupied' : '') + (id && !action ? ' missing' : '');
  return h(as, { className, type: as === 'button' ? 'button' : undefined, ...props },
    id ? h(Icon, { spec: action?.icon, fallback: action ? kinds[1].icon : 'fa:Solid_QuestionCircle' })
      : h(Icon, { spec: 'fa:Solid_Plus', className: 'ui-icon' }),
    id && h('span', { className: 'page-label' }, action ? label(action.title) : t('未同步')));
}

export function PagePreview({ model, items, open }) {
  const actions = actionsById(items);
  const count = Math.min(pageLimit, pageSize(model));
  return h('div', { className: 'page-grid' }, Array.from({ length: count }, (_, i) => {
    const id = slotId(model.slots[i]);
    const action = actions.get(id);
    return h(Tile, { key: i, as: action ? 'button' : 'div', action, id,
      title: action ? label(action.title) : id || position(i),
      onClick: action ? () => open(action.key) : undefined });
  }));
}

function ActionPicker({ actions, current, choose }) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(80);
  const matches = actions.filter((item) => !query || [item.title, item.description, item.id, ...(item.tags ?? [])]
    .some((text) => text?.toLowerCase().includes(query)));
  function keydown(event) {
    if (event.nativeEvent.isComposing || !['Enter', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const first = event.currentTarget.nextElementSibling.querySelector('button');
    if (event.key === 'Enter') first?.click();
    else first?.focus();
  }
  return h(Fragment, null,
    h('input', { type: 'search', autoFocus: true, 'aria-label': t('搜索可用动作'), placeholder: t('搜索名称、说明、标签或 ID'),
      onKeyDown: keydown, onInput(event) { setQuery(event.currentTarget.value.toLowerCase().trim()); setLimit(80); } }),
    h('div', { className: 'page-picker' }, matches.slice(0, limit).map((item) =>
      h('button', { className: 'st-tool', type: 'button', key: item.id, onClick: () => choose(item.id),
        title: [label(item.title), item.description].filter(Boolean).join('\n'), 'aria-label': label(item.title) },
      h(Icon, { spec: item.icon, fallback: kinds[1].icon }), h('span', null, label(item.title)),
      item.id === current && h(Icon, { spec: 'fa:Solid_Check', className: 'ui-icon' }))),
    matches.length > limit && h(Tool, { label: t('显示更多'), glyph: 'ChevronDown', className: 'st-link', onClick: () => setLimit(limit + 80) }),
    !matches.length && h('p', { className: 'st-empty' }, actions.length ? t('没有匹配的动作。') : t('当前目录中没有可用动作。'))));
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
    if (index < 0 || index >= count()) return;
    selectIndex(index);
    render();
    if (focusCell) {
      focus();
      canvas.querySelectorAll('.page-cell')[index]?.scrollIntoView({ block: 'nearest' });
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

  function editBar({ index, model, items }) {
    const id = slotId(model.slots[index]);
    const selected = selection ? selection.size : Number(Boolean(id));
    const last = model.slots.findLastIndex(slotId);
    const removeLabel = selection ? t('移除 {0} 项', selected) : t('移除');
    return h('div', {
      className: 'page-edit-bar', role: 'group', 'aria-label': t('管理动作位置'),
      onKeyDown(event) {
        if (['Escape', 'Delete'].includes(event.key) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')) {
          keydown(event, index);
        }
      },
    },
    h(Tool, { label: selection ? t('完成') : t('多选'), glyph: selection ? 'Check' : 'CheckSquare',
      onClick: () => selectGroup('toggle'), className: 'st-tool page-manage', 'aria-pressed': Boolean(selection) }),
    selection ? h(Fragment, null,
      h(Tool, { label: t('全选'), onClick: () => selectGroup('all') }),
      h(Tool, { label: t('反选'), onClick: () => selectGroup('invert') }))
      : h(Fragment, null,
        id && items.some((item) => item.type === 1 && slotId(item.id) === id)
          && h(Tool, { label: t('打开'), glyph: 'ExternalLinkAlt', onClick: () => open(index) }),
        h(Tool, { label: id ? t('替换') : t('添加'), glyph: id ? 'ExchangeAlt' : 'Plus', onClick: () => pick(index) }),
        model.positioned && h(Tool, { label: t('整理空位'), glyph: 'Broom', onClick: () => change(index, { compact: true }),
          disabled: last < model.count || last >= pageLimit, title: t('按原顺序向前挪动动作，将空位集中到末尾。') })),
    h('span', { className: 'st-spacer' }),
    h(Tool, { label: removeLabel, glyph: 'TrashAlt', onClick: remove, className: 'st-tool page-remove',
      disabled: !selected, title: removeLabel + ' (Delete) · ' + scopeHint() }));
  }

  function pick(index) {
    const { items, model } = state();
    const current = slotId(model.slots[index]);
    const body = dialog((current ? t('替换动作') : t('添加动作')) + ' · ' + position(index));
    const modal = body.closest('dialog');
    renderDialog(body, h(ActionPicker, {
      actions: items.filter((item) => item.type === 1), current,
      choose(id) { modal.close(); change(index, { id }); },
    }));
  }

  function open(index) {
    const { items, model } = state();
    const id = slotId(model.slots[index]);
    const action = actionsById(items).get(id);
    if (action) openRelated(action.key);
    else pick(index);
  }

  function keydown(event, index) {
    if (event.nativeEvent.isComposing) return;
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

  function link() {
    const { model, items, doc } = state();
    const page = items.find((item) => item.type === 11 && slotId(item.id) === model.alias && item.id !== doc.item?.id);
    return page
      ? h(Tool, { label: t('打开引用页 · {0}', pageTitle(page.title)), glyph: 'ExternalLinkAlt',
        onClick: () => openRelated(page.key), className: 'st-tool st-tint' })
      : h('p', { className: 'st-hint' }, t('目录中未找到被引用的动作页。'));
  }

  function render() {
    const snapshot = state();
    const { model, items, index, doc } = snapshot;
    if (selectionDoc !== doc) selection = null;
    selectionDoc = doc;
    if (model.alias) return renderInto(canvas, h('section', { className: 'page-frame' },
      h('h3', null, t('此页引用其他动作页')), link()));
    const actions = actionsById(items);
    const cells = Array.from({ length: count() }, (_, i) => {
      const id = slotId(model.slots[i]);
      const item = actions.get(id);
      const title = item ? label(item.title) : id ? t('未同步的动作') : t('空位');
      return h(Tile, {
        key: i, action: item, id, 'aria-label': position(i) + ' · ' + title,
        title: [title, item?.description || (!item && id), item ? t('双击打开动作') : t('双击选择动作')].filter(Boolean).join('\n'),
        'aria-pressed': selection ? selection.has(i) : index === i, tabIndex: i === index ? 0 : -1,
        onClick: (event) => selectCell(i, event),
        onDoubleClick() { if (!selection) open(i); },
        onKeyDown: (event) => keydown(event, i),
        onContextMenu: (event) => contextMenu(event, i, item, id),
        draggable: Boolean(id),
        onDragStart(event) {
          if (selection) return event.preventDefault();
          drag = { from: i };
          event.dataTransfer.setData('text/plain', title);
          event.dataTransfer.effectAllowed = 'move';
        },
        onDragEnd() {
          drag = null;
          canvas.querySelector('.drop-target')?.classList.remove('drop-target');
        },
        onDragOver(event) {
          if (!drag) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = drag.id ? 'copy' : 'move';
          if (drag.from !== i) event.currentTarget.classList.add('drop-target');
        },
        onDragLeave(event) { event.currentTarget.classList.remove('drop-target'); },
        onDrop(event) {
          if (!drag) return;
          event.preventDefault();
          event.currentTarget.classList.remove('drop-target');
          const value = drag;
          drag = null;
          if (value.from !== i) change(i, value);
        },
      });
    });
    renderInto(canvas, h('section', { className: selection ? 'page-frame selecting' : 'page-frame' },
      editBar(snapshot),
      h('div', { className: 'page-grid', role: 'group', 'aria-label': t('动作位置') }, cells),
      h('p', { className: 'page-help' }, selection ? t('Shift 连选 · Delete 移除 · Esc 退出多选') : t('双击打开动作或选择空位，拖动可交换位置。')),
      h('p', { className: 'page-scope' }, scopeHint()),
      h('div', { className: 'page-mobile' }, h(Tool, { label: t('调整位置'), glyph: 'SlidersH', onClick: () => showPane('inspector') }))));
  }

  function toolbar(bar) {
    const snapshot = state();
    const { model } = snapshot;
    const addRow = () => {
      if (count() >= pageLimit) return notify(t('已达到网页编辑上限。'));
      const start = count();
      capacity = start + 4;
      selection = null;
      choose(start, true);
      canvas.scrollTop = canvas.scrollHeight;
    };
    renderInto(bar, h(Fragment, null,
      h('span', { className: 'page-info' },
        h(Icon, { spec: 'fa:Solid_' + (model.exe === '_global' ? 'Globe' : 'Desktop'), className: 'ui-icon' }),
        h('strong', null, model.exe === '_global' ? t('全局面板') : model.exe === 'common' ? t('通用面板') : model.group || t('未指定程序')),
        h('span', null, model.positioned ? t('固定位置') : t('跟随排列'))),
      h('span', { className: 'st-spacer' }),
      !model.alias && h(Fragment, null,
        h('span', { className: 'page-count' }, t('{0} 个动作', model.count)),
        model.positioned && h(Tool, { label: t('加一行'), glyph: 'Plus', className: 'st-link', onClick: addRow }),
        h(PageSaveButton, { ...snapshot, onSaved, notify }))));
  }

  function inspector() {
    const { index, model, items } = state();
    if (model.alias) return link();
    const id = slotId(model.slots[index]);
    const actions = actionsById(items);
    const action = actions.get(id);
    if (selection) {
      const missing = [...selection].filter((i) => !actions.has(slotId(model.slots[i]))).length;
      return h('div', { className: 'page-selection' },
        h('h3', null, t('已选 {0} 项', selection.size)), h('p', { className: 'st-hint' }, scopeHint()),
        missing > 0 && h('p', { className: 'page-warning' }, t('其中有 {0} 个未同步的动作。', missing)),
        h(Tool, { label: t('移除 {0} 项', selection.size), glyph: 'TrashAlt', onClick: remove,
          className: 'st-tool page-remove', disabled: !selection.size }),
        h(Tool, { label: t('退出多选'), glyph: 'Times', onClick: () => selectGroup('toggle') }));
    }
    const options = id && Array.from({ length: model.positioned ? count() : model.slots.length }, (_, i) => {
      const value = slotId(model.slots[i]);
      const name = actions.get(value)?.title || (value ? t('未同步') : t('空位'));
      return h('option', { key: i, value: i }, (i + 1) + ' · ' + name);
    });
    return h('div', { className: 'page-selection' },
      h('h3', null, position(index)),
      h('div', { className: 'page-action-name' },
        h(Icon, { spec: action?.icon, fallback: id ? kinds[1].icon : 'fa:Solid_Plus' }),
        h('strong', null, action ? label(action.title) : id ? t('未同步的动作') : t('空位'))),
      action?.description && h('p', { className: 'st-hint' }, action.description),
      id && !action && h('code', { className: 'st-hint' }, id),
      action && h(Tool, { label: t('打开动作设计器'), glyph: 'ExternalLinkAlt', onClick: () => open(index), className: 'st-tool st-tint' }),
      h(Tool, { label: id ? t('替换动作') : t('选择动作'), glyph: 'Plus', onClick: () => pick(index), className: 'st-tool page-choose' }),
      id && h(Fragment, null,
        h('label', { className: 'st-field' }, h('span', null, t('与其他位置交换')),
          h('select', { 'aria-label': t('交换位置'), value: index, onChange: (e) => change(Number(e.target.value), { from: index }) }, options)),
        h(Tool, { label: t('清空位置'), glyph: 'TrashAlt', onClick: remove, className: 'st-tool page-remove' })),
      !model.positioned && h('p', { className: 'st-hint' }, t('跟随排列会跳过空位，新动作自动排在末尾。')));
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
