// 客户端和服务端共用插入规则，服务端在调用前校验两个入口的分组及置顶状态。
export function reorderPanelEntry(entries, id, targetId, after) {
  const moving = entries.get(id);
  const original = [...entries];
  entries.clear();
  for (const [key, entry] of original) {
    if (key === id) continue;
    if (key === targetId && !after) entries.set(id, moving);
    entries.set(key, entry);
    if (key === targetId && after) entries.set(id, moving);
  }
}

// 网页只持有面板的投影。编辑日志记录动作 ID 和分组 ID，不直接修改同步快照。
export function previewPanel(scene, changes) {
  const groups = new Map(scene.groups.map((group) => [group.id, group]));
  const entries = new Map(scene.entries.map((entry) => [entry.actionId, entry]));
  for (const change of changes) {
    const { type, groupId = null, name } = change;
    if (type === 'createGroup') groups.set(groupId, { id: groupId, name, markerColor: '' });
    else if (type === 'renameGroup') groups.set(groupId, { ...groups.get(groupId), name });
    else if (type === 'reorder') reorderPanelEntry(entries, change.ids[0], change.targetId, change.after);
    else if (type === 'deleteGroup') {
      groups.delete(groupId);
      for (const [id, entry] of entries) if (entry.groupId === groupId) entries.set(id, { ...entry, groupId: null });
    } else {
      for (const id of change.ids) {
        const entry = entries.get(id);
        if (type === 'remove') entries.delete(id);
        else if (type === 'pin') entries.set(id, { ...entry, isPinned: change.pinned });
        else if (type === 'add') entries.set(id, { actionId: id, groupId, isPinned: false });
        else if (type === 'move' && groupId !== (entry.groupId ?? null)) {
          entries.delete(id);
          entries.set(id, { ...entry, groupId });
        }
      }
    }
  }
  return { ...scene, groups: [...groups.values()], entries: [...entries.values()] };
}

// 只比较两边都在同一组、同一置顶区的入口。新增、移出或跨组不会让后续动作都显示为改动。
function positions(entries, stable) {
  const counts = new Map();
  const result = new Map();
  for (const { actionId, groupId, isPinned } of entries) {
    if (!stable.has(actionId)) continue;
    const key = (groupId ?? '') + (isPinned ? '+' : '-');
    const index = (counts.get(key) ?? 0) + 1;
    result.set(actionId, index);
    counts.set(key, index);
  }
  return result;
}

export function panelDelta(previous, next) {
  const changes = [];
  for (const [kind, key] of [['groups', 'id'], ['entries', 'actionId']]) {
    const before = new Map(previous[kind].map((item) => [item[key], item]));
    const after = new Map(next[kind].map((item) => [item[key], item]));
    const stable = new Set();
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const a = before.get(id);
      const b = after.get(id);
      if (!a || !b || a.name !== b.name || (a.groupId ?? null) !== (b.groupId ?? null) || !!a.isPinned !== !!b.isPinned) {
        changes.push({ kind, id, before: a, after: b });
      } else if (kind === 'entries') stable.add(id);
    }
    if (stable.size > 1) {
      const from = positions(previous.entries, stable);
      const to = positions(next.entries, stable);
      for (const id of stable) {
        if (from.get(id) !== to.get(id)) changes.push({ kind, id, before: before.get(id), after: after.get(id),
          order: [from.get(id), to.get(id)] });
      }
    }
  }
  return changes;
}

// 动作可出现在多个场景。始终在各面板草稿上建立索引，同名动作按 ID 区分。
export function panelLocations(scenes) {
  const index = new Map();
  for (const scene of scenes) {
    if (scene.library) continue;
    const groups = new Map(scene.groups.map((group) => [group.id, group]));
    for (const entry of scene.entries) {
      const id = entry.actionId.toLowerCase();
      if (!index.has(id)) index.set(id, []);
      index.get(id).push({ scene, group: groups.get(entry.groupId), entry });
    }
  }
  return index;
}

export function transferPreview(source, target, ids, groupId) {
  const from = new Map(source.entries.map((entry) => [entry.actionId, entry]));
  const used = new Set(target.entries.map((entry) => entry.actionId));
  if (!ids.length || source.exe === target.exe || (groupId != null && !target.groups.some((g) => g.id === groupId))) return;
  const entries = target.entries.slice();
  for (const id of ids) {
    if (!from.has(id) || used.has(id)) return;
    entries.push({ ...from.get(id), groupId });
    from.delete(id);
  }
  return [{ ...source, entries: [...from.values()] }, { ...target, entries }];
}

export function panelSections(scene, actions, query, locations) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const sections = new Map([...scene.groups, { id: null, name: '' }]
    .map((group) => [group.id, { ...group, entries: [] }]));
  for (const entry of scene.entries) {
    const item = actions.get(entry.actionId);
    const group = sections.get(entry.groupId) ?? sections.get(null);
    if (terms.length) {
      const paths = scene.library && locations?.get(entry.actionId)?.map(({ scene, group }) => [scene.name, scene.exe, group?.name].join(' '));
      const text = [item?.title, group.name, item?.description, entry.actionId, ...(item?.tags ?? []), ...(paths || [])].join(' ').toLowerCase();
      if (!terms.every((term) => text.includes(term))) continue;
    }
    group.entries.push(entry);
  }
  return [...sections.values()].filter((group) => group.entries.length || !terms.length)
    .map((group) => ({ ...group, entries: group.entries.sort((a, b) => Number(!!b.isPinned) - Number(!!a.isPinned)) }));
}

export function togglePanelSelection(selected, ids, range) {
  const next = new Set(selected);
  const remove = !range && ids.every((id) => next.has(id));
  for (const id of ids) {
    if (remove) next.delete(id);
    else next.add(id);
  }
  return next;
}

export function selectPanelRange(selected, visible, anchor, id) {
  const start = visible.indexOf(anchor);
  const end = visible.indexOf(id);
  if (start < 0 || end < 0) return togglePanelSelection(selected, [id]);
  return togglePanelSelection(selected, visible.slice(Math.min(start, end), Math.max(start, end) + 1), true);
}
