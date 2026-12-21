import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { catalogResponse, outdated, refresh } from './cache.mjs';
import { editPanelData, transferPanelData } from './panel-operations.mjs';
import { guid, parseObject, Problem, SyncStopped } from './quicker.mjs';
import { matchesPanel, projectPanel } from './scenes.mjs';

// 单次确认绑定当前会话、涉及的面板和原始版本，不持久化面板正文。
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

async function verifiedEdit(client, session, { tag, changes, transfer }) {
  const tags = transfer ? [tag, transfer.targetTag] : [tag];
  const originals = tags.map((value) => findPanel(session, value));
  await refresh(client, session, { full: originals.some((item) => !Object.hasOwn(item, 'sync')) });
  const items = tags.map((value) => findPanel(session, value));
  if (items.some((item) => !item.sync) || !session.catalog.generation || !session.catalog.baseline) {
    throw new Problem(409, '面板同步信息不完整，请重新拉取云端目录。');
  }
  if (transfer && items[0].logicalId?.toLowerCase() === items[1].logicalId?.toLowerCase()) throw outdated();
  const raw = [];
  for (const item of items) {
    const body = await client.readItem(session, item);
    if (!matchesPanel(item, parseObject(body))) throw outdated();
    raw.push(body);
  }
  const next = transfer ? transferPanelData(raw[0], raw[1], transfer) : [editPanelData(raw[0], changes)];
  const added = transfer ? transfer.ids : changes.filter((c) => c.type === 'add').flatMap((c) => c.ids);
  for (const id of added) {
    if (!session.catalog.items.has('1:' + guid(id))) throw outdated();
  }
  return items.map((item, index) => {
    const preview = projectPanel(parseObject(next[index]));
    if (!preview || isDeepStrictEqual(projectPanel(parseObject(raw[index])), preview)) {
      throw new Problem(422, '面板没有待保存的改动。');
    }
    return { item, raw: next[index], preview, fingerprint: createHash('sha256').update(raw[index]).digest('base64url') };
  });
}

export async function panelCommand(client, session, command, input) {
  if (command === 'prepare') {
    pending.delete(session);
    const { tag, changes, transfer } = input;
    if (transfer !== undefined ? !transfer || changes !== undefined || transfer.targetTag === tag
      : !Array.isArray(changes) || !changes.length || changes.length > 100) {
      throw new Problem(422, '面板操作参数无效。');
    }
    const plan = { tag, changes, transfer };
    const edits = await verifiedEdit(client, session, plan);
    const ticket = randomUUID();
    pending.set(session, { ...plan, ticket, fingerprints: edits.map((e) => e.fingerprint), expires: Date.now() + 180000 });
    return { ticket, preview: edits[0].preview, ...(transfer && { targetPreview: edits[1].preview }) };
  }
  const draft = pending.get(session);
  if (command !== 'apply' || input.confirmed !== true || !draft || draft.ticket !== input.ticket
      || draft.expires <= Date.now()) throw expired();
  pending.delete(session);
  const edits = await verifiedEdit(client, session, draft);
  if (edits.some((edit, i) => edit.fingerprint !== draft.fingerprints[i])) throw outdated();
  const generation = session.catalog.generation;
  // 两个面板同批上行，先列目标面板。绝不在回执不完整时单独重试移除。
  const receipts = draft.transfer ? await client.savePlacements(session, [edits[1], edits[0]])
    : [await client.savePanel(session, edits[0].item, edits[0].raw)];
  // 不用上传响应推进增量基线。若上游不回送本设备的改动，单次全拉核验新版本。
  try {
    await refresh(client, session);
    if (edits.some(({ item }) => session.catalog.panels.get(item.id)?.etag === item.etag)) {
      await refresh(client, session, { full: true });
    }
    const tags = [];
    for (const { item, raw } of edits) {
      const row = session.catalog.panels.get(item.id);
      const receipt = receipts.find((r) => r.id === item.id);
      if (!row || !receipt || row.id !== receipt.id || row.revision !== receipt.revision || row.logicalId !== item.logicalId) throw uncertain();
      const stored = await client.readItem(session, row);
      if (session.catalog.generation !== generation || !matchesPanel(row, parseObject(stored))
          || !isDeepStrictEqual(parseObject(stored, true), parseObject(raw, true))) throw uncertain();
      tags.push(row.etag);
    }
    return { catalog: catalogResponse(session.catalog, input.version), tag: tags[0], ...(draft.transfer && { targetTag: tags[1] }) };
  } catch (error) {
    if (error.status === 401 || error instanceof SyncStopped) throw error;
    throw uncertain();
  }
}
