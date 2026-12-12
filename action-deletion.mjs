import { createHash } from 'node:crypto';
import { actionNameKey, actionNameReferences, field, guid, parseObject, Problem,
  referenceIds, settingReferenceData, text } from './quicker.mjs';
import { editPanelData } from './panel-operations.mjs';
import { matchesPanel } from './scenes.mjs';

const unreadable = '无法核实此条目的动作引用，请在 Quicker 桌面端检查。';
const dependency = '此条目仍引用所选动作，请先解除引用。';
const uncertain = '此条目动态指定要运行的动作，无法确认引用。';
const placement = '无法安全清理此处的动作入口，请在 Quicker 桌面端检查。';
const metadata = '同步信息不完整，请重新拉取云端目录。';
const empty = '00000000-0000-0000-0000-000000000000';
const writable = (item) => item.sync && Number.isSafeInteger(item.revision) && item.revision > 0;
const title = (item) => text(item.title, 400) || item.id;

function indexKey(index, key, id) {
  if (!key) return;
  if (!index.has(key)) index.set(key, new Set());
  index.get(key).add(id);
}

function isBuiltin(item, root) {
  const meta = parseObject(item.sync?.ItemMetadata);
  return [item, root, field(root, 'metadata'), meta, field(meta, 'extraProperties')].some((node) =>
    ['isBuiltin', 'isSystemAction', 'isBuiltinAction', 'isSystem', 'isReadOnly'].some((key) => field(node, key)))
    || /^(?:quicker\.)?builtin(?:[.:]|$)/i.test(text(field(root, 'operationType')));
}

function indexTarget(item, root, aliases, names) {
  if (!root || Object.keys(root).filter((key) => /^id$/i.test(key)).length !== 1
      || guid(field(root, 'id')) !== item.id || !text(field(root, 'operationType')) || isBuiltin(item, root)) {
    throw new Problem(422, '无法确认这是可删除的个人动作，内置或缺少正文的动作不能删除。');
  }
  // 与 OperationActionRefScanner 一致，动作库来源、自己发布的 ID 和名称也可以作为调用目标。
  const source = field(root, 'sourceReference');
  const legacy = field(root, 'sourceActionInfo');
  const shared = field(root, 'sharedActionInfo');
  for (const key of [item.id, item.templateId, item.sync.TemplateId, field(source, 'id'),
    field(legacy, 'id'), field(shared, 'sharedActionId')]) {
    indexKey(aliases, guid(key), item.id);
  }
  indexKey(names, actionNameKey(field(field(root, 'presentation'), 'title')), item.id);
  indexKey(names, actionNameKey(item.title), item.id);
}

function addMatches(hits, index, keys) {
  for (const key of keys) {
    for (const id of index.get(key) ?? []) hits.add(id);
  }
}

// 桌面端 RemoveActionFromPageCore 在两种排列下都清空槽位，保留其余索引与空位。
function cleanPage(raw, actionIds) {
  const root = parseObject(raw, true);
  if (!root) return null;
  const fields = Object.keys(root).filter((name) => name.toLowerCase() === 'actionrecords');
  const records = root[fields[0]];
  if (fields.length !== 1 || !Array.isArray(records)) return null;
  const ids = new Set();
  let slots = 0;
  for (const [index, value] of records.entries()) {
    if (value === null || value === empty) continue;
    const id = guid(value);
    if (!id) return null;
    if (!actionIds.has(id)) continue;
    ids.add(id);
    records[index] = null;
    slots++;
  }
  return slots ? { ids: [...ids], slots, raw: JSON.stringify(root) } : null;
}

function cleanPanel(item, root, raw, actionIds) {
  if (!matchesPanel(item, root)) return null;
  const entries = field(root, 'entries') ?? field(root, 'CSkYkHa6XKc');
  if (!Array.isArray(entries)) return null;
  const ids = entries.map((entry) => guid(field(entry, 'actionId'))).filter((id) => actionIds.has(id));
  if (!ids.length) return null;
  try {
    return { ids, sceneExe: text(field(root, 'sceneExe')), raw: editPanelData(raw, [{ type: 'remove', ids }]) };
  } catch (error) {
    if (error instanceof Problem) return null;
    throw error;
  }
}

// 批量读取缺失正文。设置只通过不缓存正文的专用通道检查，绝不带入预览。
async function visitRows(client, session, rows, settings, visit) {
  const missing = [];
  for (const item of rows) {
    if (item.data) visit(item, item.data);
    else if (item.path) missing.push(item);
    else visit(item, null);
  }
  for (let i = 0; i < missing.length; i += 20) {
    const batch = missing.slice(i, i + 20);
    const contents = settings ? await client.loadReferences(session, batch) : await client.loadContents(session, batch);
    batch.forEach((item, n) => visit(item, contents[n]));
  }
}

export async function planActionDeletion(client, session, ids) {
  const { items, panels, referenceIndex } = session.catalog ?? {};
  if (!(items instanceof Map) || !(panels instanceof Map) || !(referenceIndex instanceof Map)) {
    throw new Problem(409, metadata);
  }
  const requested = new Set(Array.isArray(ids) ? ids.map(guid) : []);
  if (!requested.size || requested.has(null) || requested.size !== ids.length) {
    throw new Problem(400, '请选择要删除的动作。');
  }
  const targets = [...requested].map((id) => {
    const item = items.get('1:' + id);
    if (item?.id !== id || item.type !== 1 || !writable(item)) throw new Problem(409, metadata);
    return item;
  });
  const aliases = new Map();
  const names = new Map();
  const targetHashes = new Map();
  await visitRows(client, session, targets, false, (item, raw) => {
    indexTarget(item, parseObject(raw), aliases, names);
    targetHashes.set(item.id, createHash('sha256').update(raw).digest('base64url'));
  });

  const writes = [];
  const preview = {
    targets: targets.map((item) => ({ id: item.id, title: title(item) })),
    panels: [], pages: [], blockers: [],
  };
  function block(item, reason, hits = []) {
    const label = item.type === 12 || item.type === 13 ? item.id : title(item);
    preview.blockers.push({ id: item.id, type: item.type, title: label, ids: [...hits], reason });
  }
  function inspect(item, raw) {
    if (item.references === null) return block(item, unreadable);
    const root = parseObject(raw);
    if (!root) return block(item, unreadable);
    const hits = new Set();
    // 即使没有 ReferencedItems，正文中也可能存在直接或嵌套的动作 ID。
    addMatches(hits, aliases, referenceIds(raw.includes('\\u') ? JSON.stringify(root) : raw));
    const outside = new Set();
    addMatches(outside, aliases, item.references ?? []);
    if (item.sync?.ReferencedItems) addMatches(outside, aliases, referenceIds(item.sync.ReferencedItems));
    if (item.type !== 11 && item.type !== 14) {
      for (const id of outside) hits.add(id);
      const { nameHashes, dynamic } = actionNameReferences(root, raw);
      addMatches(hits, names, nameHashes);
      if (hits.size) block(item, dependency, hits);
      else if (dynamic) block(item, uncertain);
      return;
    }
    if (outside.size) return block(item, dependency, outside);
    if (!hits.size) return;
    if (!writable(item)) return block(item, metadata, hits);
    const patch = item.type === 11 ? cleanPage(raw, requested) : cleanPanel(item, root, raw, requested);
    if (!patch || referenceIds(patch.raw).some((id) => aliases.has(id))) return block(item, placement, hits);
    const { raw: next, ...summary } = patch;
    if (item.type === 11) preview.pages.push({ id: item.id, title: title(item), ...summary });
    else preview.panels.push({ id: item.id, ...summary });
    writes.push({ item, raw: next });
  }
  function checkSetting(item, index) {
    if (!Array.isArray(index?.references) || !Array.isArray(index.nameHashes)) return block(item, unreadable);
    const hits = new Set();
    addMatches(hits, aliases, index.references);
    addMatches(hits, names, index.nameHashes);
    if (hits.size) block(item, dependency, hits);
    else if (index.dynamic) block(item, uncertain);
  }
  const settings = [];
  for (const row of referenceIndex.values()) {
    if (row.references === null) settings.push(row);
    else checkSetting(row, row);
  }
  await visitRows(client, session, settings, true, (item, raw) => {
    checkSetting(item, settingReferenceData(raw, item.extraReferences));
  });
  const remaining = [...items.values()].filter((item) => item.type !== 1 || !requested.has(item.id));
  await visitRows(client, session, remaining.concat([...panels.values()]), false, inspect);
  return { targets, targetHashes, writes: preview.blockers.length ? [] : writes, preview };
}
