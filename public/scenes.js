import { t, locale } from './i18n.js';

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
    const row = { ...placement, sceneExe: spatial ? owner?.exe : undefined,
      id: spatial ? idOf('placed', owner?.key ?? free, item.key) : item.key };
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
        pinned: entry.isPinned, path: entry.path, sceneExe: entry.sceneExe, meta: '',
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

export function markerStyle(group) {
  const color = group?.markerColor;
  return /^#[0-9a-f]{6}$/i.test(color) ? { '--group-marker': color } : undefined;
}
