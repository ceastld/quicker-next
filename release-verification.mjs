import { createHash } from 'node:crypto';
import { refresh, requireItem } from './cache.mjs';
import { field, guid, parseObject, Problem } from './quicker.mjs';
import { shareVersions } from './publishing.mjs';
import { prepareShareBinding, saveAndVerify } from './program-service.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
export const mismatch = () => new Problem(409, '无法确认分享与当前账号动作的内容和版本一致，未写入绑定。');

// 统一发布的作者状态可能不返回 originalActionId。仅凭标题、分享 ID 或 HTTP 200 不能认领分享。
export async function proof(client, session, draft, revision, visibility) {
  const { id, artifactHash } = draft.preview;
  const remote = await client.publishingState(session, id);
  if (!remote) throw mismatch();
  const { metadataVersion, remoteSource } = shareVersions(remote, id, draft.originalId, revision);
  if (draft.remote && (metadataVersion !== draft.metadataVersion || remoteSource !== draft.remoteSource)) throw mismatch();
  const formats = field(remote, 'existingFormats'), current = field(remote, 'currentV2Revision');
  if (field(remote, 'isPublic') !== visibility || (current != null && current !== revision) ||
      (formats != null && (!Array.isArray(formats) || !formats.includes(2)))) throw mismatch();
  const distribution = await client.downloadRelease(session, id, revision);
  const artifact = field(distribution, 'artifact');
  const payload = field(artifact, 'payload'), original = field(distribution, 'originalActionId');
  if (guid(field(distribution, 'actionId')) !== id || field(distribution, 'resourceType') !== 1 ||
      field(distribution, 'isPublic') !== visibility || field(distribution, 'metadataVersion') !== metadataVersion ||
      (original != null && original !== '' && guid(original) !== draft.originalId) || guid(field(artifact, 'actionId')) !== id ||
      field(artifact, 'revision') !== revision || field(artifact, 'format') !== 2 || field(artifact, 'schemaVersion') !== 2 ||
      typeof payload !== 'string' || hash(payload) !== artifactHash ||
      guid(field(parseObject(payload), 'id')) !== draft.originalId) throw mismatch();
  const time = field(distribution, 'updatedTimeUtc');
  const stamp = typeof time === 'string' ? Date.parse(/Z|[+-]\d\d:\d\d$/i.test(time) ? time : time + 'Z') : NaN;
  return { reviewState: field(remote, 'reviewState'),
    shareTimeUtc: new Date(Number.isFinite(stamp) ? stamp : Date.now()).toISOString() };
}

export async function recheck(client, session, draft) {
  await refresh(client, session);
  for (const ref of draft.references) requireItem(session, '2:' + ref.id, ref.etag);
  return requireItem(session, draft.preview.sourceKey, draft.sourceTag);
}

// 公开写入和账号回写是两次独立操作。后者失败时返回已生成的链接，绝不补发制品。
export async function bindRelease(client, session, draft, revision, visibility) {
  const receipt = { binding: 'unconfirmed' };
  let saving = false;
  try {
    const evidence = await proof(client, session, draft, revision, visibility);
    receipt.reviewState = evidence.reviewState;
    const item = await recheck(client, session, draft);
    const source = await client.readItem(session, item);
    const change = prepareShareBinding(item, source, draft.preview.id, revision, evidence.shareTimeUtc);
    saving = true;
    const [{ row }] = await saveAndVerify(client, session, [change]);
    return { ...receipt, binding: 'saved', catalogRevision: row.revision };
  } catch (error) {
    // 单独补绑尚未写入时，向调用方明确报告版本冲突或鉴权失败。
    if (draft.remote && !saving) throw error;
    return receipt;
  }
}
