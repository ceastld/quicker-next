import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { catalogResponse, outdated, refresh, requireItem } from './cache.mjs';
import { guid, parseObject, Problem, SyncStopped } from './quicker.mjs';
import { planActionDeletion } from './action-deletion.mjs';

const pending = new WeakMap();
const invalid = () => new Problem(422, '请选择 1 至 50 个有效的云端动作。');
const changed = () => new Problem(409, '动作或关联位置已变化，请刷新后重新预览。');
const missing = () => new Problem(409, '删除预览已过期，请重新核对。');
function validate(session, selection) {
  if (!Array.isArray(selection) || !selection.length || selection.length > 50) throw invalid();
  const ids = new Set();
  for (const item of selection) {
    const id = guid(item?.id);
    if (!id || ids.has(id) || typeof item.etag !== 'string' || !item.etag) throw invalid();
    requireItem(session, '1:' + id, item.etag);
    ids.add(id);
  }
  return [...ids];
}

async function checkPlan(client, session, selection, generation) {
  const ids = validate(session, selection);
  const catalog = session.catalog;
  const full = !(catalog.referenceIndex instanceof Map) || [...catalog.items.values(), ...catalog.panels.values()]
    .some((item) => [1, 11, 14].includes(item.type) && !Object.hasOwn(item, 'sync'));
  await refresh(client, session, { full });
  if (!generation || session.catalog.generation !== generation || !session.catalog.baseline) throw outdated();
  validate(session, selection);
  const plan = await planActionDeletion(client, session, ids);
  if (plan.writes.length > 200) throw new Problem(422, '一次最多同步 200 个条目，请减少本次选择。');
  return plan;
}

function digest({ targets, targetHashes, writes, preview }) {
  return createHash('sha256').update(JSON.stringify([targets.map((row) => [row.etag, targetHashes.get(row.id)]),
    writes.map(({ item, raw }) => [item.etag, createHash('sha256').update(raw).digest('hex')]), preview])).digest('hex');
}

async function reread(client, session, generation, stale) {
  await refresh(client, session);
  if (session.catalog.generation !== generation) throw changed();
  if (stale()) await refresh(client, session, { full: true });
  if (session.catalog.generation !== generation || stale()) throw changed();
}

async function cleanPlacements(client, session, writes, generation) {
  for (const { item } of writes) if (item.type === 11 && !item.data) await client.readItem(session, item);
  const receipts = await client.savePlacements(session, writes);
  const current = (row) => row.type === 14 ? session.catalog.panels.get(row.id)
    : session.catalog.items.get('11:' + row.id);
  await reread(client, session, generation, () => writes.some(({ item }) => current(item)?.etag === item.etag));
  for (const [index, { item, raw }] of writes.entries()) {
    const row = current(item);
    const receipt = receipts[index];
    if (!row || row.id !== receipt?.id || row.revision !== receipt.revision) throw changed();
    const actual = await client.readItem(session, row);
    if (!isDeepStrictEqual(parseObject(actual, true), parseObject(raw, true))) throw changed();
  }
}

// 预览只读。一次性票据绑定当前会话、目标内容、关联位置和三分钟有效期。
// Quicker 的跨条目写入不保证原子性。位置清理回读成功并再次检查依赖后才提交动作墓碑。
export async function actionCommand(client, session, command, input) {
  if (command === 'prepare') {
    pending.delete(session);
    const { selection } = input;
    const generation = session.catalog?.generation;
    const plan = await checkPlan(client, session, selection, generation);
    if (plan.preview.blockers.length) return { preview: plan.preview };
    const ticket = randomUUID();
    pending.set(session, { ticket, generation, selection, fingerprint: digest(plan), expires: Date.now() + 180000 });
    return { ticket, preview: plan.preview };
  }
  const draft = pending.get(session);
  if (command !== 'apply' || !draft || draft.expires <= Date.now() || draft.ticket !== input.ticket
    || input.confirmed !== true || input.count !== draft.selection.length) throw missing();
  pending.delete(session);
  const { generation, selection } = draft;
  let plan = await checkPlan(client, session, selection, generation);
  if (plan.preview.blockers.length || digest(plan) !== draft.fingerprint) throw changed();
  let stage = 'checking';
  try {
    if (plan.writes.length) {
      stage = 'cleanup';
      const { targetHashes } = plan;
      await cleanPlacements(client, session, plan.writes, generation);
      plan = await checkPlan(client, session, selection, generation);
      if (plan.preview.blockers.length || plan.writes.length || !isDeepStrictEqual(plan.targetHashes, targetHashes)) throw changed();
    }
    // 防止依赖扫描触发正文缓存淘汰后，使用未经检查的外置动作正文。
    for (const item of plan.targets) {
      if (item.data) continue;
      const raw = await client.readItem(session, item);
      if (typeof raw !== 'string' || createHash('sha256').update(raw).digest('base64url') !== plan.targetHashes.get(item.id)) throw changed();
    }
    stage = 'deleting';
    const results = await client.deleteActions(session, plan.targets);
    if (results.length !== selection.length || plan.targets.some((row, i) => row.id !== results[i]?.id)) throw changed();
    await reread(client, session, generation,
      () => plan.targets.some((row) => session.catalog.items.has('1:' + row.id)));
    return { catalog: catalogResponse(session.catalog, input.version), count: results.length };
  } catch (error) {
    if (error.status === 401 || error instanceof SyncStopped || stage === 'checking') throw error;
    const result = new Problem(409, stage === 'cleanup'
      ? '关联位置可能已部分更新，未提交动作删除。请刷新后核对。'
      : '无法确认全部删除结果，请先刷新目录核对。');
    result.refresh = true;
    throw result;
  }
}
