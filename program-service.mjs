import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { catalogResponse, outdated, refresh, requireItem } from './cache.mjs';
import { field, guid, itemSummary, parseObject, Problem, SyncStopped, text } from './quicker.mjs';
import { programChanges } from './program-changes.mjs';

const pending = new WeakMap();
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !JSON.isRawJSON(v);
const digest = (s) => createHash('sha256').update(s).digest('base64url');
const invalid = () => new Problem(422, '正文格式无效或包含重复字段。');
const locked = () => new Problem(422, '不能更改身份、共享来源、保护设置或程序类型。');
const uncertain = () => new Problem(502, '无法确认正文保存结果，请刷新后核对云端版本。');
const editable = {
  1: ['presentation', 'operationpayload', 'settings', 'options', 'association'],
  2: ['name', 'icon', 'description', 'summaryexpression', 'variables', 'steps', 'subprograms'],
};

function key(obj, name) {
  const keys = Object.keys(obj).filter((k) => k.toLowerCase() === name.toLowerCase());
  if (keys.length > 1) throw invalid();
  return keys[0] ?? name;
}

// Sync V5 的 JSON 可能含超出 JS 安全整数范围的数字，保留数字原文。
function parse(raw) {
  const root = parseObject(raw, true);
  if (!object(root)) throw invalid();
  // JSON.parse 对重名键只保留最后一个。比较源键数，避免保存时静默丢字段。
  let fields = 0;
  const stack = [[root, 0]];
  while (stack.length) {
    const [v, depth] = stack.pop();
    if (!object(v) && !Array.isArray(v)) continue;
    if (depth > 64) throw invalid();
    if (!Array.isArray(v)) fields += Object.keys(v).length;
    for (const value of Object.values(v)) stack.push([value, depth + 1]);
  }
  let count = 0;
  for (const token of raw.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g)) if (token[1]) count++;
  if (count !== fields) throw invalid();
  return root;
}

function changedKeys(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  if (new Set([...keys].map((k) => k.toLowerCase())).size !== keys.size) throw invalid();
  return [...keys].filter((k) => !equal(before[k], after[k]));
}

function stamp(target) {
  const k = key(target, 'lastEditTimeUtc');
  const prior = target[k] == null ? 0 : Date.parse(target[k]);
  if (!Number.isFinite(prior) || prior >= 253402300799999) throw invalid();
  target[k] = new Date(Math.max(Date.now(), prior + 1)).toISOString();
}

// 撤销可能恢复上一次保存前的时间戳。此字段由服务端维护，不能从历史记录回写。
function keepVersion(before, after) {
  const k = key(before, 'lastEditTimeUtc');
  delete after[key(after, 'lastEditTimeUtc')];
  if (Object.hasOwn(before, k)) after[k] = before[k];
}

function program(before, after) {
  for (const name of ['steps', 'variables', 'subPrograms']) {
    const old = before[key(before, name)];
    const list = after[key(after, name)];
    if ((Array.isArray(old) || list != null) && (!Array.isArray(list) || !list.every(object))) throw invalid();
  }
  const old = field(before, 'subPrograms') ?? [];
  const next = field(after, 'subPrograms') ?? [];
  if (!Array.isArray(old) || old.length !== next.length) throw locked();
  for (const [i, child] of next.entries()) {
    const previous = old[i];
    if (!object(previous)) throw invalid();
    keepVersion(previous, child);
    if (equal(previous, child)) continue;
    if (field(previous, 'isProtected') || field(previous, 'useServerVersion')
      || field(previous, 'useSource') || field(previous, 'templateId')
      || changedKeys(previous, child).some((k) => !editable[2].includes(k.toLowerCase()))) throw locked();
    program(previous, child);
    stamp(child);
  }
}

export function prepareProgram(item, source, content, { allowUnchanged = false } = {}) {
  if (typeof content !== 'string' || Buffer.byteLength(content) > 2_000_000) throw invalid();
  if (!item.sync) throw outdated();
  const before = parse(source);
  const after = parse(content);
  const metadata = parse(item.sync.ItemMetadata);
  const action = item.type === 1;
  if (action) {
    const metaKey = key(before, 'metadata');
    const meta = before[metaKey];
    if (object(meta)) {
      if (!Object.hasOwn(after, metaKey)) after[metaKey] = {};
      if (!object(after[metaKey])) throw invalid();
      keepVersion(meta, after[metaKey]);
    }
  } else keepVersion(before, after);
  const changes = changedKeys(before, after);
  if (!changes.length && !allowUnchanged) throw new Problem(422, '正文与云端相同，无需保存。');
  if (guid(field(before, 'id')) !== item.id || item.templateId || field(before, 'useSource')
      || field(before, 'isProtected') || field(before, 'useServerVersion') || field(before, 'isBuiltIn')
      || field(before, 'isSystemAction') || field(metadata, 'isBuiltIn')
      || changes.some((k) => !editable[item.type].includes(k.toLowerCase()))) throw locked();
  if (action) {
    const kind = text(field(before, 'operationType'));
    if (!kind || /^(?:quicker\.)?builtin(?:[.:]|$)/i.test(kind)) throw locked();
    for (const name of ['presentation', 'options', 'settings', 'association', 'metadata']) {
      const v = field(after, name);
      if ((v != null || object(field(before, name))) && !object(v)) throw invalid();
    }
    const a = field(before, 'operationPayload');
    const b = field(after, 'operationPayload');
    if (object(a) && object(b)) {
      if (!equal(a[key(a, 'payloadType')], b[key(b, 'payloadType')])) throw locked();
      program(a, b);
    } else if (!equal(a, b)) throw invalid();
    if (changes.length) stamp(after[key(after, 'metadata')] ??= {});
  } else {
    program(before, after);
    if (changes.length) stamp(after);
  }
  const from = action ? field(before, 'presentation') ?? {} : before;
  const to = action ? field(after, 'presentation') ?? {} : after;
  const name = action ? 'title' : 'name';
  let metadataChanged = false;
  for (const attr of [name, 'description', 'icon']) {
    const val = to[key(to, attr)];
    if (equal(val, field(from, attr))) continue;
    if (attr === name ? !text(val) || val.length > 400 : val != null && typeof val !== 'string') throw invalid();
    metadata[key(metadata, attr === name ? 'title' : attr)] = val ?? null;
    metadataChanged = true;
  }
  const raw = changes.length ? JSON.stringify(after) : source;
  const title = text(field(to, name)) || item.title;
  return {
    raw, metadata: metadataChanged ? JSON.stringify(metadata) : item.sync.ItemMetadata,
    preview: { title, previousTitle: item.title, revision: item.revision, changes, bytes: Buffer.byteLength(raw),
      previousBytes: Buffer.byteLength(source), ...programChanges(before, after, action) },
  };
}

export async function programCommand(client, session, command, input) {
  if (command === 'prepare') {
    pending.delete(session);
    const { key, etag, content } = input;
    if (!etag || typeof etag !== 'string' || typeof key !== 'string') throw outdated();
    if (typeof content !== 'string' || Buffer.byteLength(content) > 2_000_000) throw invalid();
    const old = requireItem(session, key, etag);
    if (![1, 2].includes(old.type)) throw locked();
    await refresh(client, session, { full: !Object.hasOwn(old, 'sync') });
    const item = requireItem(session, key, etag);
    if (!item.sync || !session.catalog.baseline || !session.catalog.generation) {
      throw new Problem(409, '条目同步信息不完整，请重新拉取云端目录。');
    }
    const source = await client.readItem(session, item);
    const { raw, metadata, preview } = prepareProgram(item, source, content);
    const ticket = randomUUID();
    const expires = Date.now() + 180000;
    pending.set(session, { key, etag, ticket, expires, source: digest(source), raw, metadata });
    return { key, ticket, expires, preview };
  }

  const draft = pending.get(session);
  if (command !== 'apply' || !draft || input.confirmed !== true
      || draft.ticket !== input.ticket || draft.expires <= Date.now()) {
    throw new Problem(409, '保存预览已过期，请重新确认。');
  }
  pending.delete(session);
  await refresh(client, session);
  const item = requireItem(session, draft.key, draft.etag);
  if (digest(await client.readItem(session, item)) !== draft.source || draft.expires <= Date.now()) throw outdated();
  const [{ row, content }] = await saveAndVerify(client, session, [{ item, raw: draft.raw, metadata: draft.metadata }]);
  return { catalog: catalogResponse(session.catalog, input.version), entry: { ...itemSummary(row), etag: row.etag }, content };
}

// HTTP 自动化和交互式保存共用回读校验。批次中每一项都要能对应到本次写入回执。
export async function saveAndVerify(client, session, changes) {
  const generation = session.catalog.generation;
  const receipts = changes.length === 1 ? await client.saveProgram(session, changes[0])
    : await client.savePrograms(session, changes);
  try {
    await refresh(client, session);
    const current = (item) => session.catalog.items.get(item.type + ':' + item.id);
    if (changes.some(({ item }) => current(item)?.etag === item.etag)) await refresh(client, session, { full: true });
    const verified = [];
    for (const [i, { item, raw }] of changes.entries()) {
      const row = current(item);
      if (!row || generation !== session.catalog.generation || row.id !== receipts[i].id
          || row.revision !== receipts[i].revision || row.revision <= item.revision) throw uncertain();
      const content = await client.readItem(session, row);
      if (content !== raw && !equal(parse(content), parse(raw))) throw uncertain();
      verified.push({ row, content });
    }
    return verified;
  } catch (error) {
    if (error.status === 401 || error instanceof SyncStopped) throw error;
    throw uncertain();
  }
}
