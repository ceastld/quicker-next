import { createHash } from 'node:crypto';
import { refresh, requireItem, outdated } from './cache.mjs';
import { field, guid, parseObject, Problem, text } from './quicker.mjs';
import { prepareProgram, saveAndVerify } from './program-service.mjs';
import { preparePublish, releaseBody, publish } from './publishing.mjs';
import { fields, patchAction, releaseSource } from './action-patch.mjs';

// PowerShell 等调用端可能在两次运行之间改变 JSON 属性顺序。
const hash = (value) => createHash('sha256').update(JSON.stringify(value, (_, v) =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, v[key]])) : v)).digest('hex');
const invalid = (message) => new Problem(400, message);

function validate(input) {
  fields(input, ['actions', 'mode', 'changeLog', 'expectedPlan']);
  const { mode = 'preview', actions, changeLog } = input;
  if (!['preview', 'apply', 'publish'].includes(mode) || !Array.isArray(actions)
      || !actions.length || actions.length > 20) throw invalid('请指定操作模式和 1 至 20 个动作。');
  if ((changeLog !== undefined && (typeof changeLog !== 'string' || changeLog.length > 2000))
      || (mode === 'publish' && !text(changeLog))) throw invalid('发布更新需要 1 至 2000 字的更新日志。');
  const ids = new Set(), shares = new Set();
  let clipVersion;
  for (const action of actions) {
    fields(action, ['actionId', 'sharedActionId', 'expectedRevision', 'expectedShareRevision', 'expectedMetadataVersion',
      'expectedArtifactHash',
      'presentation', 'contextMenuData', 'requireVariables', 'defaults', 'variables', 'steps', 'clipHost']);
    const id = guid(action.actionId), share = guid(action.sharedActionId);
    if (!id || ids.has(id) || (share && shares.has(share))
        || (!share && (mode === 'publish' || ['sharedActionId', 'expectedShareRevision', 'expectedMetadataVersion',
          'expectedArtifactHash'].some((key) => action[key] !== undefined)))) {
      throw invalid('请检查动作 ID 和分享 ID，不能重复，发布时必须同时提供。');
    }
    ids.add(id);
    if (share) shares.add(share);
    if (action.clipHost !== undefined) {
      if (clipVersion && action.clipHost?.version !== clipVersion) throw invalid('同一批次的 Clip 宿主版本必须一致。');
      clipVersion = action.clipHost?.version;
    }
  }
  return mode;
}

async function prepare(client, session, input) {
  const records = new Map(), targets = [];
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
    const share = guid(action.sharedActionId);
    const binding = field(field(record.value, 'sharedActionInfo'), 'sharedActionId');
    if (share && binding && guid(binding) !== share) throw new Problem(409, '分享 ID 与账号动作不匹配。');
    if (action.expectedRevision !== undefined && action.expectedRevision !== record.item.revision) throw outdated();
    const patch = await patchAction(record.value, action, load, !!share);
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
  const plan = hash([input.actions, input.changeLog, [...records.values()].map((r) => [r.key, r.item.etag]),
    actions.map(({ sharedActionId, shareRevision, metadataVersion }) => [sharedActionId, shareRevision, metadataVersion])]);
  if (input.expectedPlan !== undefined && input.expectedPlan !== plan) throw outdated();
  return { records, releases, result: { plan, items, actions } };
}

export async function updateActions(client, authorization, input) {
  const auth = /^(Bearer|QuickerToken) ([^\s,]+)$/i.exec(authorization ?? '');
  if (!auth) throw new Problem(401, '请在 Authorization 请求头提供 Quicker 账号令牌。');
  const mode = validate(input);
  const progress = { account: 'untouched', published: [] };
  let session;
  try {
    // 不读取或建立工作台会话，不把令牌、目录或动作正文写入本机。
    session = auth[1].toLowerCase() === 'bearer' ? { token: auth[2] } : await client.authenticate({ token: auth[2] });
    await refresh(client, session, { full: true });
    const { records, releases, result } = await prepare(client, session, input);
    const changes = [...records.values()].filter((r) => r.changed);
    if (mode !== 'preview') {
      const check = async () => {
        await refresh(client, session);
        for (const r of records.values()) r.item = requireItem(session, r.key, r.item.etag);
      };
      await check();
      if (changes.length) {
        progress.account = 'unconfirmed';
        const verified = await saveAndVerify(client, session, changes);
        verified.forEach(({ row }, i) => { changes[i].item = row; });
        progress.account = 'saved';
      } else progress.account = 'unchanged';
      progress.revisions = Object.fromEntries([...records].map(([key, r]) => [key, r.item.revision]));
      if (mode === 'publish') {
        // 已回读成功的账号内容即为续发来源。恢复请求不携带任何修改内容、令牌或发布文案。
        progress.recovery = { mode: 'preview', actions: releases.map(({ record }) => ({
          actionId: record.item.id, sharedActionId: record.result.sharedActionId, expectedRevision: record.item.revision,
          expectedShareRevision: record.result.shareRevision, expectedMetadataVersion: record.result.metadataVersion,
          expectedArtifactHash: record.result.artifactHash,
        })) };
        for (const { scope, submission } of releases) {
          await check();
          progress.pendingShare = scope.draft.preview.id;
          const receipt = await publish(client, scope, submission);
          progress.published.push(receipt);
          progress.recovery.actions.shift();
          delete progress.pendingShare;
        }
        delete progress.recovery;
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
