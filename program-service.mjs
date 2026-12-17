import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { catalogResponse, outdated, refresh, requireItem } from './cache.mjs';
import { assertNewActionId, field, guid, itemSummary, parseObject, Problem, SyncStopped, text } from './quicker.mjs';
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

const newOnly = () => new Problem(422, '仅支持将新建的组合动作保存到账号。');
const creationUncertain = () => new Problem(502, '无法确认动作是否已创建，请刷新目录并按动作 ID 核对。');

// 新文档没有可供比对的源正文，只允许设计器新建模板及其可编辑字段。来源、分享和保护信息均不接收。
function prepareCreation(content) {
  if (typeof content !== 'string' || Buffer.byteLength(content) > 2_000_000) throw invalid();
  const action = parse(content);
  function only(value, fields) {
    if (!object(value) || Object.keys(value).some((k) => !fields.includes(k))) throw newOnly();
  }
  only(action, ['id', 'operationType', 'presentation', 'operationPayload', 'options', 'settings']);
  const { id, operationType, presentation, operationPayload: payload, options, settings } = action;
  if (operationType !== 'xAction' || payload?.payloadType !== 'xAction') throw newOnly();
  only(presentation, ['title', 'description', 'icon']);
  const { title, description, icon } = presentation;
  if (!text(title) || title.length > 400 || (description != null && (typeof description !== 'string' || description.length > 20_000))
      || (icon != null && (typeof icon !== 'string' || icon.length > 512_000))) throw invalid();
  if (options !== undefined) only(options, ['doNotClosePanel', 'allowScrollTrigger', 'enableEvaluateVariable',
    'minQuickerVersion', 'contextMenuData']);
  if (settings !== undefined) only(settings, ['skipWhenStopRunningActions', 'skipCheckUpdate', 'autoUpdate', 'keepInfoWhenUpdate']);
  only(payload, ['payloadType', 'limitSingleInstance', 'summaryExpression', 'variables', 'steps', 'subPrograms']);
  let count = 0;
  function steps(list) {
    if (!Array.isArray(list)) throw invalid();
    for (const step of list) {
      if (!object(step) || !text(step[key(step, 'stepRunnerKey')])) throw invalid();
      count++;
      for (const name of ['ifSteps', 'elseSteps']) {
        const branch = step[key(step, name)];
        if (branch !== undefined) steps(branch);
      }
    }
  }
  function scope(value) {
    if (!Array.isArray(value.variables) || !value.variables.every(object) || !Array.isArray(value.subPrograms)) throw invalid();
    steps(value.steps);
    for (const child of value.subPrograms) {
      only(child, ['id', 'name', 'icon', 'description', 'summaryExpression', 'variables', 'steps', 'subPrograms']);
      scope(child);
    }
  }
  scope(payload);
  const changes = Object.keys(action).filter((name) => !['id', 'operationType'].includes(name));
  const now = new Date().toISOString();
  action.metadata = { createTimeUtc: now, lastEditTimeUtc: now };
  const raw = JSON.stringify(action), bytes = Buffer.byteLength(raw);
  if (bytes > 2_000_000) throw invalid();
  const metadata = JSON.stringify({ title, icon: icon ?? undefined, description: description ?? undefined, tags: [] });
  return {
    id, raw, metadata,
    preview: { create: true, id, title: title.trim(), previousTitle: '', revision: 0, bytes, previousBytes: 0, changes,
      details: [{ kind: 'steps', scope: '', before: 0, after: count }], omitted: 0 },
  };
}

async function createAndVerify(client, session, draft) {
  const { generation, id, key, raw, metadata } = draft;
  if (session.catalog.generation !== generation || draft.expires <= Date.now()) throw outdated();
  assertNewActionId(session.catalog, id);
  let receipt;
  try {
    receipt = await client.createAction(session, { id, raw, metadata });
  } catch (error) {
    if (error.status !== 502 || error instanceof SyncStopped) throw error;
    // 回执丢失时只检查刚提交的同一 ID，不更换 ID，不重放上传。
  }
  try {
    await refresh(client, session);
    if (session.catalog.generation === generation && !session.catalog.items.has(key)) {
      await refresh(client, session, { full: true });
    }
    const row = session.catalog.items.get(key);
    if (session.catalog.generation !== generation || row?.type !== 1 || row.id !== id || !row.sync
        || row.revision <= 0 || row.templateId || row.title !== draft.title
        || (receipt && (receipt.id !== id || receipt.revision !== row.revision))) throw creationUncertain();
    const content = await client.readItem(session, row);
    if (content !== raw && !equal(parse(content), parse(raw))) throw creationUncertain();
    return { row, content };
  } catch (error) {
    // 包括收到成功回执但暂时查不到正文的情况。核验失败后同一草稿不得再次发起首写。
    if (session.catalog?.generation === generation) {
      session.catalog.reservedIds?.add(id);
      session.cacheDirty = true;
    }
    if (error.status === 401 || error instanceof SyncStopped) throw error;
    throw creationUncertain();
  }
}

export async function programCommand(client, session, command, input) {
  if (command === 'prepare') {
    pending.delete(session);
    if (input.create === true) {
      if ('key' in input || 'etag' in input) throw newOnly();
      const { id, raw, metadata, preview } = prepareCreation(input.content);
      const previous = session.catalog?.generation;
      await refresh(client, session, { full: !(session.catalog?.reservedIds instanceof Set) });
      const generation = session.catalog.generation;
      if (previous && previous !== generation) throw outdated();
      assertNewActionId(session.catalog, id);
      const ticket = randomUUID(), expires = Date.now() + 180000, key = '1:' + id;
      pending.set(session, { create: true, generation, id, key, title: preview.title, ticket, expires, raw, metadata });
      return { key, ticket, expires, preview };
    }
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
  if (draft.create) {
    const { row, content } = await createAndVerify(client, session, draft);
    return { catalog: catalogResponse(session.catalog, input.version), entry: { ...itemSummary(row), etag: row.etag }, content };
  }
  const item = requireItem(session, draft.key, draft.etag);
  if (digest(await client.readItem(session, item)) !== draft.source || draft.expires <= Date.now()) throw outdated();
  const [{ row, content }] = await saveAndVerify(client, session, [{ item, raw: draft.raw, metadata: draft.metadata }]);
  return { catalog: catalogResponse(session.catalog, input.version), entry: { ...itemSummary(row), etag: row.etag }, content };
}

// 仅在首发回执和分发正文已核对后调用。普通编辑仍禁止变更身份和分享绑定。
export function prepareShareBinding(item, source, id, revision, shareTimeUtc) {
  if (item.type !== 1 || !guid(id) || !Number.isSafeInteger(revision) || revision < 1) throw invalid();
  prepareProgram(item, source, source, { allowUnchanged: true });
  const value = parse(source);
  const k = key(value, 'sharedActionInfo');
  if (value[k] != null) throw locked();
  value[k] = { format: 2, sharedActionId: id, sharedActionRevision: revision, shareTimeUtc };
  return { item, raw: JSON.stringify(value), metadata: item.sync.ItemMetadata };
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
