import { createHash } from 'node:crypto';
import { refresh, requireItem, outdated } from './cache.mjs';
import { field, guid, parseObject, Problem, text } from './quicker.mjs';
import { prepareProgram, saveAndVerify } from './program-service.mjs';
import { preparePublish, releaseBody, publish, shareVersions } from './publishing.mjs';
import { fields, patchAction, releaseSource } from './action-patch.mjs';
import { manifestPreview, reviewedUpdate } from './action-manifest.mjs';
import { compileSource } from './action-source.mjs';
import { manifestResume } from './public/workspace-api.js';

// PowerShell 等调用端可能在两次运行之间改变 JSON 属性顺序。
const hash = (value) => createHash('sha256').update(JSON.stringify(value, (_, v) =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, v[key]])) : v)).digest('hex');
const invalid = (message) => new Problem(400, message);

function validate(input, resolveBatch = false) {
  fields(input, input?.mode === 'template' ? ['actions', 'mode'] : ['actions', 'mode', 'changeLog', 'expectedPlan']);
  const { mode = 'preview', actions, changeLog } = input;
  if (!['template', 'preview', 'apply', 'publish'].includes(mode) || !Array.isArray(actions)
      || !actions.length || actions.length > 20) throw invalid('请指定操作模式和 1 至 20 个动作。');
  if ((changeLog !== undefined && (typeof changeLog !== 'string' || changeLog.length > 2000))
      || (mode === 'publish' && !text(changeLog))) throw invalid('发布更新需要 1 至 2000 字的更新日志。');
  const ids = new Set(), shares = new Set();
  let clipVersion, clipUpgrade;
  for (const action of actions) {
    fields(action, mode === 'template' ? ['actionId', 'sharedActionId'] : [
      'actionId', 'sharedActionId', 'expectedRevision', 'expectedShareRevision', 'expectedMetadataVersion', 'expectedArtifactHash',
      'presentation', 'contextMenuData', 'requireVariables', 'defaults', 'variables', 'steps', 'clipHost']);
    const id = guid(action.actionId), share = guid(action.sharedActionId);
    const needsShare = mode === 'publish' || action.sharedActionId !== undefined || (!resolveBatch &&
      ['expectedShareRevision', 'expectedMetadataVersion', 'expectedArtifactHash'].some((key) => action[key] !== undefined));
    if (!id || ids.has(id) || (share && shares.has(share)) || (!share && needsShare)) {
      throw invalid('请检查动作 ID 和分享 ID，不能重复，发布时必须同时提供。');
    }
    ids.add(id);
    if (share) shares.add(share);
    if (action.clipHost !== undefined) {
      if (clipVersion && action.clipHost?.version !== clipVersion) throw invalid('同一批次的 Clip 宿主版本必须一致。');
      // 两个入口可能共用子程序。先统一策略，防止第一项先改低版本再被第二项误认成同版。
      const upgrade = action.clipHost?.upgradeOnly === true;
      if (clipUpgrade !== undefined && clipUpgrade !== upgrade) throw invalid('同一批次的 Clip 升级策略必须一致。');
      clipUpgrade = upgrade;
      clipVersion = action.clipHost?.version;
    }
  }
  return mode;
}

async function prepare(client, session, input, resolveBatch = false) {
  const records = new Map(), targets = [];
  const shareIds = new Set();
  let totalBytes = 0;
  async function load(key) {
    if (records.has(key)) return records.get(key);
    if (records.size >= 100) throw new Problem(413, '本批次引用了过多子程序。');
    const item = requireItem(session, key);
    const source = await client.readItem(session, item);
    totalBytes += Buffer.byteLength(source);
    if (totalBytes > 12 * 1024 * 1024) throw new Problem(413, '动作与依赖正文过大，请拆分更新。');
    const value = parseObject(source, true);
    if (!item.sync || guid(field(value, 'id')) !== item.id) throw outdated();
    const record = { key, item, source, value };
    records.set(key, record);
    return record;
  }
  for (const action of input.actions) {
    const record = await load('1:' + guid(action.actionId));
    const binding = field(field(record.value, 'sharedActionInfo'), 'sharedActionId');
    const infer = resolveBatch || input.mode === 'template';
    const share = guid(action.sharedActionId) ?? (infer ? guid(binding) : null);
    if (infer && !share) {
      throw invalid('动作没有可用的分享绑定，请明确提供已有的 sharedActionId。');
    }
    if (share && binding && guid(binding) !== share) throw new Problem(409, '分享 ID 与账号动作不匹配。');
    if (share && shareIds.has(share)) throw invalid('多个动作指向同一个分享，请核对绑定。');
    if (share) shareIds.add(share);
    if (action.expectedRevision !== undefined && action.expectedRevision !== record.item.revision) throw outdated();
    const patch = await patchAction(record.value, action, load, !!share, { upgrade: resolveBatch });
    targets.push({ record, share, action, ...patch });
  }
  const items = [];
  for (const record of records.values()) {
    const { item, source, value } = record;
    const edit = prepareProgram(item, source, JSON.stringify(value), { allowUnchanged: true });
    record.changed = edit.preview.changes.length > 0;
    record.raw = edit.raw;
    record.metadata = edit.metadata;
    items.push({ key: record.key, ...edit.preview });
  }

  // 在写回前核实所有分享归属、版本、元数据、依赖和大小。各目标有独立草稿。
  const releases = [];
  for (const { record, share, action, globals, launcher } of targets) {
    const result = { actionId: record.item.id, hostVersion: action.clipHost?.version, launcherVersion: launcher };
    if (resolveBatch && action.clipHost) result.minimumLauncherVersion = action.clipHost.minimumLauncherVersion;
    if (share) {
      const scope = { ...session };
      const preview = await preparePublish(client, scope, record.key, {
        id: share, expectedRevision: action.expectedShareRevision, ...releaseSource(record.raw, globals),
      });
      if ((action.expectedMetadataVersion !== undefined && action.expectedMetadataVersion !== scope.draft.metadataVersion)
          || (action.expectedArtifactHash !== undefined && action.expectedArtifactHash !== preview.artifactHash)) {
        throw new Problem(409, '分享信息或发布正文已经变化，请核对最新版本。');
      }
      const changeLog = text(input.changeLog);
      // 同一发布物与日志使用同一幂等键。不能用每次刷新后变化的远端修订号生成键。
      preview.draftId = hash([share, record.item.id, scope.draft.payload, changeLog]).slice(0, 32);
      const submission = { draftId: preview.draftId, title: preview.title, description: preview.description, changeLog,
        includeDependencies: true };
      if (changeLog) releaseBody(scope, submission, client.version);
      Object.assign(result, { sharedActionId: share, shareRevision: preview.revision,
        metadataVersion: scope.draft.metadataVersion, isPublic: preview.isPublic, bytes: preview.bytes,
        dependencies: preview.dependencies, artifactHash: preview.artifactHash });
      releases.push({ record, scope, submission });
    }
    record.result = result;
  }
  const actions = targets.map(({ record }) => record.result);
  // 清单和源码都只预览一次。计划绑定解析后的标准更新请求，不把模板或依赖清单带入写入请求。
  const resolved = (resolveBatch || input.mode === 'template') && targets.map(({ record, action }) => ({
    ...action, actionId: record.item.id, sharedActionId: record.result.sharedActionId,
    expectedRevision: record.item.revision, expectedShareRevision: record.result.shareRevision,
    expectedMetadataVersion: record.result.metadataVersion,
  }));
  const plan = hash([resolved || input.actions, input.changeLog, [...records.values()].map((r) => [r.key, r.item.etag, hash(r.source)]),
    releases.map(({ scope }) => {
      const { preview, remoteSource } = scope.draft;
      return [preview.id, preview.revision, preview.metadataVersion, remoteSource, preview.isPublic];
    })]);
  if (input.expectedPlan !== undefined && input.expectedPlan !== plan) {
    if (resolveBatch) throw new Problem(409, '更新文件或云端内容与原计划不符，请重新生成。');
    throw outdated();
  }
  const result = { plan, items, actions };
  if (resolved) {
    result.request = { mode: 'preview', actions: resolved, changeLog: input.changeLog ?? '' };
    if (resolveBatch) result.request.expectedPlan = plan;
  }
  return { records, releases, result };
}

function manifestPlan(input) {
  const request = manifestPreview(input);
  validate(request, true);
  return request;
}

async function inspectBatch(client, token, request, compiled) {
  const session = { token };
  await refresh(client, session, { full: true });
  const { result } = await prepare(client, session, request, true);
  if (compiled) {
    return { mode: 'compile', account: 'untouched', published: [], ...result,
      skipped: compiled.skipped, warnings: compiled.warnings };
  }
  return { mode: 'manifest', account: 'untouched', published: [], ...result };
}

// 独立读取最新目录，预览不触碰工作台的未提交草稿和缓存。
export function previewManifest(client, token, input, review = false) {
  return inspectBatch(client, token, review ? reviewedUpdate(input) : manifestPlan(input));
}

export function previewSource(client, token, input) {
  const compiled = compileSource(input);
  validate(compiled.request, true);
  return inspectBatch(client, token, compiled.request, compiled);
}

function checkRevisions(session, revisions) {
  for (const [key, revision] of Object.entries(revisions)) {
    if (session.catalog.items.get(key)?.revision !== revision) throw outdated();
  }
}

async function checkBatch(client, session, records, revisions) {
  await refresh(client, session);
  for (const r of records.values()) r.item = requireItem(session, r.key, r.item.etag);
  if (revisions) checkRevisions(session, revisions);
}

async function saveBatch(client, session, { records }, progress) {
  const changes = [...records.values()].filter((r) => r.changed);
  await checkBatch(client, session, records);
  if (changes.length) {
    progress.account = 'unconfirmed';
    const verified = await saveAndVerify(client, session, changes);
    verified.forEach(({ row }, i) => { changes[i].item = row; });
    progress.account = 'saved';
  } else progress.account = 'unchanged';
  progress.revisions = Object.fromEntries([...records].map(([key, r]) => [key, r.item.revision]));
}

// 只从已回读的版本续发。不携带任何修改指令、令牌或发布文案。
function recovery({ releases }) {
  return { mode: 'preview', actions: releases.map(({ record }) => ({
    actionId: record.item.id, sharedActionId: record.result.sharedActionId, expectedRevision: record.item.revision,
    expectedShareRevision: record.result.shareRevision, expectedMetadataVersion: record.result.metadataVersion,
    expectedArtifactHash: record.result.artifactHash,
  })) };
}

async function publishBatch(client, session, { records, releases }, progress, requireNew = true) {
  for (const { record, scope, submission } of releases) {
    await checkBatch(client, session, records, progress.revisions);
    const receipt = await publish(client, scope, submission, (id) => { progress.pendingShare = id; });
    // 无条件重发可取回当前修订的丢失回执。更早的回执永远不能确认本次分享。
    const previous = record.result.shareRevision;
    if (receipt.revision < previous || (requireNew && receipt.revision === previous)) {
      throw new Problem(409, '未确认新的分享修订，请先核对远端记录。');
    }
    progress.published.push(receipt);
    progress.recovery.actions.shift();
    delete progress.pendingShare;
  }
  delete progress.recovery;
}

// 摘要用于比对两次预览，不是凭据。绑定原文件、已收回执和剩余分享的来源及完整发布正文。
// 重启后仍须在当前账号重新读取、逐项核对，发布另行确认。
function releaseProofs(client, batch) {
  return new Map(batch.releases.map(({ scope, submission }) => [
    scope.draft.preview.id, hash([scope.draft.remoteSource, releaseBody(scope, submission, client.version)]),
  ]));
}

function checkpoint(request, { account, revisions, published, publishedChecks, pendingShare, recovery }, proofs) {
  const parts = [request, account, revisions, published, pendingShare,
    recovery, recovery.actions.map((row) => proofs.get(row.sharedActionId))];
  // 保留旧进度的摘要算法。新进度删除或替换已发项的证据后，旧算法也无法通过。
  if (publishedChecks) parts.push(publishedChecks);
  return hash(parts);
}

async function publishTracked(client, session, batch, progress, request, requireNew = true) {
  // 发布后草稿会被消费，必须在此之前提取每一份正文摘要。
  const proofs = request && releaseProofs(client, batch);
  const previous = progress.published.length;
  const checks = request && batch.releases.map(({ record, scope }) => ({
    artifactHash: record.result.artifactHash, isPublic: record.result.isPublic,
    sourceRequired: !!scope.draft.remoteSource,
  }));
  try {
    await publishBatch(client, session, batch, progress, requireNew);
  } finally {
    if (proofs && progress.recovery?.actions.length) {
      const confirmed = progress.published.length - previous;
      // 只记录获得新修订回执的项，旧批次缺失的证据不能用今天的正文补写。
      if (confirmed && (!previous || progress.publishedChecks)) {
        progress.publishedChecks = [...(progress.publishedChecks ?? []), ...checks.slice(0, confirmed)];
      }
      progress.checkpoint = checkpoint(request, progress, proofs);
    } else {
      delete progress.checkpoint;
      delete progress.publishedChecks;
    }
  }
}

export function resumeBatch(input) {
  fields(input, ['request', 'progress']);
  try {
    return manifestResume(reviewedUpdate(input.request), input.progress);
  } catch (error) {
    throw invalid(error.message);
  }
}

// 仅清单生成的严格更新文件支持跨会话复核。普通动作编辑沿用原接口。
function trackedRequest(input) {
  if (!input.expectedPlan) return null;
  try { return reviewedUpdate({ ...input, mode: 'preview' }); }
  catch (error) {
    if (error instanceof Problem) return null;
    throw error;
  }
}

async function checkPublished(client, session, request, progress) {
  checkRevisions(session, progress.revisions);
  const { published, publishedChecks } = progress;
  if (!publishedChecks) {
    // 旧版记录没有保存发布物摘要，仍核实全部账号修订和分享来源。
    for (const [i, { id, revision }] of published.entries()) {
      const remote = await client.publishingState(session, id);
      if (!remote) throw outdated();
      shareVersions(remote, id, request.actions[i].actionId, revision);
    }
    return;
  }
  // 从当前账号重新嵌入公共子程序，但绝不对已发动作重放修改或提交分享。
  const actions = published.map(({ id, revision }, i) => ({
    actionId: request.actions[i].actionId, sharedActionId: id,
    expectedShareRevision: revision, expectedArtifactHash: publishedChecks[i].artifactHash,
  }));
  const batch = await prepare(client, session, { actions, mode: 'preview' });
  for (const [i, { record, scope }] of batch.releases.entries()) {
    const { sourceRequired, isPublic } = publishedChecks[i];
    if ((sourceRequired && !scope.draft.remoteSource) || record.result.isPublic !== isPublic) throw outdated();
  }
  if (batch.result.items.some((item) => item.changes.length || progress.revisions[item.key] !== item.revision)) {
    throw outdated();
  }
}

// 只有 apply 能进入账号写回。离线处理记录只能触发复核，无法恢复保存票据。
export async function manifestStep(client, token, step, { request, progress, plan }) {
  const session = { token };
  await refresh(client, session, { full: true });
  if (step === 'apply') {
    const batch = await prepare(client, session, request, true);
    await saveBatch(client, session, batch, progress);
    progress.recovery = recovery(batch);
    progress.checkpoint = checkpoint(request, progress, releaseProofs(client, batch));
  }
  // 同会话复核和确认也可能间隔数分钟。每次续发都核对已完成项，但只提交剩余项。
  await checkPublished(client, session, request, progress);
  // 连同原始入口和版本要求复算。任何仍需修改的资源都会使续发失败。
  const actions = progress.recovery.actions.map((row, i) => ({
    ...request.actions[progress.published.length + i], ...row,
  }));
  const input = { mode: 'preview', actions, changeLog: request.changeLog, expectedPlan: plan };
  const batch = await prepare(client, session, input);
  if (batch.result.items.some((item) => item.changes.length || progress.revisions[item.key] !== item.revision)
      || progress.checkpoint !== checkpoint(request, progress, releaseProofs(client, batch))) {
    throw new Problem(409, '处理记录、更新文件或云端内容已变化，请重新核对。');
  }
  for (const { record, scope } of batch.releases) record.result.shareTitle = scope.draft.preview.title;
  if (step === 'publish' || step === 'resumePublish') {
    await publishTracked(client, session, batch, progress, request);
  }
  return batch.result;
}

export async function updateActions(client, authorization, input) {
  const auth = /^(Bearer|QuickerToken) ([^\s,]+)$/i.exec(authorization ?? '');
  if (!auth) throw new Problem(401, '请在 Authorization 请求头提供 Quicker 账号令牌。');
  const manifest = input?.mode === 'manifest' ? manifestPlan(input) : null;
  const resume = input?.resume !== undefined;
  if (resume) {
    fields(input, ['mode', 'resume', 'expectedPlan']);
    if (!['preview', 'publish'].includes(input.mode) || (input.mode === 'publish' && !input.expectedPlan)) {
      throw invalid('续发请先预览，发布时提供新的计划摘要。');
    }
  }
  const mode = resume ? input.mode : manifest ? 'manifest' : input?.mode === 'compile' ? 'compile' : validate(input);
  const saved = resume && resumeBatch(input.resume);
  const progress = saved ? saved.progress : { account: 'untouched', published: [] };
  let session;
  try {
    // 不读取或建立工作台会话，不把令牌、目录或动作正文写入本机。
    session = auth[1].toLowerCase() === 'bearer' ? { token: auth[2] } : await client.authenticate({ token: auth[2] });
    if (manifest) return await inspectBatch(client, session.token, manifest);
    if (mode === 'compile') return await previewSource(client, session.token, input);
    if (saved) {
      const result = await manifestStep(client, session.token, mode === 'publish' ? 'resumePublish' : 'resume',
        { ...saved, plan: input.expectedPlan });
      return { mode, ...result, ...progress };
    }
    await refresh(client, session, { full: true });
    const batch = await prepare(client, session, input);
    const { result } = batch;
    if (mode === 'template') {
      return { mode, ...progress, request: result.request };
    }
    if (mode === 'apply' || mode === 'publish') {
      const request = trackedRequest(input);
      await saveBatch(client, session, batch, progress);
      if (request || mode === 'publish') progress.recovery = recovery(batch);
      if (request && mode === 'apply') progress.checkpoint = checkpoint(request, progress, releaseProofs(client, batch));
      if (mode === 'publish') {
        const requireNew = input.expectedPlan !== undefined || input.actions.some((action) =>
          ['expectedRevision', 'expectedShareRevision', 'expectedMetadataVersion', 'expectedArtifactHash']
            .some((key) => action[key] !== undefined));
        await publishTracked(client, session, batch, progress, request, requireNew);
      }
    }
    return { mode, ...result, ...progress };
  } catch (error) {
    if (!(error instanceof Problem)) error = new Problem(500, '处理动作更新时出错。');
    if ([auth[2], session?.token].some((s) => s && error.message.includes(s))) {
      error = new Problem(error.status, 'Quicker 拒绝了本次操作。');
    }
    if (progress.account !== 'untouched') error.progress = progress;
    throw error;
  }
}
