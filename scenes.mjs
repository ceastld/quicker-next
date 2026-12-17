import { field, guid, parseObject, text } from './quicker.mjs';
import { supportsPanelData } from './panel-operations.mjs';

// 版本指纹只提供给管理视图，私有面板正文、布局与同步元数据始终留在服务器。
const panelTags = new WeakMap();
export function matchesPanel(item, root) {
  const exe = text(field(root, 'sceneExe')).toLowerCase();
  return Boolean(exe && item.type === 14 && field(root, 'schemaVersion') === 2
    && item.logicalId?.toLowerCase() === 'panel:' + exe);
}
export function managementView(data) {
  return { ...data, scenes: data.scenes.map((scene) => panelTags.has(scene)
    ? { ...scene, panelTag: panelTags.get(scene) } : scene) };
}

const fixedNames = new Map([
  ['_global', '全局'], ['global', '全局'], ['common', '公共'], ['desktop', '桌面'],
  ['taskbar', '任务栏'], ['inbox', '收集箱'], ['@inbox', '收集箱'],
]);

function sceneKey(value) {
  const exe = text(value, 1024).toLowerCase();
  return /^(#_|@_|rule:|subscene:)/.test(exe) ? exe : exe.split(/[\\/]/).pop();
}

function displayName(exe, names) {
  if (fixedNames.has(exe)) return fixedNames.get(exe);
  const configured = names.get(exe);
  if (configured) return fixedNames.get(configured.toLowerCase()) ?? configured;
  if (exe === 'rule:browser-default') return '浏览器';
  if (exe.startsWith('subscene:')) return '窗口子场景';
  return exe.replace(/^(#_|@_|rule:)/, '').replace(/\.exe$/, '') || exe;
}

function groupName(value) {
  const name = text(value, 400).replace(/\s+/g, ' ');
  return /^_(default|global)$/i.test(name) ? '默认' : name;
}

function markerColor(value) {
  const color = text(value, 12);
  return /^#[\da-f]{6}$/i.test(color) ? color : '';
}

// 原生 v2 的 groupDefinitions 与兼容字符串 groups 是同一批分组的两种表示。
// 2.1.20 曾把 entries 序列化为 CSkYkHa6XKc，仅标准字段缺失时读取它。
export function projectPanel(root) {
  const version = field(root, 'schemaVersion') ?? 1;
  const definitions = field(root, 'groupDefinitions');
  const compat = field(root, 'groups') ?? [];
  const rawGroups = definitions ?? compat;
  const standard = field(root, 'entries');
  const alias = field(root, 'CSkYkHa6XKc') ?? [];
  const rawEntries = standard === undefined ? alias : standard ?? [];
  if (![1, 2].includes(version) || !Array.isArray(rawGroups) || !Array.isArray(rawEntries)) return null;
  const legacy = definitions == null && (rawGroups.some((g) => typeof g === 'string')
    || (version === 1 && !rawGroups.some(Boolean)));
  if (rawGroups.some((g) => g != null && (legacy ? typeof g !== 'string' :
    typeof g !== 'object' || Array.isArray(g)))) return null;
  if (definitions != null) {
    const grouped = (e) => field(e, 'groupId') != null || text(field(e, 'group'));
    const validAction = (e) => guid(field(e, 'actionId'));
    if (!definitions.length && ((Array.isArray(compat) && compat.some((g) => text(g)))
      || rawEntries.some(grouped) || (Array.isArray(alias) && alias.some(grouped)))) return null;
    if (!rawEntries.some(validAction) && Array.isArray(alias) && alias.some(validAction)) return null;
  }

  const groups = [];
  const byName = new Map();
  const ids = new Set();
  const usedNames = new Set();
  const nextSuffix = new Map();
  function addGroup(base, rawId, color) {
    let name = base;
    const key = base.toLowerCase();
    let suffix = nextSuffix.get(key) ?? 2;
    while (usedNames.has(name.toLowerCase())) name = base + ' (' + suffix++ + ')';
    usedNames.add(name.toLowerCase());
    nextSuffix.set(key, suffix);
    const id = rawId && !ids.has(rawId) ? rawId : 'group-' + (groups.length + 1);
    ids.add(id);
    // 旧版名称匹配首组。2.1.20 兼容副本遇到重名时无法确定归属。
    if (!byName.has(key)) byName.set(key, id);
    else if (!legacy) byName.set(key, null);
    groups.push({ id, name, markerColor: markerColor(color) });
    return id;
  }

  rawGroups.forEach((g, i) => {
    if (g == null && !legacy) return;
    const name = groupName(legacy ? g : field(g, 'name')) || '分组 ' + (i + 1);
    addGroup(name, guid(field(g, 'id')), field(g, 'markerColor'));
  });
  const entries = [];
  const seen = new Set();
  for (const entry of rawEntries) {
    const actionId = guid(field(entry, 'actionId'));
    if (!actionId || seen.has(actionId)) continue;
    seen.add(actionId);
    let groupId = guid(field(entry, 'groupId'));
    if (!ids.has(groupId)) groupId = null;
    if (legacy || standard === undefined) {
      const name = groupName(field(entry, 'group'));
      groupId = byName.get(name.toLowerCase()) ?? null;
      if (legacy && name && !groupId) groupId = addGroup(name);
    }
    entries.push({ actionId, groupId, isPinned: field(entry, 'isPinned') === true });
  }
  return { groups, entries };
}

function projectPages(pages) {
  const groups = [];
  const entries = [];
  const byName = new Map();
  const seen = new Set();
  for (const page of pages.sort((a, b) => a.order - b.order)) {
    const key = page.name.toLowerCase();
    if (key && !byName.has(key)) {
      groups.push({ id: page.id, name: page.name, markerColor: '' });
      byName.set(key, page.id);
    }
    const groupId = byName.get(key) ?? null;
    for (const actionId of page.actions) {
      if (!actionId || seen.has(actionId)) continue;
      seen.add(actionId);
      entries.push({ actionId, groupId, isPinned: false });
    }
  }
  return { groups, entries };
}

export async function loadScenes(client, session) {
  const { panels, items, sceneNames } = session.catalog;
  const names = new Map(Array.from(sceneNames, ([exe, name]) => [sceneKey(exe), name]));
  const managed = new Set();
  const scenes = new Map();
  const pages = new Map();
  let skipped = 0;
  let externalBytes = 0;

  function project(item, data) {
    const root = parseObject(data);
    if (item.type === 11) {
      const exe = sceneKey(field(root, 'exeFile'));
      const slots = field(root, 'actionRecords') ?? [];
      if (!exe || !Array.isArray(slots)) { skipped++; return; }
      if (managed.has(exe)) return;
      if (!pages.has(exe)) pages.set(exe, []);
      const order = field(root, 'listOrder');
      pages.get(exe).push({
        id: item.id, order: Number.isSafeInteger(order) ? order : 0,
        name: groupName(item.title === item.id ? field(root, 'name') : item.title),
        actions: slots.map(guid).filter(Boolean),
      });
      return;
    }

    const exe = sceneKey(/^panel:/i.test(item.logicalId) ? item.logicalId.slice(6) : '')
      || sceneKey(field(root, 'sceneExe'));
    // 已托管的空面板、未来版本和已损坏配置都不可被旧动作页重新填充。
    if (exe) managed.add(exe);
    const panel = exe && root && projectPanel(root);
    if (!panel || scenes.has(exe)) { skipped++; return; }
    const scene = { exe, name: displayName(exe, names), managed: true, ...panel };
    if (item.etag && item.sync !== null && item.revision > 0 && session.catalog.generation && session.catalog.baseline
        && matchesPanel(item, root) && supportsPanelData(data)) panelTags.set(scene, item.etag);
    scenes.set(exe, scene);
  }

  // 动作页的 logicalId 是页名，只有正文含场景键。仅批量补拉这两类缺失正文。
  const sources = [...panels.values(), ...Array.from(items.values()).filter((item) => item.type === 11)];
  const external = sources.filter((item) => !item.data && item.path);
  const batchSize = 50;
  const maxBytes = 32 * 1024 * 1024;
  let batch = [];
  let offset = 0;
  // 依原始顺序投影，外置正文与内联正文混排时也优先使用首份同名场景。
  for (const item of sources) {
    if (item.data || !item.path) {
      project(item, item.data);
      continue;
    }
    if (!batch.length && externalBytes < maxBytes) {
      batch = await client.loadContents(session, external.slice(offset, offset + batchSize));
      offset += batch.length;
    }
    const data = batch.shift();
    externalBytes += Buffer.byteLength(data ?? '');
    project(item, externalBytes <= maxBytes ? data : null);
  }
  for (const [exe, group] of pages) {
    scenes.set(exe, { exe, name: displayName(exe, names), managed: false, ...projectPages(group) });
  }
  return { scenes: [...scenes.values()], skipped };
}
