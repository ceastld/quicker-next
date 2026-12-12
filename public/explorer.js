import { t, locale, sourceLabel } from './i18n.js';
import { element as el, icon } from './icons.js';
import { createSceneFilters, actionView, sceneRows, markGroup } from './scenes.js';
import { kinds, pageTitle } from './model.js';

const pageSize = 100;
const types = [1, 2, 11, 3];
function displayGroup(item) {
  if (item.type === 11 && item.exe === '_global') return t('全局面板');
  if (item.type === 11 && item.exe === 'common') return t('通用面板');
  return item.group;
}

function button(className, label) {
  const control = el('button', className, label);
  control.type = 'button';
  return control;
}

function branchRows(children, parent, collapsed) {
  const stack = [parent];
  const rows = [];
  for (const child of children) {
    const level = Math.max(1, child.level);
    stack.length = Math.min(stack.length, level);
    const owner = stack.at(-1);
    if (!owner) {
      stack.push(null);
      continue;
    }
    owner.expandable = true;
    const id = JSON.stringify([parent.id, child.path]);
    const row = { id, item: parent.item, child, parent: owner, label: child.name,
      glyph: child.icon, depth: owner.depth + 1, expanded: !collapsed.has(id) };
    if (owner.expanded) rows.push(row);
    stack.push(owner.expanded ? row : null);
  }
  return rows;
}

export function createExplorer(container, actions) {
  const choiceLabels = [];
  function choices(label, values) {
    const control = el('select');
    for (const [value] of values) control.append(new Option('', value));
    choiceLabels.push(() => {
      control.setAttribute('aria-label', t(label));
      values.forEach(([, name], i) => { control.options[i].textContent = t(name); });
    });
    return control;
  }
  container.classList.add('resource-explorer');
  const toolbar = el('div', 'explorer-filter');
  const searchBox = el('label', 'explorer-search');
  const search = el('input');
  search.type = 'search';
  search.autocomplete = 'off';

  searchBox.append(search);
  const preferences = button('explorer-view');

  preferences.setAttribute('aria-expanded', 'false');
  preferences.setAttribute('aria-haspopup', 'dialog');
  const options = el('div', 'explorer-options explorer-popup');
  options.setAttribute('role', 'dialog');
  options.hidden = true;
  toolbar.append(searchBox, preferences, options);
  function field(label, ...controls) {
    const row = el('label', 'explorer-field');
    const name = el('span');
    choiceLabels.push(() => { name.textContent = t(label); });
    row.append(name, ...controls);
    return row;
  }
  const group = choices('目录分组', [['none', '不分组'], ['tag', '按标签分组']]);
  const sort = choices('目录排序', [['updated', '最近编辑'], ['name', '名称排序']]);
  const actionGroup = choices('动作分组方式', [
    ['sceneGroup', '场景与分组'], ['scene', '按场景'], ['none', '不分组'], ['tag', '按标签'], ['edited', '编辑时间'],
  ]);
  const actionSort = choices('动作排序', [['panel', '面板顺序'], ['updated', '最近编辑'], ['name', '名称排序']]);
  const groupField = field('分组', group, actionGroup);
  const uncategorized = el('label', 'scene-uncategorized');
  const includeFree = el('input');
  includeFree.type = 'checkbox';
  includeFree.checked = true;
  const uncategorizedLabel = el('span');
  uncategorized.append(includeFree, uncategorizedLabel);
  const sceneFilters = createSceneFilters(filterList, actions.retryScenes);
  // 加载失败与重试提示留在侧栏，不随弹层收起。
  const sceneNote = el('div', 'explorer-alert');
  sceneNote.append(sceneFilters.bar.querySelector('.scene-note'));
  const filterTitle = el('div', 'explorer-popup-title');
  choiceLabels.push(() => { filterTitle.textContent = t('筛选'); });
  const restore = button('explorer-restore');
  options.append(groupField, field('排序', sort, actionSort), uncategorized, filterTitle, sceneFilters.bar, restore);
  const summary = el('div', 'scene-summary');
  const summaryLabel = el('span');
  summaryLabel.setAttribute('role', 'status');
  const clear = button('scene-clear');
  const expandAll = button('scene-expand');
  summary.append(summaryLabel, clear);
  preferences.before(expandAll);
  const prefs = 'quicker.explorer.actions.v1';
  try {
    const saved = JSON.parse(localStorage.getItem(prefs));
    for (const [element, value] of [[actionGroup, saved?.group], [actionSort, saved?.sort]]) {
      if ([...element.options].some((item) => item.value === value)) element.value = value;
    }
    includeFree.checked = saved?.includeFree !== false;
  } catch { /* 保持默认视图 */ }
  actionGroup.onchange = actionSort.onchange = includeFree.onchange = () => {
    try {
      localStorage.setItem(prefs, JSON.stringify({
        group: actionGroup.value, sort: actionSort.value, includeFree: includeFree.checked,
      }));
    } catch { /* 仅当前会话有效 */ }
    filterList();
  };

  const segments = el('nav', 'explorer-segments');

  const tree = el('div', 'explorer-tree');
  tree.setAttribute('role', 'tree');
  const list = el('div', 'explorer-body');
  const empty = el('p', 'explorer-empty');
  empty.setAttribute('role', 'status');
  const more = button('explorer-more');
  list.append(tree, empty, more);
  container.replaceChildren(segments, toolbar, sceneNote, summary, list);

  let type = 1;
  let query = '';
  let limit = pageSize;
  let composing = false;
  let timer;
  let lastSelection;
  let selectedChild;
  let focusedId;
  const expanded = new Set();
  const collapsed = new Set();
  const controls = new Map();
  let selectedPlacement;
  let searchClosed = new Set();
  let previousFilter;
  let folders = [];
  let sceneClosed = collapsed;
  function resetFilters() {
    sceneFilters.clear();
    includeFree.checked = true;
    type = 1;
    search.value = '';
    includeFree.onchange();
  }
  clear.onclick = resetFilters;
  expandAll.onclick = () => {
    const collapse = folders.some((id) => !sceneClosed.has(id));
    for (const id of folders) {
      if (collapse) sceneClosed.add(id);
      else sceneClosed.delete(id);
    }
    render();
  };

  function renderActions(items, selectedKey, revealKey, changed) {
    const data = actions.scenes();
    sceneFilters.update(data, items);
    const choice = sceneFilters.get();
    const filtered = Boolean(choice.scene || choice.group || choice.pinned || query || !includeFree.checked);
    const sceneFilterActive = Boolean(choice.scene || choice.group || choice.pinned);
    summary.hidden = !filtered;
    const grouping = sceneFilters.ready() ? actionGroup.value : 'none';
    const spec = { ...choice, grouping, order: actionSort.value, query, includeUnplaced: includeFree.checked };
    const signature = JSON.stringify(spec);
    if (signature !== previousFilter) {
      searchClosed = new Set();
      previousFilter = signature;
    }
    sceneClosed = filtered ? searchClosed : collapsed;
    const view = actionView(sceneFilters.index(), spec);
    const picked = selectedChild?.id ?? selectedPlacement;
    const result = sceneRows(view, {
      closed: sceneClosed, selectedKey, selectedRow: picked, reveal: Boolean(revealKey || changed),
      limit, children(row) {
        const childItems = actions.children(row.item) ?? [];
        row.expandable = childItems.length > 0;
        row.expanded = expanded.has(row.id);
        return row.expandable && row.expanded ? branchRows(childItems, row, sceneClosed) : [];
      },
    });
    folders = view.sections.flatMap((part) => [part, ...part.children]).filter((part) => part.title).map((part) => part.id);
    const allClosed = folders.every((id) => sceneClosed.has(id));
    const hint = allClosed ? t('展开全部场景和分组') : t('收起全部场景和分组');
    if (expandAll.title !== hint) {
      expandAll.title = hint;
      expandAll.setAttribute('aria-label', hint);
      expandAll.replaceChildren(icon(allClosed ? 'fa:Solid_AngleDoubleDown' : 'fa:Solid_AngleDoubleUp', '', 'ui-icon'));
    }
    expandAll.hidden = !folders.length;
    clear.hidden = !filtered;
    summaryLabel.textContent = filtered ? t('{0} / {1} 个动作', view.unique, view.total) : t('{0} 个动作', view.unique);
    includeFree.disabled = Boolean(choice.scene);
    preferences.classList.toggle('custom', actionGroup.value !== 'sceneGroup' || actionSort.value !== 'panel'
      || !includeFree.checked || sceneFilterActive);
    updateTree(result.rows, result.selected, changed, result.remaining);
    if (!result.rows.length && filtered) empty.textContent = t('没有符合筛选条件的动作');
    actions.showScenes(view, { active: filtered, signature, status: data.status });
  }

  function filterList() {
    clearTimeout(timer);
    query = search.value.trim().toLowerCase();
    limit = pageSize;
    list.scrollTop = 0;
    render();
  }

  function selectType(next) {
    type = next;
    search.value = '';
    filterList();
  }

  for (const id of types) {
    const tab = button('explorer-segment');
    tab.dataset.kind = String(id);
    tab.onclick = () => selectType(id);
    segments.append(tab);
  }

  function localizeControls() {
    for (const refresh of choiceLabels) refresh();
    search.setAttribute('aria-label', t('搜索目录'));
    preferences.title = t('分组与排序');
    preferences.setAttribute('aria-label', preferences.title);
    options.setAttribute('aria-label', preferences.title);
    uncategorizedLabel.textContent = t('显示未分类');
    restore.textContent = t('恢复默认');
    clear.textContent = t('清除筛选');
    segments.setAttribute('aria-label', t('资源类型'));
    for (const tab of segments.children) tab.textContent = kinds[tab.dataset.kind].name;
  }
  localizeControls();

  function showOptions(open) {
    options.hidden = !open;
    preferences.setAttribute('aria-expanded', String(open));
  }
  preferences.onclick = () => showOptions(options.hidden);
  function pickerOpen(node) {
    try { return node.matches(':open'); } catch { return false; }
  }
  options.onkeydown = (event) => {
    if (event.key !== 'Escape' || pickerOpen(event.target)) return;
    event.stopPropagation();
    showOptions(false);
    preferences.focus();
  };
  document.addEventListener('pointerdown', (event) => {
    if (!options.hidden && !options.contains(event.target) && !preferences.contains(event.target)) showOptions(false);
  });
  restore.onclick = () => {
    sceneFilters.clear();
    actionGroup.value = 'sceneGroup';
    actionSort.value = 'panel';
    group.value = 'none';
    sort.value = 'updated';
    includeFree.checked = true;
    includeFree.onchange();
  };
  sort.onchange = group.onchange = filterList;
  search.oncompositionstart = () => {
    clearTimeout(timer);
    composing = true;
  };
  search.oncompositionend = () => {
    composing = false;
    filterList();
  };
  search.oninput = () => {
    clearTimeout(timer);
    if (!composing) timer = setTimeout(filterList, 120);
  };
  function clearSearch() {
    search.value = '';
    filterList();
  }
  search.ondblclick = clearSearch;
  search.onkeydown = (event) => {
    if (composing || event.isComposing) return;
    if (event.key === 'Escape' && search.value) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
    }
    if (event.key === 'ArrowDown' || event.key === 'Enter') {
      event.preventDefault();
      if (query !== search.value.trim().toLowerCase()) filterList();
      const first = tree.querySelector('[data-key]');
      if (event.key === 'Enter' && first) activate(controls.get(first.dataset.row).row, true);
      else tree.firstElementChild?.focus();
    }
  };
  more.onclick = () => {
    const start = tree.childElementCount;
    limit += pageSize;
    render();
    tree.children[start]?.focus();
  };

  function toggle(row) {
    const set = row.child || !row.item ? (type === 1 ? sceneClosed : collapsed) : expanded;
    if (set.has(row.id)) set.delete(row.id);
    else set.add(row.id);
    render();
  }

  function activate(row, pin) {
    if (!row.item) {
      toggle(row);
      return;
    }
    selectedPlacement = type === 1 ? row.id : undefined;
    selectedChild = row.child ? { id: row.id, owner: row.item.key } : undefined;
    if (row.child) actions.openChild(row.item.key, row.child.path);
    else if (pin) actions.pin(row.item.key);
    else actions.open(row.item.key);
  }

  function createRow() {
    const node = el('div', 'explorer-row');
    node.setAttribute('role', 'treeitem');
    const arrow = el('span', 'explorer-arrow');
    arrow.append(icon('fa:Solid_ChevronRight', '', 'ui-icon'));
    const label = el('span', 'explorer-label');
    const meta = el('span', 'explorer-meta');
    const control = { node, label, meta, arrow };
    node.append(arrow, label, meta);
    node.ondragstart = (event) => {
      if (!actions.drag?.(control.row.item?.key)) return event.preventDefault();
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData('text/plain', control.row.label);
    };
    node.ondragend = () => actions.drag?.(null);
    node.onfocus = () => {
      const previous = controls.get(focusedId);
      if (previous) previous.node.tabIndex = -1;
      focusedId = control.row.id;
      node.tabIndex = 0;
    };
    node.onclick = (event) => {
      const { row } = control;
      if (event.detail > 1) return;
      if (row.expandable && arrow.contains(event.target)) toggle(row);
      else activate(row, false);
    };
    node.ondblclick = (event) => {
      const { row } = control;
      if (control.attach?.contains(event.target)) return;
      if (row.item && !row.child && !arrow.contains(event.target)) activate(row, true);
    };
    node.onkeydown = (event) => {
      const { row } = control;
      if (event.target !== node) return;
      if (event.altKey && event.key === 'Enter' && control.attach) {
        event.preventDefault();
        if (!event.repeat) control.attach.click();
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (!event.repeat) activate(row, event.key === 'Enter');
        return;
      }
      let target;
      switch (event.key) {
        case 'ArrowDown': target = node.nextElementSibling ?? (!more.hidden && more); break;
        case 'ArrowUp': target = node.previousElementSibling ?? search; break;
        case 'Home': target = tree.firstElementChild; break;
        case 'End': target = tree.lastElementChild; break;
        case 'ArrowLeft':
          if (row.expandable && row.expanded) toggle(row);
          else target = controls.get(row.parent?.id)?.node;
          break;
        case 'ArrowRight':
          if (row.expandable && !row.expanded) toggle(row);
          else if (row.expandable) target = node.nextElementSibling;
          break;
        default: return;
      }
      event.preventDefault();
      if (target) target.focus();
    };
    return control;
  }

  function updateRow(row, selected) {
    const control = controls.get(row.id) ?? createRow();
    const { node, label, arrow, meta } = control;
    node.draggable = !row.child && row.item?.type === 1 && Boolean(actions.canDrag?.());
    if (actions.attach && row.item && !row.child && [1, 2].includes(row.item.type)) {
      if (!control.attach) {
        const attach = button('explorer-attach');
        attach.tabIndex = -1;
        attach.append(icon('fa:Regular_CommentDots', '', 'ui-icon'));
        attach.onclick = (event) => {
          event.stopPropagation();
          if (event.detail <= 1) actions.attach(control.row.item.key);
        };
        node.append(attach);
        control.attach = attach;
        node.setAttribute('aria-keyshortcuts', 'Alt+Enter');
      }
      control.attach.title = t('添加到 Agent 对话') + ' (Alt+Enter)';
      control.attach.setAttribute('aria-label', t('将「{0}」添加到对话', row.label));
    } else if (control.attach) {
      control.attach.remove();
      control.attach = null;
      node.removeAttribute('aria-keyshortcuts');
    }
    const glyph = row.glyph || (row.item ? kinds[row.child ? 2 : row.item.type].icon : 'fa:Solid_Folder');
    if (control.glyph !== glyph) {
      control.picture?.remove();
      control.picture = icon(glyph, row.item ? kinds[row.child ? 2 : row.item.type].icon : 'fa:Solid_Folder');
      node.insertBefore(control.picture, label);
      control.glyph = glyph;
    }
    node.dataset.row = row.id;
    if (row.item) node.dataset.key = row.item.key;
    if (row.child) node.dataset.path = row.child.path;
    node.classList.toggle('explorer-group', !row.item);
    node.classList.toggle('scene-row', row.folder?.kind === 'scene');
    node.classList.toggle('group-row', row.folder?.kind === 'group');
    markGroup(node, row.folder?.group);
    if (row.pinned && !control.pin) {
      control.pin = icon('fa:Solid_Thumbtack', '', 'ui-icon');
      control.pin.classList.add('pinned-icon');
      node.insertBefore(control.pin, meta);
    } else if (!row.pinned && control.pin) {
      control.pin.remove();
      control.pin = undefined;
    }
    node.style.paddingLeft = (4 + Math.min(row.depth, 6) * 13) + 'px';
    node.setAttribute('aria-level', row.depth + 1);
    node.setAttribute('aria-selected', String(row === selected));
    if (row.expandable) node.setAttribute('aria-expanded', String(row.expanded));
    else node.removeAttribute('aria-expanded');
    arrow.title = row.expandable ? (row.expanded ? t('折叠') : t('展开')) : '';
    label.textContent = row.label;
    meta.textContent = row.meta ?? '';
    const action = row.item?.sample ? t('单击打开示例') : t('单击预览，双击或按 Enter 固定打开');
    const revision = row.item && !row.child && !row.item.sample && row.item.revision != null && 'r' + row.item.revision;
    node.title = [row.label, row.pinned && t('已置顶'), row.path, row.folder?.scene?.exe, row.item?.description, revision, row.item && !row.child && action]
      .filter(Boolean).join('\n');
    node.tabIndex = row.id === focusedId ? 0 : -1;
    control.row = row;
    controls.set(row.id, control);
    return node;
  }

  function render(revealKey) {
    if (!preferences.firstChild) {
      searchBox.prepend(icon('fa:Solid_Search', '', 'ui-icon'));
      preferences.append(icon('fa:Solid_Filter', '', 'ui-icon'));
    }
    const current = actions.selected();
    const selectedKey = current?.key;
    const changed = lastSelection !== selectedKey;
    if (changed) {
      const previous = controls.get(selectedPlacement)?.row;
      if (previous && previous.item?.key !== selectedKey) selectedPlacement = undefined;
      lastSelection = selectedKey;
      if (selectedChild?.owner !== selectedKey) selectedChild = undefined;
      if (current && type !== current.type) {
        type = current.type;
        search.value = query = '';
        limit = pageSize;
        list.scrollTop = 0;
      }
    }
    const items = actions.items();
    for (const tab of segments.children) {
      const id = Number(tab.dataset.kind);
      const count = items.filter((item) => item.type === id).length;
      tab.setAttribute('aria-pressed', String(id === type));
      tab.title = kinds[id].name + ' · ' + count;
    }
    search.placeholder = type === 1 ? t('搜索动作、场景或分组') : t('筛选{0}…', kinds[type].name);
    search.title = type === 1 ? t('搜索名称、说明、场景、分组、标签或 ID') : t('搜索名称、说明、标签或 ID');
    actionGroup.hidden = actionSort.hidden = uncategorized.hidden = filterTitle.hidden = sceneFilters.bar.hidden
      = sceneNote.hidden = summary.hidden = expandAll.hidden = type !== 1;
    sort.hidden = type === 1;
    group.hidden = type !== 2;
    groupField.hidden = type === 11 || type === 3;
    tree.setAttribute('aria-label', kinds[type].name);
    if (type === 1) return renderActions(items, selectedKey, revealKey, changed);
    preferences.classList.toggle('custom', group.value !== 'none' || sort.value !== 'updated');
    const visible = items.filter((item) => item.type === type && (!query ||
      [item.title, item.description, item.id, item.group, displayGroup(item), item.exe,
        type === 11 ? pageTitle(item.title) : '', ...(item.tags ?? [])]
        .some((part) => part?.toLowerCase().includes(query))));
    const grouped = type === 11 || type === 3;
    const collator = new Intl.Collator(locale(), { numeric: true, sensitivity: 'base' });
    const category = (item) => (grouped ? item.group : item.tags?.[0]) || null;
    const categoryLabel = (item) => grouped
      ? displayGroup(item) || (type === 11 ? t('其他动作页') : t('未分组')) : category(item) || t('未分类');
    const byName = (a, b) => collator.compare(a.title, b.title);
    const rank = (item) => item.exe === '_global' ? 2 : item.exe === 'common' ? 0 : 1;
    visible.sort((a, b) => (grouped && (rank(a) - rank(b) || collator.compare(categoryLabel(a), categoryLabel(b))))
      || (sort.value === 'name' ? byName(a, b) : type === 11
        ? (a.order ?? 0) - (b.order ?? 0) || byName(a, b) : (Date.parse(b.updated) || 0) - (Date.parse(a.updated) || 0) || byName(a, b)));
    group.hidden = grouped;
    sort.options[0].textContent = type === 11 ? t('页面顺序') : t('最近编辑');
    if (revealKey) {
      const index = visible.findIndex((item) => item.key === revealKey);
      if (index >= limit) limit = pageSize * Math.ceil((index + 1) / pageSize);
      const match = visible[index];
      if (match) collapsed.delete(JSON.stringify([type, category(match)]));
    }
    const rows = [];
    const groups = new Map();
    for (const item of visible.slice(0, limit)) {
      let parent;
      let section = rows;
      if (grouped || group.value === 'tag') {
        const name = category(item);
        const id = JSON.stringify([type, name]);
        if (!groups.has(name)) groups.set(name, { id, label: categoryLabel(item), expandable: true, expanded: !collapsed.has(id),
          depth: 0, children: [], meta: 0 });
        parent = groups.get(name);
        if (changed && selectedKey === item.key) {
          collapsed.delete(id);
          parent.expanded = true;
        }
        parent.meta++;
        if (!parent.expanded) continue;
        section = parent.children;
      }
      const row = { id: item.key, label: type === 11 ? pageTitle(item.title) : item.title, item, parent,
        depth: parent ? 1 : 0, glyph: item.icon, expanded: expanded.has(item.key),
        meta: type === 11 && item.count != null ? (item.alias ? t('引用') : String(item.count))
          : item.disabled ? t('已禁用') : '' };
      section.push(row);
      if (item.type === 1 || item.type === 2) {
        const children = actions.children(item) ?? [];
        row.expandable = children.length > 0;
        if (row.expandable && row.expanded) section.push(...branchRows(children, row, collapsed));
      }
    }
    for (const next of groups.values()) rows.push(next, ...next.children);
    const selected = rows.find((row) => row.id === selectedChild?.id) ?? rows.find((row) => row.id === selectedKey);
    updateTree(rows, selected, changed, visible.length - limit);
  }

  function updateTree(rows, selected, changed, remaining) {
    const keys = new Set(rows.map((row) => row.id));
    if (!keys.has(focusedId) || changed) focusedId = selected?.id ?? rows[0]?.id;
    // 键控更新保留行节点，让单击触发的预览重绘不会打断后续双击。
    for (const [key, control] of controls) {
      if (keys.has(key)) continue;
      control.node.remove();
      controls.delete(key);
    }
    for (const [index, row] of rows.entries()) {
      const node = updateRow(row, selected);
      if (tree.children[index] !== node) tree.insertBefore(node, tree.children[index] ?? null);
    }
    empty.hidden = rows.length > 0;
    empty.textContent = query ? t('没有匹配的{0}', kinds[type].name) : t('暂无{0}', kinds[type].name);
    more.hidden = remaining <= 0;
    more.textContent = t('显示更多（还有 {0} 项）', Math.max(0, remaining));
  }

  function reset() {
    clearTimeout(timer);
    composing = false;
    lastSelection = focusedId = selectedChild = selectedPlacement = previousFilter = undefined;
    sceneFilters.clear();
    collapsed.clear();
    expanded.clear();
    group.value = 'none';
    sort.value = 'updated';
    showOptions(false);
    selectType(1);
  }

  function focusSearch() {
    search.focus();
    search.select();
  }

  function reveal(item) {
    clearTimeout(timer);
    type = item.type;
    search.value = query = '';
    selectedChild = undefined;
    limit = pageSize;
    if (type === 1) {
      sceneFilters.clear();
      selectedPlacement = undefined;
      if (!includeFree.checked && !sceneFilters.index()?.byAction.has(item.key)) includeFree.checked = true;
    }
    render(item.key);
    tree.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }

  return { render, reset, focusSearch, selectType, reveal, resetFilters,
    refreshLanguage() {
      const scroll = list.scrollTop;
      localizeControls();
      sceneFilters.refreshLanguage();
      render();
      list.scrollTop = scroll;
    },
    showActions() { if (type === 1) render(); else selectType(1); },
    choosePlacement(row) { selectedPlacement = row.id; selectedChild = undefined; },
  };
}

// 只检索当前账号的本机草稿、已打开文档与同步目录，选中结果前不读取云端正文。
export function quickMatches(entries, query) {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return entries;
  const words = normalized.split(/\s+/);
  const scores = [[], [], [], []];
  for (const entry of entries) {
    const name = entry.title.toLowerCase();
    if (name === normalized) scores[0].push(entry);
    else if (name.startsWith(normalized)) scores[1].push(entry);
    else if (words.every((word) => name.includes(word))) scores[2].push(entry);
    else {
      const kind = kinds[entry.type]?.name || '';
      const page = entry.type === 11 ? pageTitle(entry.title) : '';
      const text = [name, entry.source, sourceLabel(entry.source || ''), kind, sourceLabel(kind),
        page, sourceLabel(page), entry.group, displayGroup(entry), entry.exe, entry.id, entry.description, entry.locations,
        ...(entry.tags ?? [])].join(' ').toLowerCase();
      if (words.every((word) => text.includes(word))) scores[3].push(entry);
    }
  }
  return scores.flat();
}

export function createQuickOpen({ entries, open }) {
  const box = document.getElementById('quick-open');
  const input = document.getElementById('quick-query');
  const panel = document.getElementById('quick-panel');
  const label = document.getElementById('quick-label');
  const list = document.getElementById('quick-results');
  if (/Mac|iPhone|iPad/.test(navigator.platform)) box.querySelector('kbd').textContent = '⌘ K';
  let results = [];
  let index = -1;
  let composing = false;
  let source;

  function close() {
    panel.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    list.replaceChildren();
    input.value = '';
    source = null;
    results = [];
    index = -1;
    composing = false;
  }
  function highlight(next, scroll = false) {
    list.children[index]?.setAttribute('aria-selected', 'false');
    index = next;
    const row = list.children[index];
    if (!row) {
      input.removeAttribute('aria-activedescendant');
      return;
    }
    row.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', row.id);
    if (scroll) row.scrollIntoView({ block: 'nearest' });
  }
  function activate(i) {
    const entry = results[i];
    if (!entry) return;
    close();
    input.blur();
    open(entry);
  }
  function render() {
    source ??= entries();
    const query = input.value.trim();
    const matches = quickMatches(source, query);
    results = matches.slice(0, query ? 60 : 10);
    label.textContent = !matches.length ? (query ? t('没有匹配的资源或草稿') : t('目录和草稿为空'))
      : !query ? t('快速打开') : matches.length > results.length ? t('{0} 个结果 · 显示前 60 项', matches.length) : t('{0} 个结果', matches.length);
    panel.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    list.replaceChildren();
    for (const [i, row] of results.entries()) {
      const button = el('div', 'quick-result');
      button.id = 'quick-result-' + i;
      button.setAttribute('role', 'option');
      const kind = kinds[row.type];
      const title = row.type === 11 ? pageTitle(row.title) : row.title;
      button.append(icon(row.icon, kind?.icon || 'fa:Solid_FileAlt'), el('strong', '', title),
        el('span', 'quick-kind', [kind?.name, displayGroup(row)].filter(Boolean).join(' · ')),
        el('small', '', row.source));
      button.title = [title, row.description, row.id].filter(Boolean).join('\n');
      button.onmousedown = (event) => event.preventDefault();
      button.onclick = () => activate(i);
      button.onpointermove = () => { if (i !== index) highlight(i); };
      list.append(button);
    }
    list.scrollTop = 0;
    highlight(results.length ? 0 : -1);
  }
  input.onfocus = render;
  input.onclick = () => { if (panel.hidden) render(); };
  input.oncompositionstart = () => { composing = true; };
  input.oncompositionend = () => { composing = false; render(); };
  input.oninput = () => { if (!composing) render(); };
  input.onkeydown = (event) => {
    if (composing || event.isComposing) return;
    if (event.key === 'Escape') {
      close();
      input.blur();
    } else if (event.key === 'Enter') activate(index);
    else if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
      if (panel.hidden) render();
      else if (results.length) highlight((index + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length, true);
    } else if (event.key === 'Tab') {
      close();
      return;
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };
  document.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k' || input.disabled
        || event.isComposing || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    input.focus();
    input.select();
    if (panel.hidden) render();
  });
  function dismiss(event) {
    if (!panel.hidden && !box.contains(event.target)) close();
  }
  document.addEventListener('pointerdown', dismiss);
  document.addEventListener('focusin', dismiss);
  return {
    close,
    refreshLanguage() {
      if (panel.hidden) return;
      const selected = index;
      const scroll = list.scrollTop;
      source = null;
      render();
      if (selected >= 0 && results[selected]) highlight(selected);
      list.scrollTop = scroll;
    },
  };
}
