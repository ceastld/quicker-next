import { createRef, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { t, locale } from './i18n.js';
import { Icon, renderInto, unmountFrom } from './ui.js';
import { kinds, pageTitle } from './model.js';
import { sceneTitle, markerStyle } from './scenes.js';
import { previewPanel, panelDelta, panelLocations, panelSections, selectPanelRange, togglePanelSelection } from './panel-model.js';
import { PanelButton, Backup, openPanelDialog } from './PanelDialogs.jsx';

const nameOf = (item) => item?.title?.replaceAll('\\n', ' ') || t('未同步的动作');
const groupName = (group) => group?.name || t('未分组');
const byScene = ['common', '_global', 'desktop', 'taskbar'];
const rank = (scene) => byScene.includes(scene.exe) ? byScene.indexOf(scene.exe) : byScene.length;
const idsOf = (entries) => entries.map((entry) => entry.actionId);
const library = '~all-actions', loose = '~unplaced-actions';
const pathOf = ({ scene, group }) => sceneTitle(scene) + ' / ' + groupName(group);

function Locations({ info }) {
  const { places, item, run, canMove, canAdd, message, retry } = info;
  return <div className="pm-places">
    <div className="pm-place-title">
      <Icon spec="fa:Solid_LocationCrosshairs" className="ui-icon" />
      <strong>{t('面板位置')}</strong>
      {!places.length && !message && <span className="pm-muted">{t('未放入面板')}</span>}
      <span className="pm-spacer" />
      {canAdd && <PanelButton label={t('添加到面板')} glyph="Plus" run={() => run('add')} />}
    </div>
    {message && <div className="pm-place"><span className="pm-muted">{message}</span>
      {retry && <PanelButton label={t('重试')} glyph="SyncAlt" run={retry} />}</div>}
    {places.map((place) => <div className="pm-place" key={place.scene.exe} style={markerStyle(place.group)}>
      <button type="button" className="pm-path" title={place.scene.exe}
        aria-label={t('定位「{0}」到 {1}', nameOf(item), pathOf(place))} onClick={() => run('locate', place.scene.exe)}>
        <span>{sceneTitle(place.scene)}</span><Icon spec="fa:Solid_ChevronRight" className="ui-icon" />
        <strong>{groupName(place.group)}</strong>
        {place.entry.isPinned && <Icon spec="fa:Solid_Thumbtack" className="ui-icon" />}
      </button>
      <PanelButton label={t('在面板中定位')} glyph="LocationCrosshairs" run={() => run('locate', place.scene.exe)} />
      {canMove(place) ? <PanelButton label={t('移动到…')} style="pm-accent" glyph="FolderOpen" run={() => run('move', place.scene.exe)} />
        : <span className="pm-muted">{t('只读')}</span>}
    </div>)}
  </div>;
}

function ActionMenu({ info, place }) {
  const { places, run, canMove, canAdd, message, retry } = info;
  return <>
    {place && <div className="pm-muted pm-current" title={place.scene.exe}>{pathOf(place)}</div>}
    {!places.length && !message && <div className="pm-muted pm-current">{t('未放入面板')}</div>}
    {!!places.length && <PanelButton label={t('在面板中定位')} glyph="LocationCrosshairs"
      run={() => run('locate', place?.scene.exe)} />}
    {(place ? canMove(place) : places.some(canMove)) && <PanelButton label={t('移动到…')} glyph="FolderOpen"
      run={() => run('move', place?.scene.exe)} />}
    {message && <span className="pm-muted pm-current">{message}</span>}
    {retry && <PanelButton label={t('重试')} glyph="SyncAlt" run={retry} />}
    {canAdd && <PanelButton label={t('添加到面板')} glyph="Plus" run={() => run('add')} />}
    {places.length > 1 && place && <PanelButton label={t('查看全部位置（{0}）', places.length)} glyph="LayerGroup" run={() => run('locations')} />}
    <PanelButton label={t('打开动作设计器')} glyph="ExternalLinkAlt" run={() => run('open')} />
  </>;
}

function CheckAll({ ids, selected, toggle, label }) {
  const ref = useRef(null);
  const count = ids.reduce((n, id) => n + Number(selected.has(id)), 0);
  useLayoutEffect(() => {
    ref.current.indeterminate = count > 0 && count !== ids.length;
  }, [count, ids.length]);
  return <input type="checkbox" aria-label={label} ref={ref} checked={!!count && count === ids.length}
    disabled={!ids.length} onChange={() => toggle(ids)} />;
}

function Tile({ entry, item, canEdit, library, selected, commands, places, located, insertion, list, incomplete }) {
  const id = entry.actionId;
  const title = nameOf(item);
  const open = () => { if (item) commands.open(item.key); };
  const path = library && places?.map(pathOf).join(' · ');
  return <button type="button" className={'pm-tile' + (located ? ' pm-located' : '')} data-action={id} aria-label={title}
    data-insert={insertion}
    title={[title, item?.description || (!item && id), item && canEdit && t('双击打开动作')].filter(Boolean).join('\n')}
    aria-pressed={canEdit ? selected : undefined} draggable={canEdit && !library}
    onClick={canEdit ? (event) => { if (event.detail <= 1) commands.pick(id, event.shiftKey); } : open}
    onDoubleClick={canEdit ? open : undefined}
    onContextMenu={canEdit ? (event) => commands.menu(event, id) : undefined}
    onDragStart={(event) => {
      if (!canEdit || library) return event.preventDefault();
      commands.startDrag(id);
      event.dataTransfer.setData('text/plain', title);
      event.dataTransfer.effectAllowed = 'move';
    }} onDragEnd={commands.endDrag}>
    <Icon spec={item?.icon} fallback={item ? kinds[1].icon : 'fa:Solid_QuestionCircle'} />
    <span className="pm-title">{title}</span>
    {library && !list && <span className="pm-tile-path" title={path}>{path || (!incomplete && t('未放入面板'))}</span>}
    {!item && <small className="pm-id">{id.slice(0, 8)}</small>}
    {entry.isPinned && <Icon spec="fa:Solid_Thumbtack" className="ui-icon pm-pin" />}
    {canEdit && <Icon spec="fa:Solid_Check" className="ui-icon pm-check" />}
  </button>;
}

function PanelGroup({ group, selected, commands, data, dragging, located, insertion }) {
  const { items, source, canEdit, locations, listMode, action, writable, incomplete } = data;
  const ids = idsOf(group.entries);
  const name = source.library ? source.name : groupName(group);
  if (!ids.length && !canEdit) return null;
  return <section className={'pm-section' + (dragging ? ' pm-drop' : '')} data-group={group.id ?? ''}
    onDragOver={(event) => commands.over(event, group.id)}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) commands.leave(); }}
    onDrop={(event) => commands.drop(event, group.id)}>
    <div className="pm-heading" style={markerStyle(group)}>
      {canEdit && !!ids.length && <CheckAll ids={ids} selected={selected} toggle={commands.toggle} label={t('选择分组 · {0}', name)} />}
      <h3>{name}</h3><small>{ids.length}</small><span className="pm-spacer" />
      {canEdit && !source.library && <>
        {group.id && <>
          <PanelButton label={t('重命名分组')} glyph="Pen" compact run={() => commands.dialog('name', { group })} />
          <PanelButton label={t('删除分组')} glyph="TrashAlt" compact style="pm-danger" run={() => commands.dialog('deleteGroup', { group })} />
        </>}
        <PanelButton label={t('添加动作')} glyph="Plus" compact run={() => commands.dialog('add', { group })} />
      </>}
    </div>
    <div className="pm-grid">
      {group.entries.map((entry) => {
        const id = entry.actionId, places = locations.get(id);
        const tile = <Tile key={id} entry={entry} item={items.get(id)} list={listMode} incomplete={incomplete}
          canEdit={canEdit} library={source.library} selected={selected.has(id)} commands={commands}
          insertion={insertion?.targetId === id ? insertion.after ? 'after' : 'before' : undefined}
          located={located === id} places={places} />;
        if (!source.library || !listMode) return tile;
        return <div className="pm-library-row" key={id} onContextMenu={(event) => {
          if (!event.defaultPrevented) commands.menu(event, id);
        }}>
          {tile}
          <div className="pm-paths">
            {places?.slice(0, 2).map((place) => <button key={place.scene.exe} style={markerStyle(place.group)}
              type="button" title={t('定位「{0}」到 {1}', nameOf(items.get(id)), pathOf(place))}
              onClick={() => action(id, 'locate', place.scene.exe)}><span>{pathOf(place)}</span></button>)}
            {places?.length > 2 && <button type="button" title={t('查看全部位置（{0}）', places.length)}
              onClick={() => action(id, 'locations')}>+{places.length - 2}</button>}
            {!places && !incomplete && <span className="pm-muted">{t('未放入面板')}</span>}
          </div>
          {places?.some(({ scene }) => writable(scene))
            ? <PanelButton label={t('移动到…')} glyph="FolderOpen" compact run={() => action(id, 'move')} />
            : !places && data.scenes.some(writable) && <PanelButton label={t('添加到面板')} glyph="Plus" compact run={() => action(id, 'add')} />}
        </div>;
      })}
      {!ids.length && (source.library ? <p className="pm-muted">{t('没有匹配的动作。')}</p>
        : <PanelButton label={t('添加动作')} glyph="Plus" style="pm-empty" run={() => commands.dialog('add', { group })} />)}
    </div>
  </section>;
}

function Selection({ data, ids, commands, context = false }) {
  const { items, source, shown, scenes, writable, options, edit, locations, action } = data;
  const entries = new Map(shown.entries.map((entry) => [entry.actionId, entry]));
  const pinned = !ids.every((id) => entries.get(id)?.isPinned);
  const chosen = ids.map((id) => items.get(id));
  const places = ids.length === 1 ? locations.get(ids[0]) : null;
  const allPlaces = !source.library && !context && places?.length > 1;
  const first = entries.get(ids[0]);
  const peers = ids.length === 1 && !source.library ? shown.entries.filter((e) =>
    (e.groupId ?? null) === (first.groupId ?? null) && !!e.isPinned === !!first.isPinned) : [];
  const position = peers.indexOf(first);
  return <>
    {places?.length > 0 && (source.library || context || places.length > 1) &&
      <PanelButton label={t(allPlaces ? '面板位置' : '在面板中定位')} glyph="LocationCrosshairs"
        run={() => action(ids[0], allPlaces ? 'locations' : 'locate', source.library ? null : source.exe)} />}
    {(!source.library || places?.some(({ scene }) => writable(scene))) &&
      <PanelButton label={t('移动到…')} glyph="FolderOpen" style={context ? '' : 'pm-accent'}
        run={() => source.library ? action(ids[0], 'move') : data.move(shown, ids)} />}
    {peers.length > 1 && [-1, 1].map((step) => <PanelButton key={step} label={t(step < 0 ? '上移' : '下移')}
      compact={!context} disabled={!peers[position + step]} glyph={step < 0 ? 'ArrowUp' : 'ArrowDown'}
      run={() => edit({ type: 'reorder', ids, targetId: peers[position + step].actionId, after: step > 0 })} />)}
    {chosen.length === 1 && chosen[0] && <PanelButton label={t(context ? '打开动作设计器' : '打开')}
      glyph="ExternalLinkAlt" run={() => options.open(chosen[0].key)} />}
    {!source.library && <>
      <PanelButton label={t(pinned ? '置顶' : '取消置顶')} glyph="Thumbtack" run={() => edit({ type: 'pin', ids, pinned })} />
      <PanelButton label={t('移出面板')} glyph="MinusCircle" style="pm-remove" run={() => edit({ type: 'remove', ids })} />
    </>}
    {chosen.every(Boolean) && <>
      {(source.library || context) && scenes.some((s) => writable(s) && !places?.some((p) => p.scene.exe === s.exe)) &&
        <PanelButton label={t('添加到面板')} glyph="Plus" run={() => data.addToPanel(ids)} />}
      {!context && <Backup key={JSON.stringify(ids)} entries={chosen} options={options} />}
      {!options.sample() && <PanelButton label={t('删除云端动作')} glyph="TrashAlt" style="pm-danger"
        run={() => commands.removeActions(chosen)} />}
    </>}
  </>;
}

function ContextMenu({ close, at, children }) {
  const menu = useRef(null);
  useLayoutEffect(() => {
    const node = menu.current;
    node.showModal();
    if (!at) return () => node.close();
    node.style.left = Math.max(8, Math.min(at.x, innerWidth - node.offsetWidth - 8)) + 'px';
    node.style.top = Math.max(8, Math.min(at.y, innerHeight - node.offsetHeight - 8)) + 'px';
    return () => node.close();
  }, [at]);
  return <dialog ref={menu} className={at ? 'pm-context' : 'pm-locations-dialog'} aria-label={t('管理所选动作')} onClose={close}
    onKeyDown={(event) => {
      if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const buttons = [...menu.current.querySelectorAll('button:enabled')];
      buttons[(buttons.indexOf(document.activeElement) + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length]?.focus();
    }}
    onClickCapture={(event) => {
      if (event.target === menu.current || event.target.closest('button')) menu.current.close();
    }}>{children}</dialog>;
}

function Actions({ data, commands, selected, selection, ids }) {
  const { source, canEdit, conflict, revert, options } = data;
  if (!canEdit) return <>
    <span className="pm-muted">{conflict ? t('云端面板已更新，请放弃旧预览后重新编辑。')
      : source.managed ? t('此面板格式仅支持查看。') : t('此场景来自动作页，请在对应动作页中编辑。')}</span>
    {conflict && <PanelButton label={t('放弃修改')} glyph="Undo" run={revert} />}
    {!source.managed && options.items().filter((item) => item.type === 11 && item.exe === source.exe).map((item) =>
      <PanelButton key={item.key} label={pageTitle(item.title)} glyph="ExternalLinkAlt" run={() => options.open(item.key)} />)}
  </>;
  return <>
    <label className="pm-all"><CheckAll ids={selection} selected={selected} toggle={commands.toggle} />{t('全选')}</label>
    {ids.length ? <>
      <strong className="pm-picked" title={ids.length === 1 ? nameOf(data.items.get(ids[0])) : undefined}>
        {ids.length === 1 ? nameOf(data.items.get(ids[0])) : t('已选 {0} 项', ids.length)}</strong>
      <PanelButton label={t('取消选择')} compact glyph="Times" run={() => commands.toggle(ids)} />
      <span className="pm-spacer" />
      <Selection data={data} ids={ids} commands={commands} />
    </> : source.library ? <span className="pm-muted">{t('选择动作可查看位置、移动或添加到面板。')}</span> : <>
      <span className="pm-muted">{t('单击多选，双击打开，拖动可排序或跨组移动。')}</span><span className="pm-spacer" />
      <PanelButton label={t('新建分组')} glyph="FolderPlus" run={() => commands.dialog('name')} />
      <PanelButton label={t('添加动作')} glyph="Plus" style="pm-accent" run={() => commands.dialog('add')} />
    </>}
  </>;
}

function PanelBar({ data, commands, listMode, setListMode, query, filter }) {
  const { source, scenes, drafts, chooseScene, options, canWrite, record, history, conflict, count } = data;
  const placeholder = source.library ? t('搜索名称、场景、分组或标签') : t('搜索面板中的动作');
  return <header className="pm-bar">
    <h2>{t('面板管理')}</h2>
    <select aria-label={t('切换场景面板')} value={source.exe} title={source.library ? source.name : source.exe}
      onChange={(event) => chooseScene(event.target.value)}>
      {scenes.map((scene) => {
        const record = drafts.get(scene.exe);
        const count = record ? previewPanel(record.base, record.changes).entries.length : scene.entries.length;
        return <option key={scene.exe} value={scene.exe}>{(record?.count ? '● ' : '') + sceneTitle(scene) + '  (' + count + ')'}</option>;
      })}
    </select>
    <div className="pm-search">
      <Icon spec="fa:Solid_Search" className="ui-icon" />
      <input type="search" placeholder={placeholder} aria-label={placeholder} value={query}
        onChange={(event) => filter(event.target.value)} />
      {source.exe !== library && scenes.some((s) => s.exe === library) &&
        <button type="button" className="pm-search-all" onClick={() => chooseScene(library, query)}>{t('全部动作')}</button>}
    </div>
    <span className="pm-spacer" />
    <PanelButton label={t(listMode ? '网格视图' : '列表视图')} glyph={listMode ? 'Th' : 'List'} compact
      run={() => setListMode(!listMode)} />
    {(canWrite(source) || record) && <>
      <PanelButton label={t('撤销')} glyph="Undo" compact disabled={!record?.changes.length} run={() => history(false)} />
      <PanelButton label={t('重做')} glyph="Redo" compact disabled={!record?.future.length} run={() => history(true)} />
      <PanelButton label={t(options.sample() ? '应用到示例' : '保存面板')} glyph="Save" style="pm-save"
        disabled={!record?.changes.length || conflict || !count} run={() => commands.dialog('save')} />
    </>}
  </header>;
}

function Panel({ data, ref }) {
  const { source, shown, options, items, canEdit, edit, count, record, revert, drafts } = data;
  const [query, setQuery] = useState(data.initialQuery);
  const [selected, select] = useState(new Set());
  const [reveal, setReveal] = useState(null);
  const [menu, setMenu] = useState(null);
  const [over, setOver] = useState();
  const [insertion, setInsertion] = useState(null);
  const drag = useRef(null), anchor = useRef(null), body = useRef(null);
  const groups = useMemo(() => panelSections(shown, items, query, data.locations), [shown, items, query, data.locations]);
  const selection = useMemo(() => groups.flatMap((g) => idsOf(g.entries)), [groups]);
  const ids = selection.filter((id) => selected.has(id));

  function filter(text) {
    setReveal(null);
    setQuery(text);
    select(new Set());
    anchor.current = null;
    body.current.scrollTop = 0;
  }
  useImperativeHandle(ref, () => ({
    clearSelection() { select(new Set()); setReveal(null); anchor.current = null; setMenu(null); },
    reveal(ids) {
      setQuery('');
      setMenu(null);
      anchor.current = ids[0];
      select(new Set(canEdit ? ids : []));
      setReveal({ id: ids[0] });
    },
  }), [canEdit]);
  useLayoutEffect(() => {
    if (!reveal) return;
    const frame = requestAnimationFrame(() => {
      const tile = body.current?.querySelector('[data-action="' + CSS.escape(reveal.id) + '"]');
      body.current?.parentElement.querySelector('.pm-jump [aria-current=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      tile?.scrollIntoView({ block: 'center', inline: 'nearest' });
      tile?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [reveal]);
  useLayoutEffect(() => {
    const available = new Set(selection);
    if ([...selected].some((id) => !available.has(id))) select(new Set(ids));
  }, [data, selection]);

  function removeActions(entries) {
    if (options.sample() || !entries.every(Boolean)) return;
    if (entries.length > 50) return options.notify(t('每次最多选择 50 个动作。'), true);
    const ids = new Set(entries.map((item) => item.id.toLowerCase()));
    const affected = (record) => record.count && (record.base.entries.some((e) => ids.has(e.actionId))
      || record.changes.some((change) => change.ids?.some((id) => ids.has(id))));
    if ([...drafts.values()].some(affected)) {
      return options.notify(t('所选动作涉及未保存的面板修改，请先保存或放弃对应面板的修改。'), true);
    }
    commands.dialog('delete', { entries });
  }
  function toggle(next) { setReveal(null); select(togglePanelSelection(selected, next)); }
  function leave() { setOver(undefined); setInsertion(null); }
  function endDrag() { drag.current = null; leave(); }
  function insertAt(event) {
    if (drag.current.length !== 1) return;
    const tile = event.target.closest('.pm-tile');
    const targetId = tile?.dataset.action;
    if (!targetId || drag.current[0] === targetId) return;
    const from = shown.entries.find((e) => e.actionId === drag.current[0]);
    const to = shown.entries.find((e) => e.actionId === targetId);
    if (!from || !to || (from.groupId ?? null) !== (to.groupId ?? null) || !!from.isPinned !== !!to.isPinned) return;
    const rect = tile.getBoundingClientRect();
    const ratio = data.listMode ? (event.clientY - rect.top) / rect.height : (event.clientX - rect.left) / rect.width;
    const after = Math.abs(ratio - .5) < .12 ? shown.entries.indexOf(from) < shown.entries.indexOf(to) : ratio > .5;
    return { type: 'reorder', targetId, after, ids: drag.current };
  }
  const commands = {
    toggle, removeActions, open: options.open, endDrag, leave,
    dialog: (type, params) => openPanelDialog(type, { ...data, ...params, clearFilter: () => filter('') }),
    pick(id, range) {
      setReveal(null);
      if (range && anchor.current) select(selectPanelRange(selected, selection, anchor.current, id));
      else { anchor.current = id; toggle([id]); }
    },
    menu(event, id) {
      event.preventDefault();
      if (!selected.has(id)) {
        setReveal(null);
        select(new Set([id]));
        anchor.current = id;
      }
      const bounds = event.currentTarget.getBoundingClientRect();
      setMenu({ x: event.clientX || bounds.left, y: event.clientY || bounds.bottom });
    },
    startDrag(id) { drag.current = selected.has(id) ? ids : [id]; },
    over(event, groupId) {
      if (!drag.current) return;
      event.preventDefault();
      const next = insertAt(event);
      setOver(next ? undefined : groupId);
      if (next?.targetId !== insertion?.targetId || next?.after !== insertion?.after) setInsertion(next);
    },
    drop(event, groupId) {
      if (!drag.current) return;
      event.preventDefault();
      const ids = drag.current;
      const change = insertAt(event);
      endDrag();
      edit(change ?? { type: 'move', groupId, ids });
    },
  };
  function keydown(event) {
    if (event.nativeEvent.isComposing || event.target.closest('input,textarea,select,dialog') || !canEdit) return;
    const key = event.key.toLowerCase();
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && key === 'a') {
      event.preventDefault();
      setReveal(null);
      select(new Set(selection));
    } else if (ctrl && (key === 'z' || key === 'y')) {
      event.preventDefault();
      data.history(key === 'y' || event.shiftKey);
    } else if (key === 'escape' && ids.length) {
      event.preventDefault();
      setReveal(null);
      select(new Set());
    } else if (key === 'delete' && !event.repeat && ids.length) {
      event.preventDefault();
      if (source.library) removeActions(ids.map((id) => items.get(id)));
      else edit({ type: 'remove', ids });
    }
  }
  return <section className="pm-root" tabIndex={-1} onKeyDown={keydown}>
    <PanelBar data={data} commands={commands} listMode={data.listMode} setListMode={data.setListMode}
      query={query} filter={filter} />
    <div className="pm-tools"><Actions data={data} commands={commands} selection={selection} selected={selected} ids={ids} /></div>
    {!source.library && groups.length > 1 && <nav className="pm-jump" aria-label={t('快速定位分组')}>
      {groups.map((group) => <button key={group.id ?? '~free'} type="button" style={markerStyle(group)}
        className={over === group.id ? 'pm-drop' : undefined}
        onDragOver={(event) => commands.over(event, group.id)} onDragLeave={commands.leave}
        onDrop={(event) => commands.drop(event, group.id)}
        aria-current={group.entries.some((e) => selected.has(e.actionId) || reveal?.id === e.actionId) || undefined}
        onClick={() => {
          const section = body.current.querySelector('[data-group="' + CSS.escape(group.id ?? '') + '"]');
          section?.scrollIntoView({ block: 'start' });
          section?.querySelector('.pm-tile, .pm-empty')?.focus({ preventScroll: true });
        }}><span>{groupName(group)}</span><small>{group.entries.length}</small></button>)}
    </nav>}
    <div className={'pm-body' + (data.listMode ? ' pm-list' : '')} ref={body}>
      {!groups.length && <div className="pm-no-results"><p>{t('没有匹配的动作。')}</p>
        {source.exe !== library && data.scenes.some((s) => s.exe === library) &&
          <PanelButton label={t('在全部动作中搜索')} glyph="Search" style="pm-accent" run={() => data.chooseScene(library, query)} />}
        <PanelButton label={t('清除筛选')} run={() => filter('')} />
      </div>}
      {groups.map((group) => <PanelGroup key={group.id ?? '~free'} group={group} data={data} selected={selected}
        commands={commands} dragging={over === group.id} located={reveal?.id} insertion={insertion} />)}
    </div>
    <div className="pm-status" role="status">
      {(canEdit || record) && <>
        <span>{count ? t('{0} 处改动待保存', count) : query ? t('{0} / {1} 个动作', selection.length, shown.entries.length) : t('共 {0} 个动作', shown.entries.length)}</span>
        {!!record?.count && <PanelButton label={t('放弃修改')} glyph="Undo" run={revert} />}
        <span className="pm-spacer" />
        <span>{options.sample() ? t('示例面板，刷新后还原')
          : source.library ? t('按当前云端目录显示。') : t('移出面板会保留动作本体。保存前可撤销。')}</span>
      </>}
    </div>
    {menu && ids.length > 0 && <ContextMenu at={menu} close={() => setMenu(null)}>
      <Selection data={data} ids={ids} commands={commands} context />
    </ContextMenu>}
  </section>;
}

// 按场景暂存的修改日志不随页签卸载。选择、搜索、右键菜单只属于当前面板。
export function createPanelManager(host, options) {
  let current, source, shown, cached, items, scenes;
  const panel = createRef();
  let listMode = false, libraryList = true, enabled = false;
  let previous, projected, locations, popup;
  const drafts = new Map();
  const dirty = () => [...drafts.values()].some((draft) => draft.count);
  const active = () => enabled;
  const canWrite = (scene) => scene && (scene.panelTag || options.sample() && scene.managed);
  const draft = () => drafts.get(current);
  const conflict = () => draft() && draft().base.panelTag !== source?.panelTag;
  const chooseScene = (exe, query = '') => {
    current = exe;
    render(query);
  };

  function projection() {
    const data = options.data();
    if (previous === data && projected) return projected;
    previous = data;
    const plans = (data.scenes ?? []).map((scene) => {
      const record = drafts.get(scene.exe);
      if (!record?.count || record.base.panelTag !== scene.panelTag) return scene;
      return previewPanel(record.base, record.changes);
    });
    locations = panelLocations(plans);
    projected = dirty() && data.scenes ? { ...data, scenes: plans } : data;
    return projected;
  }
  const writable = (scene) => canWrite(scene) && (!drafts.get(scene.exe)?.count || drafts.get(scene.exe).base.panelTag === scene.panelTag);

  function infoFor(item) {
    const data = projection();
    const places = locations.get(item.id.toLowerCase()) ?? [];
    const message = data.status === 'error' ? t('场景加载失败，已显示全部动作')
      : !data.scenes ? t('正在读取场景和分组…') : data.skipped ? t('{0} 项场景数据未能读取', data.skipped) : '';
    const used = new Set(places.map((p) => p.scene.exe));
    return { item, places, message, canAdd: data.scenes?.some((s) => writable(s) && !used.has(s.exe)),
      canMove: ({ scene }) => writable(scene), retry: (data.status === 'error' || data.skipped) ? options.refresh : null,
      run: (mode, exe) => action(item.id, mode, exe) };
  }
  function detail(item) {
    renderInto(options.detail, item?.type === 1 ? <Locations info={infoFor(item)} /> : null);
  }
  function action(id, mode, exe, at) {
    id = id?.toLowerCase();
    const item = options.items().find((item) => item.type === 1 && item.id.toLowerCase() === id);
    if (!item) return options.notify(t('内容已变化，请重新预览。'), true);
    if (mode === 'open') return options.open(item.key);
    const info = infoFor(item);
    const place = exe ? info.places.find((p) => p.scene.exe === exe) : info.places.length === 1 ? info.places[0] : null;
    if (mode === 'locate' && place) return options.reveal(place.scene.exe, [id]);
    if (mode === 'move' && place && info.canMove(place)) return move(place.scene, [id]);
    if (mode === 'add' && info.canAdd) return addToPanel([id]);
    const mount = document.createElement('div');
    document.body.append(mount);
    popup = mount;
    function close() {
      unmountFrom(mount);
      mount.remove();
      if (popup === mount) popup = null;
    }
    renderInto(mount, <ContextMenu at={at} close={close}>
      <div className="pm-caption"><Icon spec={item.icon} fallback={kinds[1].icon} /><strong>{nameOf(item)}</strong>
        {!at && <PanelButton label={t('关闭')} glyph="Times" compact />}</div>
      {at ? <ActionMenu info={info} place={place} /> : <Locations info={info} />}
    </ContextMenu>);
  }

  function placeEdit(scene, change) {
    const latest = projection().scenes?.find((s) => s.exe === scene.exe);
    if (!writable(latest) || scene.panelTag !== latest.panelTag || panelDelta(scene, latest).length) {
      throw new Error(t('面板分组或动作已变化，请刷新后重试。'));
    }
    options.reveal(scene.exe);
    edit(change);
  }
  function destinations() {
    const collator = new Intl.Collator(locale(), { numeric: true });
    return projection().scenes.filter(writable).sort((a, b) => rank(a) - rank(b) || collator.compare(sceneTitle(a), sceneTitle(b)));
  }
  function addToPanel(ids) {
    openPanelDialog('panel', { ids, scenes: destinations(), placeEdit });
  }
  function move(scene, ids) {
    openPanelDialog('move', { ids, scene, scenes: destinations(), placeEdit, options, drafts,
      transferred(target) {
        drafts.delete(scene.exe);
        drafts.delete(target.exe);
        projected = null;
        options.reveal(target.exe, ids);
        options.changed();
      } });
  }

  function discard() {
    return !dirty() || window.confirm(t('放弃所有面板尚未保存的修改？'));
  }
  function clear() {
    if (enabled) renderInto(host, null);
    popup?.querySelector('dialog')?.close();
    detail(null);
    previous = projected = locations = null;
    source = shown = cached = current = items = scenes = null;
    drafts.clear();
    enabled = false;
    host.classList.remove('managing-panels');
  }
  function activate(manage, exe, ids) {
    enabled = manage;
    host.classList.toggle('managing-panels', enabled);
    if (!enabled) return;
    if (exe && exe !== current) chooseScene(exe);
    else render();
    if (ids) panel.current?.reveal(ids);
  }
  function update(force = false) {
    if (!active() || host.hidden || !force && cached === options.data()) return;
    render();
  }

  function edit(change) {
    if (!canWrite(source) || conflict()) return;
    const record = draft() ?? { base: source, changes: [], future: [] };
    if (record.changes.length >= 100 || record.changes.reduce((n, c) => n + (c.ids?.length ?? 0), 0)
        + (change.ids?.length ?? 0) > 3000) {
      return options.notify(t('待保存的操作过多，请先保存当前面板。'), true);
    }
    const next = previewPanel(shown, [change]);
    if (!panelDelta(shown, next).length) return;
    record.changes.push(change);
    record.future.length = 0;
    record.count = panelDelta(record.base, next).length;
    drafts.set(current, record);
    changed(['move', 'add', 'reorder'].includes(change.type) ? change.ids : null);
  }
  function changed(ids) {
    projected = null;
    panel.current?.clearSelection();
    render();
    options.changed();
    if (ids) panel.current?.reveal(ids);
    else host.querySelector('.pm-root')?.focus({ preventScroll: true });
  }
  function history(redo) {
    const record = draft();
    if (!record) return;
    const { changes, future } = record;
    const [from, to] = redo ? [future, changes] : [changes, future];
    if (!from.length) return;
    to.push(from.pop());
    record.count = panelDelta(record.base, previewPanel(record.base, changes)).length;
    if (!record.count && conflict()) drafts.delete(current);
    changed();
  }
  function revert() {
    if (draft()?.count && !window.confirm(t('放弃「{0}」尚未保存的修改？', sceneTitle(source)))) return;
    drafts.delete(current);
    changed();
  }

  function render(initialQuery = '') {
    if (!active()) return;
    const data = cached = options.data();
    const collator = new Intl.Collator(locale(), { numeric: true });
    scenes = [...(data.scenes || [])].sort((a, b) => rank(a) - rank(b) || collator.compare(sceneTitle(a), sceneTitle(b)));
    for (const [exe, record] of drafts) {
      if (record.count && !scenes.some((s) => s.exe === exe)) scenes.push({ ...record.base, panelTag: null });
    }
    items = new Map(options.items().filter((item) => item.type === 1).map((item) => [item.id.toLowerCase(), item]));
    projection();
    const all = [...items.keys()].map((actionId) => ({ actionId, groupId: null, isPinned: false }));
    const collections = [
      { name: t('全部动作'), exe: library, library: true, groups: [], entries: all },
      { name: t('未放入面板'), exe: loose, library: true, groups: [], entries: all.filter((e) => !locations.has(e.actionId)) },
    ];
    const preferred = scenes.find((scene) => canWrite(scene) && scene.entries.length);
    if (!current && preferred) current = preferred.exe;
    // 首次同步时目录早于场景返回。先等面板就绪，避免停在“全部动作”或提前误报未放置。
    if (all.length && (data.scenes || data.status === 'error')) {
      scenes.push(collections[0]);
      if (!data.status && !data.skipped) scenes.push(collections[1]);
    }
    source = scenes.find((scene) => scene.exe === current) ?? scenes.find((s) => s.panelTag && s.entries.length)
      ?? scenes.find((s) => s.managed && s.entries.length) ?? scenes[0];
    if (!source) {
      renderInto(host, <section className="pm-root">
        <header className="pm-bar">
          <h2>{t('面板管理')}</h2>
          {!options.sample() && <PanelButton label={t('刷新')} glyph="SyncAlt" run={options.refresh} />}
        </header>
        <p className="scene-empty">{data.status === 'loading' || !data.scenes && !data.status
          ? t('正在读取场景和分组…') : t('没有可用的面板。')}</p>
      </section>);
      return;
    }
    current = source.exe;
    if (conflict() && !draft().count) drafts.delete(current);
    const record = draft();
    shown = record ? previewPanel(record.base, record.changes) : source;
    const view = {
      options, items, scenes, source, shown, record, drafts, canWrite, edit, history, revert, chooseScene, changed,
      locations, action, addToPanel, move, initialQuery, writable,
      incomplete: !!(data.status || data.skipped), listMode: source.library ? libraryList : listMode, count: record?.count ?? 0,
      conflict: !!conflict(), canEdit: Boolean(source.library || canWrite(source)) && !conflict(),
      setListMode(next) {
        if (source.library) libraryList = next;
        else listMode = next;
        render();
      },
    };
    renderInto(host, <Panel ref={panel} key={current} data={view} />);
  }

  return { activate, active, clear, discard, dirty, update, projection, detail, action };
}
