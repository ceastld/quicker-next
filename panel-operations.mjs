import { Problem, guid, parseObject } from './quicker.mjs';
import { reorderPanelEntry } from './public/panel-model.js';

// PanelSceneConfigPersistenceCodec 还为 2.1.20 双写一份按分组名定位的入口。
const alias = 'CSkYkHa6XKc';
const maxBytes = 32 * 1024 * 1024;
const unsupported = '当前面板格式不支持安全编辑，请在 Quicker 桌面端保存后重试。';

function check(valid) {
  if (!valid) throw new Problem(422, unsupported);
}

function parameter(valid) {
  if (!valid) throw new Problem(400, '面板操作参数无效。');
}

function expected(valid) {
  if (!valid) throw new Problem(409, '面板分组或动作已变化，请刷新后重试。');
}

function checkSize(data) {
  if (Buffer.byteLength(data) > maxBytes) throw new Problem(413, '面板内容过大，请在 Quicker 桌面端编辑。');
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) && !JSON.isRawJSON(value);
}

// 和桌面端一样按大小写不敏感的字段名读取，写入统一拼写。拒绝歧义字段。
function canonicalize(record, names) {
  check(object(record));
  for (const key of Object.keys(record)) {
    const lower = key.toLowerCase();
    const name = names.find((name) => name.toLowerCase() === lower);
    if (name && name !== key) {
      check(!Object.hasOwn(record, name));
      record[name] = record[key];
      delete record[key];
    }
  }
}

function groupName(value) {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  return /^_(global|default)$/i.test(name) ? '默认' : name;
}

// parseObject(..., true) 保留原始数字文本。只对版本、布局中的小整数取值。
function integer(token, max) {
  check(JSON.isRawJSON(token) && /^\d+$/.test(token.rawJSON));
  const value = Number(token.rawJSON);
  check(value <= max);
  return value;
}

function checkLayout(layout) {
  if (layout == null) return;
  check(object(layout) && object(layout.positions));
  const version = integer(layout.version, 2);
  check(version === 1 || version === 2);
  const columns = version === 1 ? integer(layout.columns, 24) : 24;
  check(columns > 0);
  integer(version === 1 ? layout.rows : layout.reservedRows, 256);
  const cells = new Set();
  const ids = new Set();
  for (const [key, position] of Object.entries(layout.positions)) {
    const id = guid(key);
    check(id && !ids.has(id));
    ids.add(id);
    const cell = version === 1 ? integer(position, columns * 256 - 1)
      : integer(position?.row, 255) * columns + integer(position?.col, 23);
    check(!cells.has(cell));
    cells.add(cell);
  }
}

function readPanel(raw) {
  check(typeof raw === 'string');
  checkSize(raw);
  const root = parseObject(raw, true);
  canonicalize(root, ['schemaVersion', 'groupDefinitions', 'groups', 'entries', 'ungroupedLayout', alias]);
  check(integer(root.schemaVersion, 2) === 2);
  checkLayout(root.ungroupedLayout);
  // 早期 v2 直接在 groups 中保存对象。只有字符串名称的旧配置没有稳定的分组 ID。
  const definitions = root.groupDefinitions ?? root.groups ?? [];
  check(Array.isArray(definitions));
  if (root.groupDefinitions != null && root.groups != null) {
    check(Array.isArray(root.groups) && root.groups.every((name) => typeof name === 'string'));
    check(definitions.length || !root.groups.length);
  }
  const groups = new Map();
  const byName = new Map();
  for (const group of definitions) {
    canonicalize(group, ['id', 'name', 'layout']);
    const id = guid(group.id);
    const name = groupName(group.name);
    check(id && !groups.has(id) && name && name.length <= 400 && !byName.has(name.toLowerCase()));
    checkLayout(group.layout);
    groups.set(id, group);
    byName.set(name.toLowerCase(), id);
  }

  const legacy = new Map();
  check(root[alias] == null || Array.isArray(root[alias]));
  for (const entry of root[alias] ?? []) {
    canonicalize(entry, ['actionId', 'group', 'isPinned']);
    const id = guid(entry.actionId);
    check(id && !legacy.has(id));
    legacy.set(id, entry);
  }
  if (root.entries === undefined) {
    root.entries = [...legacy.values()].map(({ actionId, group, isPinned }) => {
      const groupId = byName.get(groupName(group).toLowerCase());
      check(group == null || (typeof group === 'string' && (!group.trim() || groupId)));
      return { actionId, groupId, isPinned };
    });
  }
  check(Array.isArray(root.entries));
  const entries = new Map();
  for (const entry of root.entries) {
    canonicalize(entry, ['actionId', 'groupId', 'group', 'isPinned']);
    const id = guid(entry.actionId);
    check(id && !entries.has(id));
    check(entry.groupId == null || groups.has(guid(entry.groupId)));
    check(entry.groupId != null || entry.group == null || entry.group === '');
    check(entry.isPinned === undefined || typeof entry.isPinned === 'boolean');
    entries.set(id, entry);
  }
  for (const id of legacy.keys()) check(entries.has(id));
  return { root, groups, entries, legacy, removed: new Map() };
}

export function supportsPanelData(raw) {
  try {
    readPanel(raw);
    return true;
  } catch {
    return false;
  }
}

function editGroup({ groups, entries }, change) {
  const id = guid(change.groupId);
  parameter(id);
  const group = groups.get(id);
  expected(change.type === 'createGroup' ? !group : group);
  if (change.type === 'deleteGroup') {
    groups.delete(id);
    for (const entry of entries.values()) {
      if (guid(entry.groupId) === id) delete entry.groupId;
    }
    return;
  }
  const name = groupName(change.name);
  if (!name || name.length > 400) throw new Problem(422, '分组名称不能为空或超过 400 个字符。');
  for (const other of groups.values()) {
    if (other !== group && groupName(other.name).toLowerCase() === name.toLowerCase()) {
      throw new Problem(409, '此场景已有同名分组。');
    }
  }
  if (group) group.name = name;
  else groups.set(id, { id, name });
}

function editEntries({ groups, entries, removed }, change) {
  const { type, ids, pinned } = change;
  if (type === 'reorder') {
    parameter(Array.isArray(ids) && ids.length === 1 && typeof change.after === 'boolean');
    const id = guid(ids[0]), target = guid(change.targetId);
    parameter(id && target && id !== target);
    const entry = entries.get(id), anchor = entries.get(target);
    expected(entry && anchor && guid(entry.groupId) === guid(anchor.groupId) && !!entry.isPinned === !!anchor.isPinned);
    reorderPanelEntry(entries, id, target, change.after);
    return;
  }
  parameter(['remove', 'pin', 'move', 'add'].includes(type) && Array.isArray(ids) && ids.length);
  if (type === 'pin' || pinned !== undefined) parameter(typeof pinned === 'boolean');
  const target = guid(change.groupId);
  parameter(change.groupId == null || target);
  if (target) expected(groups.has(target));
  const seen = new Set();
  for (const value of ids) {
    const id = guid(value);
    parameter(id && !seen.has(id));
    seen.add(id);
    const entry = entries.get(id);
    expected(type === 'add' ? !entry : entry);
    if (type === 'remove') {
      removed.set(id, entry);
      entries.delete(id);
    }
    if (type === 'pin') entry.isPinned = pinned;
    if (type === 'add' || (type === 'move' && guid(entry.groupId) !== target)) {
      // 跨组加入时按选择顺序追加；同组入口和其他分组的手动顺序保持不变。
      // 同一份草稿中先移除再添加，也要保留来源页和未展示的入口扩展字段。
      const moved = entry ?? { actionId: id, ...removed.get(id), isPinned: pinned ?? false };
      moved.groupId = target;
      entries.delete(id);
      entries.set(id, moved);
    }
  }
}

function serialize({ root, groups, entries, legacy }) {
  // 网页没有各设备的显示列数。只清理失效坐标，新增成员由桌面端分配空位。
  function prune(layout, groupId) {
    for (const key of Object.keys(layout?.positions ?? {})) {
      const entry = entries.get(guid(key));
      if (!entry || guid(entry.groupId) !== groupId) delete layout.positions[key];
    }
  }
  prune(root.ungroupedLayout, null);
  for (const [id, group] of groups) prune(group.layout, id);
  root.groupDefinitions = [...groups.values()];
  root.groups = root.groupDefinitions.map((group) => group.name);
  root.entries = [...entries.values()];
  root[alias] = root.entries.map((entry) => {
    const group = groups.get(guid(entry.groupId));
    const compat = legacy.get(guid(entry.actionId)) ?? { actionId: entry.actionId };
    compat.isPinned = entry.isPinned ??= false;
    if (group) compat.group = entry.group = group.name;
    else {
      delete entry.groupId;
      delete entry.group;
      delete compat.group;
    }
    return compat;
  });
  const result = JSON.stringify(root);
  checkSize(result);
  return result;
}

export function editPanelData(raw, changes) {
  parameter(Array.isArray(changes) && changes.length && changes.length <= 128);
  const panel = readPanel(raw);
  let count = 0;
  for (const change of changes) {
    parameter(object(change));
    if (['createGroup', 'renameGroup', 'deleteGroup'].includes(change.type)) editGroup(panel, change);
    else {
      count += change.ids?.length ?? 0;
      parameter(count <= 3000);
      editEntries(panel, change);
    }
  }
  return serialize(panel);
}

// 跨面板移动沿用原入口及其旧版副本。浏览器只指定 ID，不能构造或覆盖入口属性。
export function transferPanelData(sourceRaw, targetRaw, { ids, groupId }) {
  parameter(Array.isArray(ids) && ids.length && ids.length <= 3000);
  const source = readPanel(sourceRaw);
  const target = readPanel(targetRaw);
  const group = guid(groupId);
  parameter(groupId == null || group);
  if (group) expected(target.groups.has(group));
  for (const value of ids) {
    const id = guid(value);
    parameter(id);
    const entry = source.entries.get(id);
    expected(entry && !target.entries.has(id));
    source.entries.delete(id);
    entry.groupId = group;
    target.entries.set(id, entry);
    if (source.legacy.has(id)) target.legacy.set(id, source.legacy.get(id));
  }
  return [serialize(source), serialize(target)];
}
