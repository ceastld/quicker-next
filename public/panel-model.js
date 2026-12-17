// 网页只持有面板的投影。编辑日志记录动作 ID 和分组 ID，不直接修改同步快照。
export function previewPanel(scene, changes) {
  const groups = new Map(scene.groups.map((group) => [group.id, group]));
  const entries = new Map(scene.entries.map((entry) => [entry.actionId, entry]));
  for (const change of changes) {
    const { type, groupId = null, name } = change;
    if (type === 'createGroup') groups.set(groupId, { id: groupId, name, markerColor: '' });
    else if (type === 'renameGroup') groups.set(groupId, { ...groups.get(groupId), name });
    else if (type === 'deleteGroup') {
      groups.delete(groupId);
      for (const [id, entry] of entries) if (entry.groupId === groupId) entries.set(id, { ...entry, groupId: null });
    } else {
      for (const id of change.ids) {
        const entry = entries.get(id);
        if (type === 'remove') entries.delete(id);
        else if (type === 'pin') entries.set(id, { ...entry, isPinned: change.pinned });
        else if (type === 'add') entries.set(id, { actionId: id, groupId, isPinned: false });
        else if (type === 'move' && groupId !== entry.groupId) {
          entries.delete(id);
          entries.set(id, { ...entry, groupId });
        }
      }
    }
  }
  return { ...scene, groups: [...groups.values()], entries: [...entries.values()] };
}

export function panelDelta(previous, next) {
  const changes = [];
  for (const [kind, key] of [['groups', 'id'], ['entries', 'actionId']]) {
    const before = new Map(previous[kind].map((item) => [item[key], item]));
    const after = new Map(next[kind].map((item) => [item[key], item]));
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const a = before.get(id);
      const b = after.get(id);
      if (!a || !b || a.name !== b.name || a.groupId !== b.groupId || !!a.isPinned !== !!b.isPinned) {
        changes.push({ kind, id, before: a, after: b });
      }
    }
  }
  return changes;
}

export function panelSections(scene, actions, query) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const sections = new Map([...scene.groups, { id: null, name: '' }]
    .map((group) => [group.id, { ...group, entries: [] }]));
  for (const entry of scene.entries) {
    const item = actions.get(entry.actionId);
    const group = sections.get(entry.groupId) ?? sections.get(null);
    if (terms.length) {
      const text = [item?.title, group.name, item?.description, entry.actionId, ...(item?.tags ?? [])].join(' ').toLowerCase();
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
