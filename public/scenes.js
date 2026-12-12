import { t, locale } from './i18n.js';
import { element as el, icon } from './icons.js';
import { kinds } from './model.js';

const sceneTitles = new Map([
  ['_global', '全局'], ['global', '全局'], ['common', '公共'], ['desktop', '桌面'],
  ['taskbar', '任务栏'], ['inbox', '收集箱'], ['@inbox', '收集箱'], ['rule:browser-default', '浏览器'],
]);

export function sceneTitle({ exe, name }) {
  const label = sceneTitles.get(exe);
  return label && (!name || name === label) ? t(label) : name || exe;
}
const fixed = ['_global', 'common', 'desktop', 'taskbar'];
const free = '~unplaced';
const ungrouped = '~ungrouped';
const idOf = (...parts) => JSON.stringify(parts);
const sceneKey = (scene) => idOf('scene', scene.exe);
const groupKey = (scene, group) => idOf('group', scene.exe, group.id);
const countWords = (wordList, value) => wordList.every((word) => value.includes(word));

function sceneIcon(exe) {
  if (exe === '_global') return 'Globe';
  if (exe === 'common') return 'LayerGroup';
  if (exe === 'desktop') return 'Desktop';
  if (exe === 'taskbar') return 'Columns';
  if (exe === 'inbox' || exe === '@inbox') return 'Inbox';
  return 'WindowMaximize';
}

// 按数据 ID 关联动作，保留同一动作在不同场景中的所有位置。
export function sceneIndex(items, scenes = []) {
  const actions = items.filter((item) => item.type === 1);
  const index = new Map(actions.map((item) => [item.id.toLowerCase(), item]));
  const byAction = new Map();
  const placements = [];
  const collator = new Intl.Collator(locale(), { numeric: true, sensitivity: 'base' });
  const ordered = scenes.map((scene) => ({ ...scene, rawName: scene.name || scene.exe, name: sceneTitle(scene) })).sort((a, b) => {
    const rank = (s) => fixed.includes(s.exe) ? fixed.indexOf(s.exe) : fixed.length;
    return rank(a) - rank(b) || collator.compare(a.name, b.name) || collator.compare(a.exe, b.exe);
  });
  const folders = [];
  let missing = 0;
  for (const scene of ordered) {
    const groups = new Map(scene.groups.map((group, order) => [group.id,
      { ...group, order, key: groupKey(scene, group), count: 0 }]));
    const owner = { exe: scene.exe, name: scene.name || scene.exe, key: sceneKey(scene),
      managed: scene.managed, groups: [...groups.values()], count: 0, ungrouped: 0 };
    const seen = new Set();
    for (const entry of scene.entries) {
      const id = entry.actionId.toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      const item = index.get(id);
      if (!item) { missing++; continue; }
      const group = groups.get(entry.groupId);
      const path = owner.name + ' / ' + (group?.name || t('未分组'));
      const sourcePath = scene.rawName + ' / ' + (group?.name || '未分组');
      const row = { item, scene: owner, group, path, sourcePath, isPinned: Boolean(entry.isPinned) };
      if (!byAction.has(item.key)) byAction.set(item.key, []);
      byAction.get(item.key).push(row);
      placements.push(row);
      owner.count++;
      if (group) group.count++;
      else owner.ungrouped++;
    }
    folders.push(owner);
  }
  const other = actions.filter((item) => !byAction.has(item.key));
  for (const item of other) placements.push({ item, path: t('未分类'), sourcePath: '未分类', isPinned: false });
  return { folders, byAction, placements, unplaced: other.length, total: actions.length, missing };
}

const dateGroups = ['今天', '本周', '本月', '更早', '未知'];
function dateBucket(time, today) {
  if (!Number.isFinite(time)) return 4;
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (time >= +midnight) return 0;
  midnight.setDate(midnight.getDate() - (midnight.getDay() + 6) % 7);
  if (time >= +midnight) return 1;
  if (time >= +new Date(today.getFullYear(), today.getMonth(), 1)) return 2;
  return 3;
}

export function actionView(index, {
  scene = '', group = '', grouping = 'sceneGroup', order = 'panel', pinned = false,
  query = '', includeUnplaced = true,
} = {}, now = new Date()) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const spatial = grouping === 'sceneGroup' || grouping === 'scene';
  const containers = new Map();
  const seen = new Map();
  const make = (map, key, fields) => {
    if (!map.has(key)) map.set(key, { id: key, children: new Map(), rows: [], count: 0, latest: -Infinity, ...fields });
    return map.get(key);
  };
  for (const placement of index.placements) {
    const { item, scene: owner, group: bucket, isPinned } = placement;
    if (scene && scene !== (owner?.key ?? free)) continue;
    if (!owner && !includeUnplaced && scene !== free) continue;
    if (group && (!owner || group !== (bucket?.key ?? ungrouped))) continue;
    if (pinned && !isPinned) continue;
    if (words.length && !countWords(words, [item.title, item.description, item.id, placement.path, placement.sourcePath, owner?.exe,
      ...(item.tags || [])].join(' ').toLowerCase())) continue;
    if (!spatial && seen.has(item.key)) {
      const first = seen.get(item.key);
      if (isPinned && !first.isPinned) Object.assign(first, placement);
      continue;
    }
    const row = { ...placement, id: spatial ? idOf('placed', owner?.key ?? free, item.key) : item.key };
    if (order === 'updated' || grouping === 'edited') {
      const time = Date.parse(item.updated);
      row.time = Number.isFinite(time) ? time : -Infinity;
    }
    seen.set(item.key, row);
    let root;
    let part;
    if (spatial) {
      root = make(containers, owner?.key ?? free, {
        scene: owner, title: owner?.name ?? t('未分类'), glyph: owner ? sceneIcon(owner.exe) : 'Inbox', kind: 'scene',
      });
      if (grouping === 'sceneGroup' && owner) {
        part = make(root.children, bucket?.key ?? idOf(ungrouped, owner.key), {
          group: bucket, title: bucket?.name || t('未分组'), glyph: 'Folder', kind: 'group',
        });
      }
    } else if (grouping === 'tag') {
      const title = item.tags?.[0] || t('未分类');
      root = make(containers, idOf('tag', item.tags?.[0] || null), { title, glyph: 'Tag' });
    } else if (grouping === 'edited') {
      const rank = dateBucket(row.time, now);
      root = make(containers, idOf('date', rank), { title: t(dateGroups[rank]), rank, glyph: 'Clock' });
    } else root = make(containers, 'flat', { title: '' });
    for (const container of part ? [root, part] : [root]) {
      container.count++;
      if (row.time > container.latest) container.latest = row.time;
    }
    (part || root).rows.push(row);
  }
  const collator = new Intl.Collator(locale(), { numeric: true, sensitivity: 'base' });
  const byName = (a, b) => collator.compare(a.title, b.title);
  const byTime = (a, b) => b.latest - a.latest;
  const byFolder = (a, b) => {
    if (grouping === 'edited') return a.rank - b.rank;
    if (a.kind === 'scene' && (!a.scene || !b.scene)) return a.scene ? -1 : 1;
    if (a.kind === 'group' && (!a.group || !b.group)) return a.group ? -1 : 1;
    if (order === 'name') return byName(a, b);
    if (order === 'updated') return byTime(a, b) || byName(a, b);
    return a.group ? a.group.order - b.group.order : 0;
  };
  const byRow = (a, b) => {
    if (order === 'panel') return Number(b.isPinned) - Number(a.isPinned);
    if (order === 'updated' && a.time !== b.time) return b.time - a.time;
    return byName(a.item, b.item);
  };
  const output = [...containers.values()].sort(byFolder);
  for (const section of output) {
    section.children = [...section.children.values()].sort(byFolder);
    for (const child of section.children) child.children = [];
    for (const part of [section, ...section.children]) part.rows.sort(byRow);
  }
  return { sections: output, unique: seen.size, total: index.total, count: output.reduce((sum, item) => sum + item.count, 0) };
}

function makeSelect(name) {
  const select = el('select');
  select.title = name;
  select.setAttribute('aria-label', name);
  return select;
}

export function createSceneFilters(change, retry) {
  const bar = el('div', 'explorer-options scene-filters');
  const scene = makeSelect(t('筛选场景'));
  const group = makeSelect(t('筛选分组'));
  const pin = el('button', 'scene-pin');
  pin.type = 'button';
  pin.setAttribute('aria-label', t('仅显示置顶动作'));
  pin.setAttribute('aria-pressed', 'false');
  pin.title = t('仅显示置顶动作');
  const note = el('div', 'scene-note');
  const message = el('span');
  const reload = el('button', '', t('重试'));
  reload.type = 'button';
  reload.onclick = retry;
  note.append(message, reload);
  bar.append(scene, group, pin, note);
  let index;
  let source;
  let state;
  function fill(select, pairs) {
    const previous = select.value;
    select.replaceChildren(...pairs.map(([value, label]) => new Option(label, value)));
    if (pairs.some(([key]) => key === previous)) select.value = previous;
    select.title = select.selectedOptions[0].textContent;
  }
  function fillGroups() {
    const folders = index.folders.filter((item) => !scene.value || item.key === scene.value);
    const groups = [['', t('全部分组')]];
    for (const folder of folders) {
      for (const item of folder.groups) {
        groups.push([item.key, (scene.value ? '' : folder.name + ' / ') + item.name + ' (' + item.count + ')']);
      }
    }
    const n = folders.reduce((sum, item) => sum + item.ungrouped, 0);
    if (n) groups.push([ungrouped, t('未分组 ({0})', n)]);
    fill(group, groups);
    group.disabled = groups.length === 1;
    pin.disabled = state !== 'ready' || scene.value === free || !index.placements.some((p) => p.isPinned);
    if (pin.disabled) pin.setAttribute('aria-pressed', 'false');
  }
  function update(data, items) {
    if (!pin.firstChild) pin.append(icon('fa:Solid_Thumbtack', '', 'ui-icon'));
    if (source === data && index) {
      // 设计器更新本地标题时保留场景索引和下拉框状态。
      const current = new Map(items.filter((item) => item.type === 1).map((item) => [item.key, item]));
      for (const row of index.placements) row.item = current.get(row.item.key) ?? row.item;
      return;
    }
    source = data;
    index = sceneIndex(items, data?.scenes ?? []);
    state = data?.status || 'ready';
    const scenes = [['', t('全部场景')], ...index.folders.map((s) => [s.key, s.name + ' (' + s.count + ')'])];
    if (index.unplaced) scenes.push([free, t('未分类 ({0})', index.unplaced)]);
    fill(scene, scenes);
    scene.disabled = state !== 'ready' || scenes.length < 2;
    fillGroups();
    const failed = state === 'error';
    note.hidden = !(failed || data?.skipped || state === 'loading' || index.missing);
    reload.hidden = !failed && !data?.skipped;
    message.textContent = failed ? t('场景加载失败，已显示全部动作') : state === 'loading' ? t('正在读取场景…')
      : data?.skipped ? t('{0} 项场景数据未能读取', data.skipped) : t('{0} 个引用未同步', index.missing);
  }
  function clear() {
    scene.value = group.value = '';
    pin.setAttribute('aria-pressed', 'false');
    if (index) fillGroups();
  }
  scene.onchange = () => {
    group.value = '';
    fillGroups();
    change();
  };
  group.onchange = change;
  pin.onclick = () => {
    pin.setAttribute('aria-pressed', String(pin.getAttribute('aria-pressed') !== 'true'));
    change();
  };
  function get() {
    for (const input of [scene, group]) {
      input.classList.toggle('is-filtered', Boolean(input.value));
      input.title = input.selectedOptions[0]?.textContent ?? '';
    }
    return { scene: scene.value, group: group.value, pinned: pin.getAttribute('aria-pressed') === 'true' };
  }
  function refreshLanguage() {
    source = null;
    scene.setAttribute('aria-label', t('筛选场景'));
    group.setAttribute('aria-label', t('筛选分组'));
    pin.title = t('仅显示置顶动作');
    pin.setAttribute('aria-label', pin.title);
    reload.textContent = t('重试');
  }
  return { bar, update, clear, get, refreshLanguage, index: () => index, ready: () => state === 'ready' };
}

export function sceneRows(view, { limit, closed, selectedKey, selectedRow, reveal, children }) {
  const rows = [];
  let count = 0;
  let rendered = 0;
  function open(part, parent) {
    let folder = parent;
    const start = rows.length;
    if (part.title) {
      const matches = (row) => row.item.key === selectedKey && (!selectedRow || selectedRow === row.id);
      if (reveal && (part.rows.some(matches) || part.children.some((child) => child.rows.some(matches)))) closed.delete(part.id);
      folder = { id: part.id, label: part.title, folder: part, glyph: 'fa:Solid_' + part.glyph, parent,
        depth: parent ? parent.depth + 1 : 0, expandable: true, expanded: !closed.has(part.id), meta: part.count };
      rows.push(folder);
      if (!folder.expanded) return;
    }
    for (const sub of part.children) open(sub, folder);
    for (const entry of part.rows) {
      const { item } = entry;
      count++;
      if (count > limit && item.key !== selectedKey) continue;
      rendered++;
      const row = {
        id: entry.id, item, parent: folder, label: item.title, glyph: item.icon, depth: folder ? folder.depth + 1 : 0,
        pinned: entry.isPinned, path: entry.path, meta: '',
      };
      rows.push(row, ...children(row));
    }
    // 分页尚未显示其中任何动作时，不显示只有标题的展开文件夹。
    if (part.title && rows.length === start + 1) rows.pop();
  }
  for (const part of view.sections) open(part);
  const selected = selectedKey == null ? undefined :
    rows.find((row) => row.item?.key === selectedKey && row.id === selectedRow)
      ?? rows.find((row) => row.item?.key === selectedKey);
  return { rows, selected, remaining: count - rendered };
}

export function markGroup(node, group) {
  const color = group?.markerColor || '';
  if (/^#[0-9a-f]{6}$/i.test(color)) node.style.setProperty('--group-marker', color);
  else node.style.removeProperty('--group-marker');
}

export function createSceneBrowser(host, { open, filters, reset, manage }) {
  const top = el('header', 'scene-toolbar');
  const total = el('span', 'scene-total');
  const clear = el('button', 'button text-button', t('清除筛选'));
  clear.type = 'button';
  clear.onclick = reset;
  const filter = el('button', 'button secondary', t('筛选'));
  filter.type = 'button';
  filter.onclick = filters;
  const heading = el('h2', '', t('场景浏览'));
  const edit = el('button', 'button secondary');
  edit.type = 'button';
  edit.onclick = () => manage();
  top.append(heading, total, clear, filter, edit);
  const scroll = el('div', 'scene-scroll');
  host.replaceChildren(top, scroll);
  let lastState;
  let limit = 160;
  let savedScroll = 0;

  function render(view, opts) {
    if (host.hidden) return;
    const { active, status, signature } = opts;
    if (!filter.querySelector('.ui-icon')) filter.prepend(icon('fa:Solid_Filter', '', 'ui-icon'));
    edit.replaceChildren(icon('fa:Solid_Th', '', 'ui-icon'), t('面板管理'));
    if (signature !== lastState) {
      savedScroll = 0;
      limit = 160;
    } else if (scroll.childElementCount) savedScroll = scroll.scrollTop;
    lastState = signature;
    total.textContent = t('{0} / {1} 个动作', view.unique, view.total);
    clear.hidden = !active;
    const body = document.createDocumentFragment();
    if (!view.unique || status === 'loading') {
      body.append(el('p', 'scene-empty', status === 'loading' ? t('正在读取场景和分组…') :
        active ? t('没有符合筛选条件的动作。') : t('当前目录中没有动作。')));
    }
    let shown = 0;
    function tiles(entries, container) {
      const grid = el('div', 'scene-grid');
      for (const row of entries) {
        if (shown >= limit) break;
        const { item } = row;
        const tile = el('button', 'scene-tile');
        tile.type = 'button';
        tile.title = [item.title, row.path, item.description, t('在设计器中打开')].filter(Boolean).join('\n');
        tile.append(icon(item.icon, kinds[1].icon), el('span', 'scene-tile-label', item.title.replaceAll('\\n', ' ')));
        if (row.isPinned) {
          tile.append(icon('fa:Solid_Thumbtack', '', 'ui-icon'));
          tile.setAttribute('aria-label', t('{0}（置顶）', item.title));
        }
        tile.onclick = () => open(row);
        grid.append(tile);
        shown++;
      }
      container.append(grid);
    }
    for (const section of view.sections) {
      if (shown >= limit || status === 'loading') break;
      const block = el('section', 'scene-block');
      if (section.title) {
        const heading = el('h3', 'scene-heading');
        heading.append(icon('fa:Solid_' + section.glyph, '', 'ui-icon'), el('span', '', section.title),
          el('small', '', section.count));
        if (section.scene && !section.scene.managed) {
          const legacy = el('small', 'scene-source', t('来自动作页'));
          legacy.title = t('该场景没有新版面板配置，按原动作页显示');
          heading.append(legacy);
        }
        if (section.scene) {
          const control = el('button', 'scene-manage');
          control.type = 'button';
          control.setAttribute('aria-label', t('管理面板 · {0}', section.title));
          control.append(icon('fa:Solid_Pen', '', 'ui-icon'), t('管理'));
          control.onclick = () => manage(section.scene.exe);
          heading.append(control);
        }
        block.append(heading);
      }
      if (section.rows.length) tiles(section.rows, block);
      for (const child of section.children) {
        if (shown >= limit) break;
        const group = el('h4', 'scene-group-heading');
        markGroup(group, child.group);
        group.append(el('span', '', child.title), el('small', '', child.count));
        block.append(group);
        tiles(child.rows, block);
      }
      body.append(block);
    }
    if (shown < view.count && status !== 'loading') {
      const more = el('button', 'button secondary', t('显示更多（剩余 {0} 项）', view.count - shown));
      more.type = 'button';
      more.onclick = () => {
        limit += 160;
        render(view, opts);
        scroll.querySelectorAll('.scene-tile')[shown]?.focus();
      };
      body.append(more);
    }
    scroll.replaceChildren(body);
    scroll.scrollTop = savedScroll;
  }
  return {
    render,
    refreshLanguage() {
      heading.textContent = t('场景浏览');
      clear.textContent = t('清除筛选');
      filter.lastChild.textContent = t('筛选');
    },
    clear() { scroll.replaceChildren(); savedScroll = 0; lastState = null; },
    hide() {
      if (!host.hidden) savedScroll = scroll.scrollTop;
      host.hidden = true;
      scroll.replaceChildren();
    },
  };
}
