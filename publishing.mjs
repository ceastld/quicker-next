import { createHash, randomUUID } from 'node:crypto';
import { field, guid, parseObject, Problem, text } from './quicker.mjs';
import { interactiveSource } from './action-patch.mjs';

function shareIdFor(accountId, itemId) {
  const hash = createHash('sha256').update(JSON.stringify([accountId.toLowerCase(), itemId])).digest();
  hash[6] = (hash[6] & 0x0f) | 0x80;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const id = hash.subarray(0, 16).toString('hex');
  return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join('-');
}

function strip(object, keys) {
  for (const key of Object.keys(object)) {
    if (keys.includes(key.toLowerCase())) delete object[key];
  }
}

function actionArtifact(item, raw) {
  if (item.type !== 1) throw new Problem(422, '网页版发布目前支持 Quicker 2.x 动作。');
  const action = parseObject(raw);
  if (!action || guid(field(action, 'id')) !== item.id || !text(field(action, 'operationType'))) {
    throw new Problem(422, '动作正文缺少有效的身份或操作类型。');
  }
  if (field(action, 'useSource') || item.templateId || field(action, 'sourceReference')
      || field(action, 'sourceActionInfo') || ![undefined, null, 0, 'None'].includes(field(action, 'userLimitation'))) {
    throw new Problem(422, '这个动作包含来源绑定或再分享限制，请在 Quicker 桌面客户端处理。');
  }

  const pending = [[action, 1]];
  while (pending.length) {
    const [node, depth] = pending.pop();
    if (depth > 48) throw new Problem(422, '动作正文嵌套超过 Quicker 发布格式的上限。');
    if (typeof node === 'string' && (node.includes('%%') || /^(script\.csharp|compat\.legacyaction)$/i.test(node))) {
      throw new Problem(422, '此动作包含脚本、兼容格式或公共子程序引用，请使用 Quicker 桌面客户端发布。');
    }
    if (!node || typeof node !== 'object') continue;
    if (field(node, 'templateId') || field(node, 'isProtected') || field(node, 'useServerVersion')) {
      throw new Problem(422, '此动作包含受保护或带来源绑定的子程序，请使用 Quicker 桌面客户端发布。');
    }
    for (const value of Object.values(node)) pending.push([value, depth + 1]);
  }

  const snapshot = parseObject(raw, true);
  strip(snapshot, ['sharedactioninfo', 'sourceactioninfo', 'sourcereference', 'externalimport']);
  snapshot.externalImport = false;
  const subprograms = [field(snapshot, 'operationPayload')];
  while (subprograms.length) {
    const root = subprograms.pop();
    const children = field(root, 'subPrograms');
    if (!Array.isArray(children)) continue;
    for (const child of children) {
      if (!child || typeof child !== 'object' || Array.isArray(child)) continue;
      strip(child, ['sharedid', 'sharetimeutc', 'templateid', 'templaterevision', 'useserverversion']);
      subprograms.push(child);
    }
  }
  const payload = JSON.stringify(snapshot);
  return { action, payload };
}

export async function preparePublish(client, session, key, update) {
  const item = session.catalog?.items.get(key);
  if (!item) throw new Problem(404, '请先刷新目录并选择要发布的动作。');
  if (item.type !== 1) throw new Problem(422, '网页版发布目前支持 Quicker 2.x 动作。');
  const source = update ?? await interactiveSource(client, session, item);
  const { action, payload } = actionArtifact(item, source.snapshot);
  const priorId = guid(field(field(action, 'sharedActionInfo'), 'sharedActionId'));
  if (update && (!guid(update.id) || (priorId && priorId !== update.id))) {
    throw new Problem(409, '目标分享与账号动作的分享绑定不一致。');
  }
  const id = update?.id ?? priorId ?? shareIdFor(session.accountId, item.id);
  if (field(await client.capabilities(session), 'unifiedPublishing') !== true) {
    throw new Problem(422, '当前 Quicker 服务未启用统一发布。');
  }
  const remote = await client.publishingState(session, id);
  if ((priorId || update) && !remote) {
    throw new Problem(422, '账号同步中记录的分享尚未接入统一发布，请先在桌面客户端核对。');
  }
  const revision = remote ? field(remote, 'latestRevision') : 0;
  const metadataVersion = remote ? field(remote, 'metadataVersion') : 0;
  if (update && (revision < 1 || (field(remote, 'originalActionId') && guid(field(remote, 'originalActionId')) !== item.id)
      || (update.expectedRevision !== undefined && update.expectedRevision !== revision))) {
    throw new Problem(409, '远端分享的来源动作或修订号不匹配。');
  }
  if (remote && (field(remote, 'asSubProgram') !== false || guid(field(remote, 'actionId')) !== id
      || !Number.isSafeInteger(revision) || !Number.isSafeInteger(metadataVersion))) {
    throw new Problem(422, '已有分享的资源类型或版本信息不匹配。');
  }
  const presentation = field(action, 'presentation');
  const minVersion = text(field(field(action, 'options'), 'minQuickerVersion'));
  const limitation = field(remote, 'userLimitation') ?? 0;
  if (![0, 1, 2].includes(limitation)) throw new Problem(422, '已有分享的使用限制无法识别。');
  const bytes = Buffer.byteLength(payload);
  const maxBytes = limitation === 2 ? 2_000_000 : 500_000;
  if (bytes > maxBytes) throw new Problem(422, '动作正文超过 Quicker 发布大小限制。');
  const preview = {
    id,
    revision,
    sourceKey: key,
    sourceTitle: item.title,
    bytes, maxBytes,
    title: text(field(remote, 'title') ?? field(presentation, 'title')) || item.title,
    description: text(field(remote, 'description') ?? field(presentation, 'description') ?? item.description),
    isPublic: field(remote, 'isPublic') === true,
    catalogRevision: item.revision,
    dependencies: source.references.map(({ id, name, revision }) => ({ id, name, revision })),
    artifactHash: createHash('sha256').update(payload).digest('hex'),
    draftId: randomUUID(),
  };
  session.draft = {
    preview, payload, originalId: item.id, remote, metadataVersion, references: source.references,
    minVersion: /^\d+(\.\d+){1,3}$/.test(minVersion) ? minVersion : null,
    icon: field(remote, 'icon') ?? field(presentation, 'icon') ?? null,
  };
  return preview;
}

export function releaseBody(session, input, version) {
  const draft = session.draft;
  if (!draft || draft.preview.draftId !== input.draftId) {
    throw new Problem(409, '这个发布预览已失效，请重新准备。');
  }
  const title = text(input.title);
  if (draft.references.length && input.includeDependencies !== true) {
    throw new Problem(400, '请确认允许分享列出的公共子程序正文。');
  }
  const description = text(input.description);
  const changeLog = text(input.changeLog);
  if (input.isPublic !== undefined && typeof input.isPublic !== 'boolean') {
    throw new Problem(400, '请检查分享范围。');
  }
  const isPublic = input.isPublic ?? draft.preview.isPublic;
  if (!title || title.length > 400 || description.length > 20_000 || changeLog.length > 2_000
      || (isPublic && !description) || (draft.preview.revision > 0 && !changeLog)) {
    throw new Problem(400, '请检查标题、说明和更新日志。公开分享需要说明，更新已有分享需要更新日志。');
  }

  const limitation = field(draft.remote, 'userLimitation') ?? 0;
  const body = JSON.stringify({
    actionId: draft.preview.id,
    resourceType: 1,
    expectedLatestRevision: draft.preview.revision,
    idempotencyKey: draft.preview.draftId,
    changeLog: changeLog || null,
    clientVersion: version,
    minClientVersion: draft.minVersion,
    originalActionId: draft.originalId,
    metadata: {
      expectedMetadataVersion: draft.metadataVersion,
      title, description, isPublic,
      icon: draft.icon,
      tags: field(draft.remote, 'tags') ?? null,
      exeFile: field(draft.remote, 'exeFile') ?? null,
      keywords: field(draft.remote, 'keywords') ?? null,
      userLimitation: limitation,
      installAlert: field(draft.remote, 'installAlert') ?? null,
    },
    artifacts: [{ format: 2, schemaVersion: 2, payload: draft.payload }],
  });
  if (draft.body && body !== draft.body) {
    throw new Problem(400, '上次发布结果未确认。请以原内容重试，或重新准备以检查远端当前版本。');
  }
  return body;
}

export async function publish(client, session, input) {
  const body = releaseBody(session, input, client.version);
  const draft = session.draft;
  draft.body = body;
  try {
    const result = await client.submitRelease(session, draft.body);
    const id = guid(field(result, 'actionId'));
    const revision = field(result, 'revision');
    if (id !== draft.preview.id || !Number.isSafeInteger(revision) || revision < 1) {
      throw new Problem(502, 'Quicker 的发布回执不完整。请重试以确认同一次发布。');
    }
    session.draft = null;
    return { id, revision, url: 'https://getquicker.net/Sharedaction?code=' + id };
  } catch (error) {
    if (error.status >= 400 && error.status < 500 && error.status !== 429) draft.body = null;
    if (error.status === 409) session.draft = null;
    throw error;
  }
}
