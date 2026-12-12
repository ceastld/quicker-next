import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { catalogResponse, outdated, refresh } from './cache.mjs';
import { editPanelData } from './panel-operations.mjs';
import { guid, parseObject, Problem, SyncStopped } from './quicker.mjs';
import { matchesPanel, projectPanel } from './scenes.mjs';

// 单次确认只绑定当前会话、面板和原始版本。不持久化令牌或第二份面板正文。
const pending = new WeakMap();
const expired = () => new Problem(409, '面板预览已过期，请重新确认。');
const uncertain = () => new Problem(502, '无法确认面板是否已保存，请刷新目录核对后再操作。');
function findPanel(session, tag) {
  if (typeof tag !== 'string' || !tag) throw outdated();
  for (const panel of session.catalog?.panels.values() ?? []) {
    if (panel.type === 14 && panel.etag === tag && panel.revision > 0) return panel;
  }
  throw outdated();
}

async function verifiedEdit(client, session, tag, changes) {
  const original = findPanel(session, tag);
  await refresh(client, session, { full: !Object.hasOwn(original, 'sync') });
  const item = findPanel(session, tag);
  if (!item.sync || !session.catalog.generation || !session.catalog.baseline) {
    throw new Problem(409, '面板同步信息不完整，请重新拉取云端目录。');
  }
  const raw = await client.readItem(session, item);
  const root = parseObject(raw);
  if (!matchesPanel(item, root)) throw outdated();
  const next = editPanelData(raw, changes);
  for (const change of changes) {
    if (change.type !== 'add') continue;
    for (const id of change.ids) if (!session.catalog.items.has('1:' + guid(id))) throw outdated();
  }
  const preview = projectPanel(parseObject(next));
  if (!preview || isDeepStrictEqual(projectPanel(root), preview)) {
    throw new Problem(422, '面板没有待保存的改动。');
  }
  return { item, next, preview, fingerprint: createHash('sha256').update(raw).digest('base64url') };
}

export async function panelCommand(client, session, command, input) {
  if (command === 'prepare') {
    pending.delete(session);
    const { tag, changes } = input;
    if (!Array.isArray(changes) || !changes.length || changes.length > 100) {
      throw new Problem(422, '面板操作参数无效。');
    }
    const { preview, fingerprint } = await verifiedEdit(client, session, tag, changes);
    const ticket = randomUUID();
    pending.set(session, { tag, changes, ticket, fingerprint, expires: Date.now() + 180000 });
    return { ticket, preview };
  }
  const draft = pending.get(session);
  if (command !== 'apply' || input.confirmed !== true || !draft || draft.ticket !== input.ticket
      || draft.expires <= Date.now()) throw expired();
  pending.delete(session);
  const { item, next, fingerprint } = await verifiedEdit(client, session, draft.tag, draft.changes);
  if (draft.fingerprint !== fingerprint) throw outdated();
  const generation = session.catalog.generation;
  const receipt = await client.savePanel(session, item, next);
  // 不用上传响应推进增量基线。若上游不回送本设备的改动，单次全拉核验新版本。
  try {
    await refresh(client, session);
    const updated = () => session.catalog.panels.get(item.id);
    if (updated()?.etag === item.etag) await refresh(client, session, { full: true });
    const row = updated();
    if (!row || row.id !== receipt.id || row.revision !== receipt.revision || row.logicalId !== item.logicalId) throw uncertain();
    const stored = await client.readItem(session, row);
    if (session.catalog.generation !== generation || !matchesPanel(row, parseObject(stored))
        || !isDeepStrictEqual(parseObject(stored, true), parseObject(next, true))) throw uncertain();
    return { catalog: catalogResponse(session.catalog, input.version), tag: row.etag };
  } catch (error) {
    if (error.status === 401 || error instanceof SyncStopped) throw error;
    throw uncertain();
  }
}
