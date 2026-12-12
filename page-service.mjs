import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { catalogResponse, outdated, refresh, requireItem } from './cache.mjs';
import { guid, itemSummary, parseObject, Problem, SyncStopped } from './quicker.mjs';

const pending = new WeakMap();
const zero = '00000000-0000-0000-0000-000000000000';
const invalid = () => new Problem(422, '动作页位置或排列方式无效，请在桌面端检查后重试。');
const uncertain = () => new Problem(502, '无法确认动作页是否已保存，请刷新目录核对后再操作。');

function slot(value) {
  if (value == null || value === '' || value === zero) return null;
  const id = guid(value);
  if (!id) throw invalid();
  return id;
}

function positions(values) {
  if (!Array.isArray(values) || values.length > 10000) throw invalid();
  return values.map(slot);
}

// 后续只写入现有字段名。大小写重复、两种排列字段并存时不猜测优先级。
function layout(raw) {
  const root = parseObject(raw, true);
  if (!root || JSON.isRawJSON(root)) throw invalid();
  function key(...names) {
    const keys = Object.keys(root).filter((name) => names.includes(name.toLowerCase()));
    if (keys.length > 1) throw invalid();
    return keys[0];
  }
  for (const name of ['aliasofprofile', 'aliasofpageid']) {
    const alias = key(name);
    if (alias && slot(root[alias])) throw new Problem(422, '请转到被引用的动作页进行编辑。');
  }
  const records = key('actionrecords') ?? 'ActionRecords';
  const arrange = key('actionarrangetype', 'arrangetype') ?? 'ActionArrangeType';
  const original = root[records] ?? [];
  const values = positions(original);
  const mode = root[arrange];
  const type = typeof mode === 'string' ? mode.toLowerCase() : mode == null ? '0' : mode.rawJSON;
  if (typeof mode === 'string' ? !['positioned', 'followed'].includes(type)
    : mode != null && (!JSON.isRawJSON(mode) || !['0', '1'].includes(type))) throw invalid();
  const positioned = type === '0' || type === 'positioned';
  return { root, records, arrange, original, positioned, slots: positioned ? values : values.filter(Boolean) };
}

function page(session, key, etag) {
  if (typeof key !== 'string' || typeof etag !== 'string' || !etag) throw outdated();
  const item = requireItem(session, key, etag);
  if (item.type !== 11 || !guid(item.id) || key !== '11:' + item.id || !Number.isSafeInteger(item.revision)
      || item.revision <= 0) throw outdated();
  return item;
}

async function plan(client, session, request) {
  const { key, etag, slots, positioned } = request;
  const original = page(session, key, etag);
  await refresh(client, session, { full: !Object.hasOwn(original, 'sync') });
  const item = page(session, key, etag);
  if (!item.sync || !session.catalog.generation || !session.catalog.baseline) {
    throw new Problem(409, '动作页同步信息不完整，请重新拉取云端目录。');
  }
  const source = await client.readItem(session, item);
  const before = layout(source);
  const fingerprint = createHash('sha256').update(source).digest('base64url');
  if (request.fingerprint && request.fingerprint !== fingerprint) throw outdated();

  // 未同步的动作可移动或移除，不可用同一个未知 ID 增加新的引用。
  const available = new Map();
  for (const id of before.slots) if (id) available.set(id, (available.get(id) ?? 0) + 1);
  for (const id of slots) {
    if (!id || session.catalog.items.has('1:' + id)) continue;
    if (!available.get(id)) throw outdated();
    available.set(id, available.get(id) - 1);
  }
  const changes = [];
  for (let index = 0; index < Math.max(slots.length, before.slots.length); index++) {
    const from = before.slots[index] ?? null;
    const to = slots[index] ?? null;
    if (from !== to) changes.push({ index, from, to });
  }
  const { root, records, arrange } = before;
  if (before.positioned !== positioned) {
    root[arrange] = typeof root[arrange] === 'string' ? (positioned ? 'Positioned' : 'Followed') : (positioned ? 0 : 1);
  } else if (!changes.length) throw new Problem(422, '动作位置和排列方式与云端相同。');

  const empty = before.original.includes(zero) ? zero : null;
  root[records] = slots.map((id, i) => i < before.original.length && slot(before.original[i]) === id
    ? before.original[i] : id ?? empty);
  const preview = { changes, wasPositioned: before.positioned, positioned,
    before: before.slots.filter(Boolean).length, after: slots.filter(Boolean).length };
  return { item, raw: JSON.stringify(root), fingerprint, preview };
}

export async function pageCommand(client, session, command, input) {
  if (command === 'prepare') {
    pending.delete(session);
    const { key, etag, positioned } = input;
    if (typeof positioned !== 'boolean') throw invalid();
    const slots = positions(input.slots);
    const request = { key, etag, positioned, slots: positioned ? slots : slots.filter(Boolean) };
    const { preview, fingerprint } = await plan(client, session, request);
    const ticket = randomUUID();
    pending.set(session, { ...request, fingerprint, ticket, expires: Date.now() + 180000 });
    return { ticket, preview };
  }
  const draft = pending.get(session);
  if (command !== 'apply' || input.confirmed !== true || !draft || draft.ticket !== input.ticket
      || draft.expires <= Date.now()) throw new Problem(409, '动作页预览已过期，请重新确认。');
  pending.delete(session);
  const { item, raw } = await plan(client, session, draft);
  const generation = session.catalog.generation;
  const receipts = await client.savePlacements(session, [{ item, raw }]);
  try {
    await refresh(client, session);
    const current = () => session.catalog.items.get(draft.key);
    if (current()?.etag === item.etag) await refresh(client, session, { full: true });
    const row = current();
    if (session.catalog.generation !== generation || !row || row.type !== 11 || row.id !== item.id
        || receipts.length !== 1 || row.id !== receipts[0].id || row.revision !== receipts[0].revision
        || row.revision <= item.revision) throw uncertain();
    const stored = await client.readItem(session, row);
    if (stored !== raw && !isDeepStrictEqual(parseObject(stored, true), parseObject(raw, true))) throw uncertain();
    return { catalog: catalogResponse(session.catalog, input.version), entry: { ...itemSummary(row), etag: row.etag } };
  } catch (error) {
    if (error.status === 401 || error instanceof SyncStopped) throw error;
    throw uncertain();
  }
}
