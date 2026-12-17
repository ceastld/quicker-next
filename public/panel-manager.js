import { t, locale } from './i18n.js';
import { element as el, icon } from './icons.js';
import { kinds, pageTitle } from './model.js';
import { sceneTitle, markGroup } from './scenes.js';
import { control, dialog, select, textInput, tool } from './studio-fields.js';
import { previewPanel, panelDelta, panelSections, selectPanelRange, togglePanelSelection } from './panel-model.js';
import { deleteCloudActions, exportActions } from './action-manager.js';

const button = (title, glyph, run, style = '', compact = false) => tool(title, glyph, run, 'pm-button ' + style, compact);
const nameOf = (item) => item?.title?.replaceAll('\\n', ' ') || t('未同步的动作');
const groupName = (group) => group?.name || t('未分组');
const byScene = ['common', '_global', 'desktop', 'taskbar'];
const rank = (scene) => byScene.includes(scene.exe) ? byScene.indexOf(scene.exe) : byScene.length;
const idsOf = (entries) => entries.map((entry) => entry.actionId);
const library = '~all-actions', loose = '~unplaced-actions';

export function createPanelManager(host, options) {
  const root = el('section', 'pm-root');
  const bar = el('header', 'pm-bar');
  const actions = el('div', 'pm-tools');
  const body = el('div', 'pm-body');
  const hint = el('div', 'pm-status');
  hint.setAttribute('role', 'status');
  const search = textInput('', '', () => {
    selected.clear();
    anchor = null;
    renderGrid();
  });
  search.type = 'search';
  root.append(bar, actions, body, hint);
  root.hidden = true;
  root.tabIndex = -1;
  host.append(root);
  let current, source, shown, anchor, drag, cached;
  let selection = [], selected = new Set(), drafts = new Map(), items = new Map(), scenes = [];
  let listMode = false;
  const dirty = () => [...drafts.values()].some((draft) => draft.changes.length);
  const active = () => !root.hidden;
  const canWrite = (scene) => scene && (scene.panelTag || options.sample() && scene.managed);
  const editable = () => source?.library || canWrite(source);
  const draft = () => drafts.get(current);
  const conflict = () => draft() && draft().base.panelTag !== source?.panelTag;
  const visibleIds = () => selection.filter((id) => selected.has(id));
  const entryById = () => new Map(shown.entries.map((entry) => [entry.actionId, entry]));
  const chooseScene = (exe) => {
    current = exe;
    selected.clear();
    search.value = '';
    anchor = null;
    render(true);
  };

  function discard() {
    return !dirty() || window.confirm(t('放弃所有面板尚未保存的修改？'));
  }
  function clear() {
    source = shown = cached = current = anchor = drag = null;
    items.clear();
    drafts.clear();
    selected.clear();
    scenes = selection = [];
    root.hidden = true;
    search.value = '';
    host.classList.remove('managing-panels');
    for (const node of [bar, actions, body, hint]) node.replaceChildren();
  }
  function activate(enabled, exe) {
    root.hidden = !enabled;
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
    selected.clear();
    anchor = null;
    render();
    options.changed();
    root.focus({ preventScroll: true });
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

  function render(reset = false) {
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
    bar.replaceChildren();
    const heading = el('h2', '', t('面板管理'));
    bar.append(heading);
    if (!source) {
      actions.replaceChildren();
      hint.replaceChildren();
      body.replaceChildren(el('p', 'scene-empty', data.status === 'loading' || !data.scenes && !data.status
        ? t('正在读取场景和分组…') : t('没有可用的面板。')));
      if (!options.sample()) bar.append(button(t('刷新'), 'SyncAlt', options.refresh));
      return;
    }
    current = source.exe;
    if (conflict() && !draft().changes.length) drafts.delete(current);
    const record = draft();
    shown = record ? previewPanel(record.base, record.changes) : source;
    const choices = scenes.map((scene) => {
      const record = drafts.get(scene.exe);
      const count = record ? previewPanel(record.base, record.changes).entries.length : scene.entries.length;
      return [scene.exe, (record?.changes.length ? '● ' : '') + sceneTitle(scene) + '  (' + count + ')'];
    });
    const picker = select(t('切换场景面板'), choices, current, chooseScene);
    picker.title = source.library ? source.name : source.exe;
    const lookup = el('div', 'pm-search');
    search.placeholder = source.library ? t('搜索名称、说明、标签或 ID') : t('搜索面板中的动作');
    search.setAttribute('aria-label', search.placeholder);
    lookup.append(icon('fa:Solid_Search', '', 'ui-icon'), search);
    bar.append(picker, lookup, el('span', 'pm-spacer'));
    const layout = button(listMode ? t('网格视图') : t('列表视图'), listMode ? 'Th' : 'List', () => {
      listMode = !listMode;
      render();
    }, '', true);
    bar.append(layout);
    if (canWrite(source) || record) {
      const undo = button(t('撤销'), 'Undo', () => history(false), '', true);
      const redo = button(t('重做'), 'Redo', () => history(true), '', true);
      undo.disabled = !record?.changes.length;
      redo.disabled = !record?.future.length;
      bar.append(undo, redo);
      const save = button(options.sample() ? t('应用到示例') : t('保存面板'), 'Save', review, 'pm-save');
      save.disabled = !record?.changes.length || conflict() || !panelDelta(record.base, shown).length;
      bar.append(save);
    }
    renderGrid(!reset);
  }

  function renderGrid(keep = false) {
    const previousScroll = keep ? body.scrollTop : 0;
    body.replaceChildren();
    body.classList.toggle('pm-list', listMode);
    const groups = panelSections(shown, items, search.value);
    selection = groups.flatMap((g) => idsOf(g.entries));
    const available = new Set(selection);
    selected = new Set([...selected].filter((id) => available.has(id)));
    if (!groups.length) body.append(el('p', 'scene-empty', t('没有匹配的动作。')));
    const canEdit = editable() && !conflict();
    for (const group of groups) {
      const ids = idsOf(group.entries);
      const section = el('section', 'pm-section');
      const title = el('div', 'pm-heading');
      markGroup(title, group);
      const heading = el('h3', '', source.library ? source.name : groupName(group));
      const grid = el('div', 'pm-grid');
      if (canEdit && ids.length) {
        const all = el('input');
        all.type = 'checkbox';
        all.setAttribute('aria-label', t('选择分组 · {0}', heading.textContent));
        all.onchange = () => toggle(ids);
        title.append(all);
      }
      title.append(heading, el('small', '', ids.length), el('span', 'pm-spacer'));
      if (canEdit && !source.library) {
        if (group.id) title.append(button(t('重命名分组'), 'Pen', () => editGroup(group), '', true),
          button(t('删除分组'), 'TrashAlt', () => removeGroup(group), 'pm-danger', true));
        title.append(button(t('添加动作'), 'Plus', () => add(group.id), '', true));
      }
      if (ids.length) {
        for (const entry of group.entries) grid.append(tile(entry, canEdit));
      } else if (source.library) {
        grid.append(el('p', 'pm-muted', t('没有匹配的动作。')));
      } else if (canEdit) {
        grid.append(button(t('添加动作'), 'Plus', () => add(group.id), 'pm-empty'));
      } else continue;
      section.append(title, grid);
      section.ondragover = (event) => {
        if (!drag) return;
        event.preventDefault();
        section.classList.add('pm-drop');
      };
      section.ondragleave = (event) => { if (!section.contains(event.relatedTarget)) section.classList.remove('pm-drop'); };
      section.ondrop = (event) => {
        if (!drag) return;
        event.preventDefault();
        const ids = drag;
        drag = null;
        section.classList.remove('pm-drop');
        edit({ type: 'move', groupId: group.id, ids });
      };
      body.append(section);
    }
    body.scrollTop = previousScroll;
    syncSelection();
    renderStatus();
  }

  function tile(entry, canEdit) {
    const id = entry.actionId;
    const item = items.get(id);
    const title = nameOf(item);
    const tile = el('button', 'pm-tile');
    tile.type = 'button';
    tile.dataset.action = id;
    tile.setAttribute('aria-label', title);
    tile.title = [title, item?.description || (!item && id), item && t('双击打开动作')].filter(Boolean).join('\n');
    tile.append(icon(item?.icon, item ? kinds[1].icon : 'fa:Solid_QuestionCircle'),
      el('span', 'pm-title', title));
    if (!item) tile.append(el('small', 'pm-id', id.slice(0, 8)));
    if (entry.isPinned) tile.append(icon('fa:Solid_Thumbtack', '', 'ui-icon pm-pin'));
    if (!canEdit) {
      if (item) tile.title = [title, item.description].filter(Boolean).join('\n');
      tile.onclick = () => { if (item) options.open(item.key); };
      return tile;
    }
    tile.append(icon('fa:Solid_Check', '', 'ui-icon pm-check'));
    tile.onclick = (event) => {
      if (event.detail > 1) return;
      if (event.shiftKey && anchor) {
        selected = selectPanelRange(selected, selection, anchor, id);
        syncSelection();
      } else {
        anchor = id;
        toggle([id]);
      }
    };
    tile.ondblclick = () => { if (item) options.open(item.key); };
    tile.oncontextmenu = (event) => {
      event.preventDefault();
      if (!selected.has(id)) {
        selected = new Set([id]);
        anchor = id;
        syncSelection();
      }
      contextMenu(event, tile, item);
    };
    if (source.library) return tile;
    tile.draggable = true;
    tile.ondragstart = (event) => {
      drag = selected.has(id) ? visibleIds() : [id];
      event.dataTransfer.setData('text/plain', title);
      event.dataTransfer.effectAllowed = 'move';
    };
    tile.ondragend = () => {
      drag = null;
      body.querySelectorAll('.pm-drop').forEach((node) => node.classList.remove('pm-drop'));
    };
    return tile;
  }

  function toggle(ids) {
    selected = togglePanelSelection(selected, ids);
    syncSelection();
  }
  function syncSelection() {
    const canEdit = editable() && !conflict();
    actions.replaceChildren();
    if (!canEdit) {
      actions.append(el('span', 'pm-muted', conflict() ? t('云端面板已更新，请放弃旧预览后重新编辑。')
        : source.managed ? t('此面板格式仅支持查看。') : t('此场景来自动作页，请在对应动作页中编辑。')));
      if (conflict()) actions.append(button(t('放弃修改'), 'Undo', revert));
      if (!source.managed) {
        for (const item of options.items().filter((item) => item.type === 11 && item.exe === source.exe)) {
          actions.append(button(pageTitle(item.title), 'ExternalLinkAlt', () => options.open(item.key)));
        }
      }
      return;
    }
    const groups = body.querySelectorAll('.pm-section');
    for (const group of groups) {
      const checkbox = group.querySelector('input');
      const cells = group.querySelectorAll('.pm-tile');
      let count = 0;
      for (const tile of cells) {
        const active = selected.has(tile.dataset.action);
        tile.setAttribute('aria-pressed', String(active));
        if (active) count++;
      }
      if (checkbox) {
        checkbox.checked = count === cells.length;
        checkbox.indeterminate = count > 0 && count !== cells.length;
      }
    }
    const selectAll = el('label', 'pm-all');
    const all = el('input');
    all.type = 'checkbox';
    all.checked = !!selection.length && selected.size === selection.length;
    all.indeterminate = !!selected.size && selected.size !== selection.length;
    all.disabled = !selection.length;
    all.onchange = () => toggle(selection);
    selectAll.append(all, t('全选'));
    actions.append(selectAll);
    if (selected.size) {
      actions.append(el('strong', '', t('已选 {0} 项', selected.size)), el('span', 'pm-spacer'));
      const ids = visibleIds();
      if (ids.length === 1 && items.has(ids[0])) {
        actions.append(button(t('打开'), 'ExternalLinkAlt', () => options.open(items.get(ids[0]).key)));
      }
      actions.append(...selectionButtons());
    } else if (source.library) {
      actions.append(el('span', 'pm-muted', t('选择动作后可添加到面板或下载备份。')));
    } else {
      actions.append(el('span', 'pm-muted', t('单击多选，双击打开，拖动可跨组移动。')), el('span', 'pm-spacer'),
        button(t('新建分组'), 'FolderPlus', () => editGroup()), button(t('添加动作'), 'Plus', () => add(null), 'pm-accent'));
    }
  }
  function selectionButtons(context = false) {
    const ids = visibleIds();
    const entries = entryById();
    const pinned = !ids.every((id) => entries.get(id)?.isPinned);
    const controls = [];
    if (!source.library) {
      controls.push(button(pinned ? t('置顶') : t('取消置顶'), 'Thumbtack', () => edit({ type: 'pin', ids, pinned })));
      if (shown.groups.length) controls.push(button(t('移动到分组'), 'FolderOpen', () => move(ids)));
      controls.push(button(t('移出面板'), 'MinusCircle', () => edit({ type: 'remove', ids }), 'pm-remove'));
    }
    if (ids.every((id) => items.has(id))) {
      const selection = ids.map((id) => items.get(id));
      if (source.library && scenes.some(canWrite)) controls.push(button(t('添加到面板'), 'Plus', () => addToPanel(ids)));
      if (!context) controls.push(button(t('下载备份'), 'Download',
        (event) => exportActions(selection, options, event.currentTarget)));
      if (!options.sample()) controls.push(button(t('删除云端动作'), 'TrashAlt', () => removeActions(selection), 'pm-danger'));
    }
    return controls;
  }
  function removeActions(entries) {
    if (!entries.every(Boolean)) return;
    const ids = new Set(entries.map((item) => item.id.toLowerCase()));
    const affected = (record) => record.changes.length && (record.base.entries.some((e) => ids.has(e.actionId))
      || record.changes.some((change) => change.ids?.some((id) => ids.has(id))));
    if ([...drafts.values()].some(affected)) {
      return options.notify(t('所选动作涉及未保存的面板修改，请先保存或放弃对应面板的修改。'), true);
    }
    deleteCloudActions(entries, options, changed);
  }
  function addToPanel(ids) {
    const targets = scenes.filter(canWrite);
    const target = select(t('目标面板'), targets.map((s) => [s.exe, sceneTitle(s)]), targets[0].exe, fill);
    const destination = el('div');
    let picker;
    function fill() {
      const scene = targets.find((s) => s.exe === target.value);
      const record = drafts.get(scene.exe);
      const plan = record ? previewPanel(record.base, record.changes) : scene;
      picker = select(t('目标分组'), [...plan.groups.map((g) => [g.id, g.name]), ['', t('未分组')]], '', () => {});
      destination.replaceChildren(control(t('目标分组'), picker));
    }
    fill();
    dialog(t('添加到面板'), () => {
      const scene = targets.find((s) => s.exe === target.value);
      const record = drafts.get(scene.exe);
      if (record && record.base.panelTag !== scene.panelTag) throw new Error(t('云端面板已更新，请放弃旧预览后重新编辑。'));
      const existing = new Set(idsOf(record ? previewPanel(record.base, record.changes).entries : scene.entries));
      const missing = ids.filter((id) => !existing.has(id));
      if (!missing.length) throw new Error(t('所选动作已在此面板。'));
      const groupId = picker.value || null;
      chooseScene(scene.exe);
      edit({ type: 'add', groupId, ids: missing });
    }).append(control(t('目标面板'), target), destination, el('small', 'st-hint', t('已在面板中的动作将跳过。')));
  }

  function renderStatus() {
    hint.replaceChildren();
    if (!editable() && !draft()) return;
    const record = draft();
    const count = record ? panelDelta(record.base, shown).length : 0;
    hint.append(el('span', '', count ? t('{0} 处改动待保存', count) : t('共 {0} 个动作', shown.entries.length)));
    if (record?.changes.length) hint.append(button(t('放弃修改'), 'Undo', revert));
    hint.append(el('span', 'pm-spacer'), el('span', '', options.sample() ? t('示例面板，刷新后还原')
      : source.library ? t('按当前云端目录显示。') : t('移出面板会保留动作本体。保存前可撤销。')));
  }

  function contextMenu(event, target, item) {
    const menu = el('dialog', 'pm-context');
    menu.setAttribute('aria-label', t('管理所选动作'));
    if (item && selected.size === 1) menu.append(button(t('打开动作设计器'), 'ExternalLinkAlt', () => options.open(item.key)));
    menu.append(...selectionButtons(true));
    menu.addEventListener('close', () => menu.remove(), { once: true });
    menu.addEventListener('click', () => menu.close(), true);
    document.body.append(menu);
    menu.showModal();
    const area = target.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(event.clientX || area.left, innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(event.clientY || area.bottom, innerHeight - menu.offsetHeight - 8)) + 'px';
  }

  function editGroup(group) {
    const label = t('分组名称');
    const name = textInput(label, group?.name ?? '', () => {});
    name.required = true;
    name.maxLength = 400;
    const modal = dialog(group ? t('重命名分组') : t('新建分组'), () => {
      const value = name.value.trim().replace(/\s+/g, ' ');
      if (!value) throw new Error(t('分组名称不能为空或超过 400 个字符。'));
      if (shown.groups.some((entry) => entry.id !== group?.id && entry.name.toLowerCase() === value.toLowerCase())) {
        throw new Error(t('此场景已有同名分组。'));
      }
      search.value = '';
      edit({ type: group ? 'renameGroup' : 'createGroup', groupId: group?.id ?? crypto.randomUUID(), name: value });
    });
    modal.append(control(label, name));
    name.focus();
    name.select();
  }
  function removeGroup(group) {
    const count = shown.entries.filter((entry) => entry.groupId === group.id).length;
    dialog(t('删除分组'), () => edit({ type: 'deleteGroup', groupId: group.id }), t('删除分组'))
      .append(el('p', '', t('删除「{0}」分组？其中 {1} 个动作将转入未分组。', group.name, count)));
  }
  function groupPicker(initial) {
    return select(t('目标分组'), [...shown.groups.map((group) => [group.id, group.name]), ['', t('未分组')]], initial ?? '', () => {});
  }
  function move(ids) {
    const entries = entryById();
    const common = entries.get(ids[0]).groupId;
    const next = shown.groups.find((group) => group.id !== common)?.id;
    const picker = groupPicker(next);
    dialog(t('移动到分组'), () => {
      const groupId = picker.value || null;
      if (ids.every((id) => entries.get(id).groupId === groupId)) throw new Error(t('所选动作已在这个分组。'));
      edit({ type: 'move', ids, groupId });
    }, t('移动')).append(control(t('目标分组'), picker));
    picker.focus();
  }
  function add(groupId) {
    const used = entryById();
    const choices = [...items.values()].filter((item) => !used.has(item.id.toLowerCase()));
    const picking = new Set();
    const picker = groupPicker(groupId);
    const query = textInput(t('搜索可用动作'), '', fill);
    query.type = 'search';
    query.placeholder = t('搜索名称、说明、标签或 ID');
    const list = el('div', 'pm-candidates');
    const form = dialog(t('添加动作'), () => {
      search.value = '';
      edit({ type: 'add', ids: [...picking], groupId: picker.value || null });
    }, t('添加动作'));
    const confirm = form.closest('form').querySelector('[type=submit]');
    const updateCount = () => {
      confirm.disabled = !picking.size;
      confirm.textContent = t('添加所选（{0}）', picking.size);
    };
    function fill() {
      const q = query.value.trim().toLowerCase();
      list.replaceChildren();
      const matches = choices.filter((item) => [item.title, item.description, item.id, ...(item.tags ?? [])]
        .some((text) => text?.toLowerCase().includes(q)));
      let count = 0;
      function more() {
        for (const item of matches.slice(count, count + 80)) {
          const id = item.id.toLowerCase();
          const row = el('label', 'pm-candidate');
          const check = el('input');
          check.type = 'checkbox';
          check.checked = picking.has(id);
          check.onchange = () => {
            if (check.checked) picking.add(id);
            else picking.delete(id);
            updateCount();
          };
          row.append(check, icon(item.icon, kinds[1].icon), el('span', '', nameOf(item)));
          row.title = item.description || item.id;
          list.append(row);
        }
        count += 80;
        if (count < matches.length) {
          const load = button(t('显示更多'), 'ChevronDown', () => { load.remove(); more(); });
          list.append(load);
        }
      }
      more();
      if (!matches.length) list.append(el('p', 'pm-muted', t('没有匹配的动作。')));
    }
    form.append(control(t('目标分组'), picker), query, list);
    fill();
    updateCount();
    query.focus();
  }

  function describe(delta, before, next) {
    const group = (scene, id) => groupName(scene.groups.find((g) => g.id === id));
    const row = el('li');
    const { id, before: a, after: b } = delta;
    const isGroup = delta.kind === 'groups';
    const title = isGroup ? (a || b).name : items.has(id) ? nameOf(items.get(id)) : id;
    const changes = [];
    if (isGroup) changes.push(!b ? t('删除分组') : !a ? t('新建分组') : a.name + ' → ' + b.name);
    else if (!b) changes.push(t('移出面板'));
    else {
      if (!a || a.groupId !== b.groupId) changes.push((a ? group(before, a.groupId) : t('添加动作')) + ' → ' + group(next, b.groupId));
      if (!!a?.isPinned !== !!b.isPinned) changes.push(b.isPinned ? t('置顶') : t('取消置顶'));
    }
    row.append(el('strong', '', title), el('span', !b ? 'pm-danger' : '', changes.join(' · ')));
    return row;
  }

  async function review() {
    const record = draft();
    if (!record?.changes.length || conflict()) return;
    const sample = options.sample();
    const exe = current;
    const original = record.base;
    const planned = shown;
    const changes = record.changes.slice();
    let ticket, saving = false;
    const content = dialog(t('确认面板修改'), () => {
      if (saving || confirm.disabled) return false;
      if (sample) {
        drafts.delete(exe);
        options.saveSample(planned);
        changed();
        return true;
      }
      saving = true;
      for (const button of modal.querySelectorAll('button')) button.disabled = true;
      confirm.textContent = t('正在保存…');
      options.save(ticket, planned).then(() => {
        drafts.delete(exe);
        modal.close();
        changed();
        options.notify(t('面板已保存到 Quicker。'));
      }).catch(failed);
      return false;
    }, sample ? t('应用到示例') : t('确认保存到 Quicker'));
    const modal = content.closest('dialog');
    const confirm = modal.querySelector('[type=submit]');
    const status = el('p', 'pm-summary', t('正在核对云端版本…'));
    const list = el('ul', 'pm-diff');
    const prevent = (event) => { if (saving) event.preventDefault(); };
    modal.addEventListener('cancel', prevent);
    modal.addEventListener('close', () => modal.removeEventListener('cancel', prevent), { once: true });
    confirm.disabled = true;
    content.append(status, list);
    function failed(error) {
      saving = false;
      if (!content.isConnected || !modal.open) return;
      for (const button of modal.querySelectorAll('button')) button.disabled = false;
      confirm.hidden = confirm.disabled = true;
      status.className = 'notice error';
      status.textContent = error.message;
      if (!sample) list.replaceChildren(button(t('刷新'), 'SyncAlt', () => { modal.close(); options.refresh(); }));
    }
    try {
      const result = sample ? { preview: planned } : await options.prepare(original.panelTag, changes);
      if (!content.isConnected || !modal.open) return;
      const diff = panelDelta(original, result.preview);
      if (!diff.length || panelDelta(planned, result.preview).length) throw new Error(t('面板分组或动作已变化，请刷新后重试。'));
      ticket = result.ticket;
      status.textContent = t('「{0}」共 {1} 处改动。移除入口不会删除动作本体。', sceneTitle(original), diff.length);
      if (!sample) status.append(el('strong', '', t('确认后会同步到其他设备。')));
      list.append(...diff.map((change) => describe(change, original, result.preview)));
      confirm.disabled = false;
    } catch (error) { failed(error); }
  }

  root.addEventListener('keydown', (event) => {
    if (event.isComposing || event.target.closest('input,textarea,select') || !editable()) return;
    const key = event.key.toLowerCase();
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && key === 'a') {
      event.preventDefault();
      selected = new Set(selection);
      syncSelection();
    } else if (ctrl && (key === 'z' || key === 'y')) {
      event.preventDefault();
      history(key === 'y' || event.shiftKey);
    } else if (key === 'escape' && selected.size) {
      event.preventDefault();
      selected.clear();
      syncSelection();
    } else if (key === 'delete' && !event.repeat && selected.size) {
      event.preventDefault();
      if (source.library) {
        if (!options.sample()) removeActions(visibleIds().map((id) => items.get(id)));
      } else edit({ type: 'remove', ids: visibleIds() });
    }
  });
  return { activate, active, clear, discard, dirty, update };
}
