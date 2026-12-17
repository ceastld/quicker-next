import { createHash } from 'node:crypto';
import { refresh, requireItem, outdated } from './cache.mjs';
import { field, guid, parseObject, Problem, text } from './quicker.mjs';
import { fields } from './action-patch.mjs';
import { preparePublish, publish, releaseBody } from './publishing.mjs';
import { prepareProgram } from './program-service.mjs';

import { bindRelease, proof, recheck, mismatch } from './release-verification.mjs';
export { bindRelease };

const hash = value => createHash('sha256').update(value).digest('hex');
const url = id => 'https://getquicker.net/Sharedaction?code=' + id;

async function execute(client, session, input, mode, id, explicit) {
  await refresh(client, session, { full: true });
  const key = '1:' + id, item = requireItem(session, key);
  if (!item.sync || item.type !== 1 || !session.catalog.generation || !session.catalog.baseline) throw outdated();
  const raw = await client.readItem(session, item);
  const info = field(parseObject(raw), 'sharedActionInfo');
  const bound = guid(field(info, 'sharedActionId'));
  if ((info != null && !bound) || (bound && explicit && bound !== explicit)) throw mismatch();
  if (!bound) prepareProgram(item, raw, raw, { allowUnchanged: true });
  const p = await preparePublish(client, session, key, undefined, explicit);
  const draft = session.draft;
  draft.sourceTag = item.etag;
  const operation = bound ? 'bound' : p.revision ? 'bind' : 'publish';
  const submission = { draftId: p.draftId, title: input.title ?? p.title, description: input.description ?? p.description,
    isPublic: input.isPublic, includeDependencies: input.includeDependencies === true };
  let reviewState, fingerprint;
  if (operation === 'publish') {
    // 草稿 UUID 只存在当前请求。计划和幂等键绑定最终提交内容，排除随机 UUID。
    // 预览先列出依赖。提交仍须显式确认随动作发布公共子程序。
    const { idempotencyKey, ...body } = JSON.parse(releaseBody(session, { ...submission, includeDependencies: true }, client.version));
    fingerprint = hash(JSON.stringify(body));
  } else {
    if (input.isPublic !== p.isPublic) throw mismatch();
    reviewState = !bound && mode === 'preview'
      ? (await proof(client, session, draft, p.revision, p.isPublic)).reviewState
      : field(draft.remote, 'reviewState');
  }
  const plan = hash(JSON.stringify([operation, key, item.etag, p.id, p.revision, p.metadataVersion, p.artifactHash,
    p.dependencies, fingerprint, input.isPublic, draft.remoteSource]));
  const result = { mode, operation, actionId: id, sharedActionId: p.id, catalogRevision: item.revision, plan,
    title: operation === 'publish' ? text(submission.title) : p.title, description: operation === 'publish' ? text(submission.description) : p.description,
    isPublic: input.isPublic, dependencies: p.dependencies, artifactHash: p.artifactHash, bytes: p.bytes, revision: p.revision,
    ...(p.revision ? { url: url(p.id), reviewState } : {}) };
  if (mode === 'preview') return result;
  if (mode !== operation || input.expectedPlan !== plan) throw outdated();
  if (mode === 'publish') {
    await recheck(client, session, draft);
    submission.draftId = p.draftId = plan.slice(0, 32);
    const release = await publish(client, session, submission);
    result.revision = release.revision;
    result.url = release.url;
  }
  return { ...result, ...await bindRelease(client, session, draft, result.revision, input.isPublic) };
}

export async function firstShare(client, authorization, input) {
  const auth = /^(Bearer|QuickerToken) ([^\s,]+)$/i.exec(authorization ?? '');
  if (!auth) throw new Problem(401, '请在 Authorization 请求头提供 Quicker 账号令牌。');
  fields(input, ['mode', 'actionId', 'sharedActionId', 'title', 'description', 'isPublic', 'includeDependencies', 'expectedPlan']);
  const mode = input.mode ?? 'preview', id = guid(input.actionId), explicit = guid(input.sharedActionId);
  if (!id || !['preview', 'publish', 'bind'].includes(mode) || typeof input.isPublic !== 'boolean' ||
      (input.sharedActionId !== undefined && !explicit) || (mode === 'publish' && explicit) || (mode === 'bind' && !explicit) ||
      (input.includeDependencies !== undefined && typeof input.includeDependencies !== 'boolean') ||
      ['title', 'description'].some((k) => input[k] !== undefined && typeof input[k] !== 'string') ||
      (mode !== 'preview' && (typeof input.expectedPlan !== 'string' || !/^[0-9a-f]{64}$/.test(input.expectedPlan)))) {
    throw new Problem(400, '请核对动作 ID、分享范围、提交方式和预览计划。');
  }
  let session;
  try {
    // 两种令牌都按同一同步库世代生成首发 ID，切换凭据后仍可找回丢失的回执。
    session = { token: auth[1].toLowerCase() === 'bearer' ? auth[2] : (await client.authenticate({ token: auth[2] })).token };
    return await execute(client, session, input, mode, id, explicit);
  } catch (error) {
    if (!(error instanceof Problem) || [auth[2], session?.token].some((s) => s && error.message.includes(s))) {
      throw new Problem(502, '首次分享结果未确认，请用预览里的分享 ID 重新核对。');
    }
    throw error;
  }
}
