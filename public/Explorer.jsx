import { createRef, useEffect, useRef, useState } from 'react';
import { t, locale } from './i18n.js';
import { displayGroup, explorerTypes } from './explorer.js';
import { actionView, markerStyle, sceneIndex, sceneRows } from './scenes.js';
import { kinds, pageTitle } from './model.js';
import { Icon, renderInto } from './ui.js';

const pageSize = 100;
const prefs = 'quicker.explorer.actions.v1';
const groupings = [['sceneGroup', '场景与分组'], ['scene', '按场景'], ['none', '不分组'], ['tag', '按标签'], ['edited', '编辑时间']];
const orders = [['panel', '面板顺序'], ['updated', '最近编辑'], ['name', '名称排序']];
const defaults = { group: 'sceneGroup', sort: 'panel', includeFree: true };
const emptyFilters = { scene: '', group: '', pinned: false };

function preferences() {
  const result = { ...defaults };
  try {
    const saved = JSON.parse(localStorage.getItem(prefs));
    if (groupings.some(([key]) => saved?.group === key)) result.group = saved.group;
    if (orders.some(([key]) => saved?.sort === key)) result.sort = saved.sort;
    result.includeFree = saved?.includeFree !== false;
  } catch { /* 保持默认视图 */ }
  return result;
}

function filterOptions(index, data, filters) {
  const scenes = [['', t('全部场景')], ...index.folders.map((s) => [s.key, s.name + ' (' + s.count + ')'])];
  if (index.unplaced) scenes.push(['~unplaced', t('未分类 ({0})', index.unplaced)]);
  if (!scenes.some(([key]) => key === filters.scene)) filters.scene = '';
  const folders = index.folders.filter((item) => !filters.scene || item.key === filters.scene);
  const groups = [['', t('全部分组')]];
  for (const folder of folders) {
    for (const item of folder.groups) {
      groups.push([item.key, (filters.scene ? '' : folder.name + ' / ') + item.name + ' (' + item.count + ')']);
    }
  }
  const n = folders.reduce((sum, item) => sum + item.ungrouped, 0);
  if (n) groups.push(['~ungrouped', t('未分组 ({0})', n)]);
  if (!groups.some(([key]) => key === filters.group)) filters.group = '';
  const ready = !data.status || data.status === 'ready';
  const canPin = ready && filters.scene !== '~unplaced' && index.placements.some((p) => p.isPinned);
  if (!canPin) filters.pinned = false;
  const failed = data.status === 'error';
  const message = failed ? t('场景加载失败，已显示全部动作') : data.status === 'loading' ? t('正在读取场景…')
    : data.skipped ? t('{0} 项场景数据未能读取', data.skipped) : index.missing ? t('{0} 个引用未同步', index.missing) : '';
  return { scenes, groups, canPin, ready, message, retry: failed || data.skipped };
}

function Choice({ label, pairs, value, disabled, change, filtered = false }) {
  return <select aria-label={t(label)} value={value} disabled={disabled} className={filtered && value ? 'is-filtered' : ''}
    title={filtered ? pairs.find(([key]) => key === value)?.[1] : undefined} onChange={(event) => change(event.target.value)}>
    {pairs.map(([key, text]) => <option key={key} value={key}>{filtered ? text : t(text)}</option>)}
  </select>;
}

function Options({ type, config, update, reset, scene, custom }) {
  const [open, setOpen] = useState(false);
  const toggle = useRef(null);
  const menu = useRef(null);
  useEffect(() => {
    if (!open) return;
    function dismiss(event) {
      if (!menu.current?.contains(event.target) && !toggle.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);
  function keydown(event) {
    if (event.key !== 'Escape') return;
    try { if (event.target.matches(':open')) return; } catch { /* 旧版浏览器 */ }
    event.stopPropagation();
    setOpen(false);
    toggle.current.focus();
  }
  const { view, filters } = config;
  return <>
    <button type="button" ref={toggle} className={'explorer-view' + (custom ? ' custom' : '')}
      aria-haspopup="dialog" aria-expanded={open} title={t('分组与排序')} aria-label={t('分组与排序')}
      onClick={() => setOpen(!open)}><Icon spec="fa:Solid_Filter" className="ui-icon" /></button>
    {open && <div className="explorer-options explorer-popup" role="dialog" aria-label={t('分组与排序')}
      ref={menu} onKeyDown={keydown}>
      {(type === 1 || type === 2) && <label className="explorer-field"><span>{t('分组')}</span>
        {type === 1 ? <Choice label="动作分组方式" pairs={groupings} value={view.group} change={(group) => update(view, { group })} />
          : <Choice label="目录分组" pairs={[['none', '不分组'], ['tag', '按标签分组']]}
            value={config.group} change={(group) => update(config, { group })} />}
      </label>}
      <label className="explorer-field"><span>{t('排序')}</span>
        {type === 1 ? <Choice label="动作排序" pairs={orders} value={view.sort} change={(sort) => update(view, { sort })} />
          : <Choice label="目录排序" pairs={[['updated', type === 11 ? '页面顺序' : '最近编辑'], ['name', '名称排序']]}
            value={config.sort} change={(sort) => update(config, { sort })} />}
      </label>
      {scene && <>
        <label className="scene-uncategorized">
          <input type="checkbox" checked={view.includeFree} disabled={!!filters.scene}
            onChange={(event) => update(view, { includeFree: event.target.checked })} />
          <span>{t('显示未分类')}</span>
        </label>
        <div className="explorer-popup-title">{t('筛选')}</div>
        <div className="explorer-options scene-filters">
          <Choice label="筛选场景" pairs={scene.scenes} value={filters.scene} disabled={!scene.ready || scene.scenes.length < 2}
            filtered change={(scene) => update(filters, { scene, group: '' })} />
          <Choice label="筛选分组" pairs={scene.groups} value={filters.group} disabled={scene.groups.length < 2}
            filtered change={(group) => update(filters, { group })} />
          <button type="button" className="scene-pin" aria-label={t('仅显示置顶动作')} title={t('仅显示置顶动作')}
            aria-pressed={filters.pinned} disabled={!scene.canPin} onClick={() => update(filters, { pinned: !filters.pinned })}>
            <Icon spec="fa:Solid_Thumbtack" className="ui-icon" />
          </button>
        </div>
      </>}
      <button type="button" className="explorer-restore" onClick={reset}>{t('恢复默认')}</button>
    </div>}
  </>;
}

function Row({ row, selected, active, focus, toggle, activate, actions, search }) {
  const { item, child, folder, expanded, expandable } = row;
  const menu = !child && item?.type === 1 ? (event) => actions.panelMenu(event, item, row.sceneExe) : undefined;
  const attach = actions.attach && item && !child && [1, 2].includes(item.type);
  const fallback = item ? kinds[child ? 2 : item.type].icon : 'fa:Solid_Folder';
  const action = item?.sample ? t('单击打开示例') : t('单击预览，双击或按 Enter 固定打开');
  const revision = item && !child && !item.sample && item.revision != null && 'r' + item.revision;
  const title = [row.label, row.pinned && t('已置顶'), row.path, folder?.scene?.exe, item?.description, revision, item && !child && action]
    .filter(Boolean).join('\n');
  function keydown(event) {
    const node = event.currentTarget;
    if (event.target !== node || event.nativeEvent.isComposing) return;
    if (event.altKey && event.key === 'Enter' && attach) {
      event.preventDefault();
      if (!event.repeat) actions.attach(item.key);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!event.repeat) activate(row, event.key === 'Enter');
      return;
    }
    const tree = node.parentElement;
    let target;
    switch (event.key) {
      case 'ArrowDown': target = node.nextElementSibling ?? tree.parentElement.querySelector('.explorer-more'); break;
      case 'ArrowUp': target = node.previousElementSibling ?? search.current; break;
      case 'Home': target = tree.firstElementChild; break;
      case 'End': target = tree.lastElementChild; break;
      case 'ArrowLeft':
        if (expandable && expanded) toggle(row);
        else if (row.parent) target = [...tree.children].find((node) => node.dataset.row === row.parent.id);
        break;
      case 'ArrowRight':
        if (expandable && !expanded) toggle(row);
        else if (expandable) target = node.nextElementSibling;
        break;
      default: return;
    }
    event.preventDefault();
    target?.focus();
  }
  return <div className={['explorer-row', !item && 'explorer-group', folder?.kind === 'scene' && 'scene-row',
    folder?.kind === 'group' && 'group-row'].filter(Boolean).join(' ')}
    role="treeitem" tabIndex={active ? 0 : -1} title={title} data-key={item?.key} data-row={row.id} data-path={child?.path}
    aria-selected={selected} aria-expanded={expandable ? expanded : undefined} aria-level={row.depth + 1}
    aria-keyshortcuts={attach ? 'Alt+Enter' : undefined} onKeyDown={keydown} onFocus={() => focus(row.id)}
    onContextMenu={menu} aria-haspopup={menu ? 'dialog' : undefined}
    style={{ ...markerStyle(folder?.group), paddingLeft: 4 + Math.min(row.depth, 6) * 13 }}
    draggable={!child && item?.type === 1 && Boolean(actions.canDrag?.())}
    onDragStart={(event) => {
      if (!event.currentTarget.draggable || !actions.drag?.(item?.key)) return event.preventDefault();
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData('text/plain', row.label);
    }}
    onDragEnd={(event) => { if (event.currentTarget.draggable) actions.drag?.(null); }}
    onClick={(event) => {
      if (event.detail > 1) return;
      if (expandable && event.target.closest('.explorer-arrow')) toggle(row);
      else activate(row, false);
    }}
    onDoubleClick={(event) => {
      if (item && !child && !event.target.closest('.explorer-arrow, .explorer-attach, .explorer-menu')) activate(row, true);
    }}>
    <span className="explorer-arrow" title={expandable ? expanded ? t('折叠') : t('展开') : ''}>
      <Icon spec="fa:Solid_ChevronRight" className="ui-icon" />
    </span>
    <Icon spec={row.glyph || fallback} fallback={fallback} />
    <span className="explorer-label">{row.label}</span>
    {row.pinned && <Icon spec="fa:Solid_Thumbtack" className="ui-icon pinned-icon" />}
    <span className="explorer-meta">{row.meta}</span>
    {menu && <button type="button" tabIndex={-1} className="explorer-menu" title={t('面板位置')}
      aria-label={t('管理「{0}」的面板位置', row.label)} onClick={menu}>
      <Icon spec="fa:Solid_EllipsisH" className="ui-icon" />
    </button>}
    {attach && <button type="button" className="explorer-attach" tabIndex={-1} title={t('添加到 Agent 对话') + ' (Alt+Enter)'}
      aria-label={t('将「{0}」添加到对话', row.label)} onClick={(event) => {
        event.stopPropagation();
        if (event.detail <= 1) actions.attach(item.key);
      }}>
      <Icon spec="fa:Regular_CommentDots" className="ui-icon" />
    </button>}
  </div>;
}

function Tree({ rows, selected, commands, type }) {
  const [focused, setFocused] = useState(null);
  const active = focused?.selection === selected?.id && rows.some((row) => row.id === focused?.id)
    ? focused.id : selected?.id ?? rows[0]?.id;
  return <div className="explorer-tree" role="tree" aria-label={kinds[type].name} ref={commands.tree}>
    {rows.map((row) => <Row key={row.id} row={row} selected={row === selected} active={row.id === active}
      {...commands} focus={(id) => setFocused({ id, selection: selected?.id })} />)}
  </div>;
}

function Explorer({ commands, items, type, config, scene, custom, result, epoch }) {
  const { selectType, search, searchInput, searchKeys, toggleAll, actions, list, showMore, resetFilters } = commands;
  const expandLabel = scene?.allClosed ? t('展开全部场景和分组') : t('收起全部场景和分组');
  return <>
    <nav className="explorer-segments" aria-label={t('资源类型')}>
      {explorerTypes.map((id) => <button type="button" key={id} className="explorer-segment" data-kind={id}
        title={kinds[id].name + ' · ' + items.filter((item) => item.type === id).length} aria-pressed={type === id}
        onClick={() => selectType(id)}>{kinds[id].name}</button>)}
    </nav>
    <div className="explorer-filter">
      <label className="explorer-search">
        <Icon spec="fa:Solid_Search" className="ui-icon" />
        <input type="search" autoComplete="off" ref={search} aria-label={t('搜索目录')}
          placeholder={type === 1 ? t('搜索动作、场景或分组') : t('筛选{0}…', kinds[type].name)}
          title={type === 1 ? t('搜索名称、说明、场景、分组、标签或 ID') : t('搜索名称、说明、标签或 ID')}
          onInput={searchInput} onCompositionStart={commands.startComposition} onCompositionEnd={commands.endComposition}
          onKeyDown={searchKeys} onDoubleClick={() => selectType(type)} />
      </label>
      {!!scene?.folders.length && <button type="button" className="scene-expand" title={expandLabel}
        aria-label={expandLabel} onClick={() => toggleAll(scene)}>
        <Icon spec={scene.allClosed ? 'fa:Solid_AngleDoubleDown' : 'fa:Solid_AngleDoubleUp'} className="ui-icon" />
      </button>}
      <Options key={epoch} type={type} config={config} update={commands.update} reset={commands.restore} scene={scene} custom={custom} />
    </div>
    {scene?.message && <div className="explorer-alert"><div className="scene-note">
      <span>{scene.message}</span>
      {!!scene.retry && <button type="button" onClick={actions.retryScenes}>{t('重试')}</button>}
    </div></div>}
    {scene?.filtered && <div className="scene-summary">
      <span role="status">{t('{0} / {1} 个动作', scene.view.unique, scene.view.total)}</span>
      <button type="button" className="scene-clear" onClick={resetFilters}>{t('清除筛选')}</button>
    </div>}
    <div className="explorer-body" ref={list}>
      <Tree commands={commands} type={type} rows={result.rows} selected={result.selected} />
      {!result.rows.length && <p className="explorer-empty" role="status">{result.empty}</p>}
      {result.remaining > 0 && <button type="button" className="explorer-more" onClick={showMore}>
        {t('显示更多（还有 {0} 项）', result.remaining)}
      </button>}
    </div>
  </>;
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
  container.classList.add('resource-explorer');
  const search = createRef(), tree = createRef(), list = createRef();
  const config = { view: preferences(), filters: { ...emptyFilters }, group: 'none', sort: 'updated' };
  const expanded = new Set(), collapsed = new Set(), searchClosed = new Set();
  let sceneClosed = collapsed;
  let type = 1, limit = pageSize, query = '', composing = false, epoch = 0;
  let lastSelection, selectedChild, selectedPlacement, previousFilter, timer, rows = [];
  let index, source;

  function actionRows(items, selectedKey, reveal) {
    const data = actions.scenes();
    if (source !== data || !index) {
      source = data;
      index = sceneIndex(items, data.scenes);
    } else {
      // 只更新本地文档的投影，保留场景索引和筛选状态。
      const current = new Map(items.filter((item) => item.type === 1).map((item) => [item.key, item]));
      for (const row of index.placements) row.item = current.get(row.item.key) ?? row.item;
    }
    const { view: prefs, filters } = config;
    const options = filterOptions(index, data, filters);
    const choice = !!(filters.scene || filters.group || filters.pinned);
    const filtered = choice || !!query || !prefs.includeFree;
    const spec = { ...filters, grouping: options.ready ? prefs.group : 'none', order: prefs.sort, query, includeUnplaced: prefs.includeFree };
    const signature = JSON.stringify(spec);
    if (signature !== previousFilter) searchClosed.clear();
    previousFilter = signature;
    sceneClosed = filtered ? searchClosed : collapsed;
    const view = actionView(index, spec);
    const result = sceneRows(view, {
      closed: sceneClosed, selectedKey, selectedRow: selectedChild?.id ?? selectedPlacement, reveal, limit,
      children(row) {
        const childItems = actions.children(row.item) ?? [];
        row.expandable = childItems.length > 0;
        row.expanded = expanded.has(row.id);
        return row.expandable && row.expanded ? branchRows(childItems, row, sceneClosed) : [];
      },
    });
    const folders = view.sections.flatMap((part) => [part, ...part.children]).filter((part) => part.title).map((part) => part.id);
    const allClosed = folders.every((id) => sceneClosed.has(id));
    result.scene = { ...options, filtered, view, signature, status: data.status, folders, allClosed };
    result.custom = prefs.group !== defaults.group || prefs.sort !== defaults.sort || !prefs.includeFree || choice;
    if (filtered) result.empty = t('没有符合筛选条件的动作');
    return result;
  }

  function otherRows(items, selectedKey, revealKey, changed) {
    const visible = items.filter((item) => item.type === type && (!query ||
      [item.title, item.description, item.id, item.group, displayGroup(item), item.exe,
        type === 11 ? pageTitle(item.title) : '', ...(item.tags ?? [])]
        .some((part) => part?.toLowerCase().includes(query))));
    const grouped = type === 11;
    const collator = new Intl.Collator(locale(), { numeric: true, sensitivity: 'base' });
    const category = (item) => (grouped ? item.group : item.tags?.[0]) || null;
    const categoryLabel = (item) => grouped
      ? displayGroup(item) || t('其他动作页') : category(item) || t('未分类');
    const byName = (a, b) => collator.compare(a.title, b.title);
    const rank = (item) => item.exe === '_global' ? 2 : item.exe === 'common' ? 0 : 1;
    visible.sort((a, b) => (grouped && (rank(a) - rank(b) || collator.compare(categoryLabel(a), categoryLabel(b))))
      || (config.sort === 'name' ? byName(a, b) : type === 11
        ? (a.order ?? 0) - (b.order ?? 0) || byName(a, b) : (Date.parse(b.updated) || 0) - (Date.parse(a.updated) || 0) || byName(a, b)));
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
      if (grouped || config.group === 'tag') {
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
    return { rows, selected, remaining: visible.length - limit, custom: config.group !== 'none' || config.sort !== 'updated' };
  }

  function render(revealKey) {
    const current = actions.selected();
    const selectedKey = current?.key;
    const changed = lastSelection !== selectedKey;
    if (changed) {
      const previous = rows.find((row) => row.id === selectedPlacement);
      if (previous && previous.item?.key !== selectedKey) selectedPlacement = undefined;
      lastSelection = selectedKey;
      if (selectedChild?.owner !== selectedKey) selectedChild = undefined;
      if (current && type !== current.type && explorerTypes.includes(current.type)) {
        type = current.type;
        clearSearch();
      }
    }
    const items = actions.items();
    const result = type === 1 ? actionRows(items, selectedKey, Boolean(revealKey || changed)) : otherRows(items, selectedKey, revealKey, changed);
    result.empty ??= query ? t('没有匹配的{0}', kinds[type].name) : t('暂无{0}', kinds[type].name);
    rows = result.rows;
    const { scene, custom } = result;
    renderInto(container, <Explorer commands={commands} items={items} type={type} result={result}
      config={config} scene={scene} custom={custom} epoch={epoch} />);
    if (scene) actions.showScenes(scene.view, { active: scene.filtered, signature: scene.signature, status: scene.status });
  }

  function toggle(row) {
    const set = row.child || !row.item ? (type === 1 ? sceneClosed : collapsed) : expanded;
    if (set.has(row.id)) set.delete(row.id);
    else set.add(row.id);
    render();
  }

  function activate(row, pin) {
    if (!row.item) return toggle(row);
    selectedPlacement = type === 1 ? row.id : undefined;
    selectedChild = row.child ? { id: row.id, owner: row.item.key } : undefined;
    if (row.child) actions.openChild(row.item.key, row.child.path);
    else if (pin) actions.pin(row.item.key);
    else actions.open(row.item.key);
  }

  function clearSearch() {
    clearTimeout(timer);
    query = '';
    limit = pageSize;
    if (search.current) search.current.value = '';
    if (list.current) list.current.scrollTop = 0;
  }
  function selectType(next) {
    if (!explorerTypes.includes(next)) return;
    type = next;
    clearSearch();
    render();
  }
  function filterList() {
    clearTimeout(timer);
    query = search.current.value.trim().toLowerCase();
    limit = pageSize;
    list.current.scrollTop = 0;
    render();
  }
  function update(target, changes) {
    Object.assign(target, changes);
    if (target === config.view) {
      try { localStorage.setItem(prefs, JSON.stringify(config.view)); } catch { /* 仅当前会话有效 */ }
    }
    filterList();
  }
  function resetFilters() {
    type = 1;
    clearSearch();
    Object.assign(config.filters, emptyFilters);
    update(config.view, { includeFree: true });
  }
  const commands = {
    actions, tree, search, list, toggle, activate, selectType, resetFilters, update,
    toggleAll({ folders, allClosed }) {
      for (const id of folders) {
        if (allClosed) sceneClosed.delete(id);
        else sceneClosed.add(id);
      }
      render();
    },
    restore() {
      config.group = 'none';
      config.sort = 'updated';
      Object.assign(config.filters, emptyFilters);
      update(config.view, defaults);
    },
    showMore() {
      const start = rows.length;
      limit += pageSize;
      render();
      tree.current.children[start]?.focus();
    },
    startComposition() { composing = true; clearTimeout(timer); },
    endComposition() { composing = false; filterList(); },
    searchInput() {
      clearTimeout(timer);
      if (!composing) timer = setTimeout(filterList, 120);
    },
    searchKeys(event) {
      if (composing || event.nativeEvent.isComposing) return;
      if (event.key === 'Escape' && search.current.value) {
        event.preventDefault();
        event.stopPropagation();
        selectType(type);
      } else if (event.key === 'ArrowDown' || event.key === 'Enter') {
        event.preventDefault();
        if (query !== search.current.value.trim().toLowerCase()) filterList();
        const first = rows.find((row) => row.item);
        if (event.key === 'Enter' && first) activate(first, true);
        else tree.current.firstElementChild?.focus();
      }
    },
  };

  return {
    render, selectType, resetFilters,
    reset() {
      epoch++;
      composing = false;
      lastSelection = selectedChild = selectedPlacement = previousFilter = index = source = undefined;
      collapsed.clear();
      expanded.clear();
      config.group = 'none';
      config.sort = 'updated';
      Object.assign(config.filters, emptyFilters);
      selectType(1);
    },
    focusSearch() { search.current.focus(); search.current.select(); },
    reveal(item) {
      if (!explorerTypes.includes(item.type)) return;
      type = item.type;
      clearSearch();
      selectedChild = undefined;
      if (type === 1) {
        selectedPlacement = undefined;
        Object.assign(config.filters, emptyFilters);
        if (!index?.byAction.has(item.key)) config.view.includeFree = true;
      }
      render(item.key);
      tree.current.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
    },
    refreshLanguage() { index = undefined; render(); },
    showActions() { if (type === 1) render(); else selectType(1); },
    choosePlacement(row) { selectedPlacement = row.id; selectedChild = undefined; },
  };
}
