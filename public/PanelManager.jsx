import { createRef, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { t, locale } from './i18n.js';
import { Icon, renderInto } from './ui.js';
import { kinds, pageTitle } from './model.js';
import { sceneTitle, markerStyle } from './scenes.js';
import { previewPanel, panelDelta, panelSections, selectPanelRange, togglePanelSelection } from './panel-model.js';
import { PanelButton, Backup, openPanelDialog } from './PanelDialogs.jsx';

const nameOf = (item) => item?.title?.replaceAll('\\n', ' ') || t('未同步的动作');
const groupName = (group) => group?.name || t('未分组');
const byScene = ['common', '_global', 'desktop', 'taskbar'];
const rank = (scene) => byScene.includes(scene.exe) ? byScene.indexOf(scene.exe) : byScene.length;
const idsOf = (entries) => entries.map((entry) => entry.actionId);
const library = '~all-actions', loose = '~unplaced-actions';

function CheckAll({ ids, selected, toggle, label }) {
  const ref = useRef(null);
  const count = ids.reduce((n, id) => n + Number(selected.has(id)), 0);
  useLayoutEffect(() => {
    ref.current.indeterminate = count > 0 && count !== ids.length;
  }, [count, ids.length]);
  return <input type="checkbox" aria-label={label} ref={ref} checked={!!count && count === ids.length}
    disabled={!ids.length} onChange={() => toggle(ids)} />;
}

function Tile({ entry, item, canEdit, library, selected, commands }) {
  const id = entry.actionId;
  const title = nameOf(item);
  const open = () => { if (item) commands.open(item.key); };
  return <button type="button" className="pm-tile" data-action={id} aria-label={title}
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
    {!item && <small className="pm-id">{id.slice(0, 8)}</small>}
    {entry.isPinned && <Icon spec="fa:Solid_Thumbtack" className="ui-icon pm-pin" />}
    {canEdit && <Icon spec="fa:Solid_Check" className="ui-icon pm-check" />}
  </button>;
}

function PanelGroup({ group, selected, commands, data: { items, source, canEdit }, dragging }) {
  const ids = idsOf(group.entries);
  const name = source.library ? source.name : groupName(group);
  if (!ids.length && !canEdit) return null;
  return <section className={'pm-section' + (dragging ? ' pm-drop' : '')}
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
      {group.entries.map((entry) => <Tile key={entry.actionId} entry={entry} item={items.get(entry.actionId)}
        canEdit={canEdit} library={source.library} selected={selected.has(entry.actionId)} commands={commands} />)}
      {!ids.length && (source.library ? <p className="pm-muted">{t('没有匹配的动作。')}</p>
        : <PanelButton label={t('添加动作')} glyph="Plus" style="pm-empty" run={() => commands.dialog('add', { group })} />)}
    </div>
  </section>;
}

function Selection({ data, ids, commands, context = false }) {
  const { items, source, shown, scenes, canWrite, options, edit } = data;
  const entries = new Map(shown.entries.map((entry) => [entry.actionId, entry]));
  const pinned = !ids.every((id) => entries.get(id)?.isPinned);
  const chosen = ids.map((id) => items.get(id));
  return <>
    {chosen.length === 1 && chosen[0] && <PanelButton label={t(context ? '打开动作设计器' : '打开')}
      glyph="ExternalLinkAlt" run={() => options.open(chosen[0].key)} />}
    {!source.library && <>
      <PanelButton label={t(pinned ? '置顶' : '取消置顶')} glyph="Thumbtack" run={() => edit({ type: 'pin', ids, pinned })} />
      {!!shown.groups.length && <PanelButton label={t('移动到分组')} glyph="FolderOpen" run={() => commands.dialog('move', { ids })} />}
      <PanelButton label={t('移出面板')} glyph="MinusCircle" style="pm-remove" run={() => edit({ type: 'remove', ids })} />
    </>}
    {chosen.every(Boolean) && <>
      {source.library && scenes.some(canWrite) &&
        <PanelButton label={t('添加到面板')} glyph="Plus" run={() => commands.dialog('panel', { ids })} />}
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
    node.style.left = Math.max(8, Math.min(at.x, innerWidth - node.offsetWidth - 8)) + 'px';
    node.style.top = Math.max(8, Math.min(at.y, innerHeight - node.offsetHeight - 8)) + 'px';
    return () => node.close();
  }, [at]);
  return <dialog ref={menu} className="pm-context" aria-label={t('管理所选动作')} onClose={close}
    onClickCapture={() => { menu.current.close(); close(); }}>{children}</dialog>;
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
      <strong>{t('已选 {0} 项', ids.length)}</strong><span className="pm-spacer" />
      <Selection data={data} ids={ids} commands={commands} />
    </> : source.library ? <span className="pm-muted">{t('选择动作后可添加到面板或下载备份。')}</span> : <>
      <span className="pm-muted">{t('单击多选，双击打开，拖动可跨组移动。')}</span><span className="pm-spacer" />
      <PanelButton label={t('新建分组')} glyph="FolderPlus" run={() => commands.dialog('name')} />
      <PanelButton label={t('添加动作')} glyph="Plus" style="pm-accent" run={() => commands.dialog('add')} />
    </>}
  </>;
}

function PanelBar({ data, commands, listMode, setListMode, query, filter }) {
  const { source, scenes, drafts, chooseScene, options, canWrite, record, history, conflict, count } = data;
  const placeholder = source.library ? t('搜索名称、说明、标签或 ID') : t('搜索面板中的动作');
  return <header className="pm-bar">
    <h2>{t('面板管理')}</h2>
    <select aria-label={t('切换场景面板')} value={source.exe} title={source.library ? source.name : source.exe}
      onChange={(event) => chooseScene(event.target.value)}>
      {scenes.map((scene) => {
        const record = drafts.get(scene.exe);
        const count = record ? previewPanel(record.base, record.changes).entries.length : scene.entries.length;
        return <option key={scene.exe} value={scene.exe}>{(record?.changes.length ? '● ' : '') + sceneTitle(scene) + '  (' + count + ')'}</option>;
      })}
    </select>
    <div className="pm-search">
      <Icon spec="fa:Solid_Search" className="ui-icon" />
      <input type="search" placeholder={placeholder} aria-label={placeholder} value={query}
        onChange={(event) => filter(event.target.value)} />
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
  const [query, setQuery] = useState('');
  const [selected, select] = useState(new Set());
  const [menu, setMenu] = useState(null);
  const [over, setOver] = useState();
  const drag = useRef(null), anchor = useRef(null), body = useRef(null);
  const groups = useMemo(() => panelSections(shown, items, query), [shown, items, query]);
  const selection = useMemo(() => groups.flatMap((g) => idsOf(g.entries)), [groups]);
  const ids = selection.filter((id) => selected.has(id));

  function filter(text) {
    setQuery(text);
    select(new Set());
    anchor.current = null;
    body.current.scrollTop = 0;
  }
  useImperativeHandle(ref, () => ({
    clearSelection() { select(new Set()); anchor.current = null; setMenu(null); },
  }), []);
  useLayoutEffect(() => {
    const available = new Set(selection);
    if ([...selected].some((id) => !available.has(id))) select(new Set(ids));
  }, [data, selection]);

  function removeActions(entries) {
    if (options.sample() || !entries.every(Boolean)) return;
    if (entries.length > 50) return options.notify(t('每次最多选择 50 个动作。'), true);
    const ids = new Set(entries.map((item) => item.id.toLowerCase()));
    const affected = (record) => record.changes.length && (record.base.entries.some((e) => ids.has(e.actionId))
      || record.changes.some((change) => change.ids?.some((id) => ids.has(id))));
    if ([...drafts.values()].some(affected)) {
      return options.notify(t('所选动作涉及未保存的面板修改，请先保存或放弃对应面板的修改。'), true);
    }
    commands.dialog('delete', { entries });
  }
  function toggle(next) { select(togglePanelSelection(selected, next)); }
  function endDrag() { drag.current = null; setOver(undefined); }
  const commands = {
    toggle, removeActions, open: options.open, endDrag,
    dialog: (type, params) => openPanelDialog(type, { ...data, ...params, clearFilter: () => filter('') }),
    pick(id, range) {
      if (range && anchor.current) select(selectPanelRange(selected, selection, anchor.current, id));
      else { anchor.current = id; toggle([id]); }
    },
    menu(event, id) {
      event.preventDefault();
      if (!selected.has(id)) {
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
      setOver(groupId);
    },
    leave() { setOver(undefined); },
    drop(event, groupId) {
      if (!drag.current) return;
      event.preventDefault();
      const ids = drag.current;
      endDrag();
      edit({ type: 'move', groupId, ids });
    },
  };
  function keydown(event) {
    if (event.nativeEvent.isComposing || event.target.closest('input,textarea,select,dialog') || !canEdit) return;
    const key = event.key.toLowerCase();
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && key === 'a') {
      event.preventDefault();
      select(new Set(selection));
    } else if (ctrl && (key === 'z' || key === 'y')) {
      event.preventDefault();
      data.history(key === 'y' || event.shiftKey);
    } else if (key === 'escape' && ids.length) {
      event.preventDefault();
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
    <div className={'pm-body' + (data.listMode ? ' pm-list' : '')} ref={body}>
      {!groups.length && <p className="scene-empty">{t('没有匹配的动作。')}</p>}
      {groups.map((group) => <PanelGroup key={group.id ?? '~free'} group={group} data={data} selected={selected}
        commands={commands} dragging={over === group.id} />)}
    </div>
    <div className="pm-status" role="status">
      {(canEdit || record) && <>
        <span>{count ? t('{0} 处改动待保存', count) : t('共 {0} 个动作', shown.entries.length)}</span>
        {!!record?.changes.length && <PanelButton label={t('放弃修改')} glyph="Undo" run={revert} />}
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
  let listMode = false, enabled = false;
  const drafts = new Map();
  const dirty = () => [...drafts.values()].some((draft) => draft.changes.length);
  const active = () => enabled;
  const canWrite = (scene) => scene && (scene.panelTag || options.sample() && scene.managed);
  const draft = () => drafts.get(current);
  const conflict = () => draft() && draft().base.panelTag !== source?.panelTag;
  const chooseScene = (exe) => {
    current = exe;
    render();
  };

  function discard() {
    return !dirty() || window.confirm(t('放弃所有面板尚未保存的修改？'));
  }
  function clear() {
    if (enabled) renderInto(host, null);
    source = shown = cached = current = items = scenes = null;
    drafts.clear();
    enabled = false;
    host.classList.remove('managing-panels');
  }
  function activate(manage, exe) {
    enabled = manage;
    host.classList.toggle('managing-panels', enabled);
    if (!enabled) return;
    if (exe && exe !== current) chooseScene(exe);
    else render();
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
    drafts.set(current, record);
    changed();
  }
  function changed() {
    panel.current?.clearSelection();
    render();
    options.changed();
    host.querySelector('.pm-root')?.focus({ preventScroll: true });
  }
  function history(redo) {
    const record = draft();
    if (!record) return;
    const { changes, future } = record;
    const [from, to] = redo ? [future, changes] : [changes, future];
    if (!from.length) return;
    to.push(from.pop());
    if (!changes.length && conflict()) drafts.delete(current);
    changed();
  }
  function revert() {
    if (draft()?.changes.length && !window.confirm(t('放弃「{0}」尚未保存的修改？', sceneTitle(source)))) return;
    drafts.delete(current);
    changed();
  }

  function render() {
    if (!active()) return;
    const data = cached = options.data();
    const collator = new Intl.Collator(locale(), { numeric: true });
    scenes = [...(data.scenes || [])].sort((a, b) => rank(a) - rank(b) || collator.compare(sceneTitle(a), sceneTitle(b)));
    for (const [exe, record] of drafts) {
      if (record.changes.length && !scenes.some((s) => s.exe === exe)) scenes.push({ ...record.base, panelTag: null });
    }
    items = new Map(options.items().filter((item) => item.type === 1).map((item) => [item.id.toLowerCase(), item]));
    const placed = new Set(scenes.flatMap((scene) => idsOf(scene.entries)));
    const all = [...items.keys()].map((actionId) => ({ actionId, groupId: null, isPinned: false }));
    const collections = [
      { name: t('全部动作'), exe: library, library: true, groups: [], entries: all },
      { name: t('未放入面板'), exe: loose, library: true, groups: [], entries: all.filter((e) => !placed.has(e.actionId)) },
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
    if (conflict() && !draft().changes.length) drafts.delete(current);
    const record = draft();
    shown = record ? previewPanel(record.base, record.changes) : source;
    const view = {
      options, items, scenes, source, shown, record, drafts, listMode, canWrite, edit, history, revert, chooseScene, changed,
      count: record ? panelDelta(record.base, shown).length : 0,
      conflict: !!conflict(), canEdit: Boolean(source.library || canWrite(source)) && !conflict(),
      setListMode(next) { listMode = next; render(); },
    };
    renderInto(host, <Panel ref={panel} key={current} data={view} />);
  }

  return { activate, active, clear, discard, dirty, update };
}
