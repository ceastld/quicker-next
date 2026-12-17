import { field, guid, parseObject, Problem } from './quicker.mjs';
import { refresh, requireItem, outdated } from './cache.mjs';
import { prepareProgram, programCommand } from './program-service.mjs';
import { preparePublish, releaseBody, publish } from './publishing.mjs';
import { bindRelease, proof, recheck } from './release-verification.mjs';

const invalid = () => new Problem(400, '请核对动作 ID、版本和预览参数。');
const denied = () => new Problem(403, '请在 MCP 工作台的 API 密钥中授权当前账号密钥。独立密钥仅支持草稿。');
const expired = () => new Problem(409, '预览已失效或未确认，请重新预览。');
const summary = ({ id, title, revision, etag }) => ({ actionId: id, title, revision, etag });
const publishTools = new Set(['prepare_publish', 'publish_action']);

function draftAt(store, space, args) {
  const row = store.get(space, args.draftId);
  if (row.revision !== args.draftRevision) throw new Problem(409, '草稿已更新，请先用 get_action 获取最新版本。');
  return row;
}

// 只替换计划能表达的部分，保留子程序、图标、分享绑定及原始数字精度。
function mergePlan(raw, action) {
  const value = parseObject(raw, true);
  const payload = field(value, 'operationPayload'), presentation = field(value, 'presentation');
  if (field(value, 'operationType') !== 'xAction' || field(payload, 'payloadType') !== 'xAction' ||
      !presentation || typeof presentation !== 'object' || Array.isArray(presentation)) {
    throw new Problem(422, '只有组合动作可从草稿更新。其他动作请读取原生 JSON 后修改。');
  }
  for (const [to, from, names] of [[presentation, action.presentation, ['title', 'description']],
    [payload, action.operationPayload, ['variables', 'steps']]]) {
    for (const name of names) to[Object.keys(to).find(k => k.toLowerCase() === name) ?? name] = from[name];
  }
  return JSON.stringify(value);
}

async function prepareSave(store, space, client, work, grant, args) {
  const { draftId, draftRevision, actionId, etag, content } = args;
  const create = actionId === undefined;
  if (create !== (etag === undefined) || (!create && !guid(actionId)) ||
      (content === undefined ? !guid(draftId) || !draftRevision : create || draftId || draftRevision)) throw invalid();
  grant.save = null;
  const row = draftId && draftAt(store, space, args);
  let input;
  if (create) {
    input = { create: true, content: JSON.stringify(row.action) };
  } else {
    await refresh(client, work);
    const key = '1:' + guid(actionId);
    const item = requireItem(work, key, etag);
    input = { key, etag, content: content ?? mergePlan(await client.readItem(work, item), row.action) };
  }
  const { key, ticket, expires, preview } = await programCommand(client, work, 'prepare', input);
  grant.save = { ticket, expires, draftId, draftRevision };
  return { operation: create ? 'create' : 'update', actionId: key.slice(2), ticket, expires, preview,
    warnings: row ? row.warnings : [], ...(draftId && { draftId, draftRevision }) };
}

async function publication(client, work, grant, args, prepare) {
  const id = guid(args.actionId);
  if (!id) throw invalid();
  await refresh(client, work);
  const key = '1:' + id, item = requireItem(work, key, args.etag);
  const raw = await client.readItem(work, item);
  prepareProgram(item, raw, raw, { allowUnchanged: true });
  const info = field(parseObject(raw), 'sharedActionInfo');
  if (info != null && !guid(field(info, 'sharedActionId'))) throw outdated();
  // 查询状态不替换用户正在确认的发布预览。
  const isolated = { ...work, draft: null };
  const p = await preparePublish(client, isolated, key);
  const status = { actionId: id, etag: item.etag, sharedActionId: p.id, revision: p.revision,
    bound: Boolean(info), title: p.title, description: p.description, isPublic: p.isPublic, dependencies: p.dependencies,
    ...(p.revision && { url: 'https://getquicker.net/Sharedaction?code=' + p.id }) };
  if (!prepare) return status;
  grant.release = null;
  if (args.expectedRevision !== p.revision) throw new Problem(409, '分享版本已变化，请重新调用 get_publication。');
  const submission = { draftId: p.draftId, title: args.title ?? p.title, description: args.description ?? p.description,
    changeLog: args.changeLog, isPublic: args.isPublic };
  isolated.draft.sourceTag = item.etag;
  releaseBody(isolated, { ...submission, includeDependencies: true }, client.version);
  const expires = Date.now() + 180000;
  grant.release = { ticket: p.draftId, expires, submission, draft: isolated.draft, bound: Boolean(info) };
  return { ...status, operation: p.revision ? 'update' : 'publish', ticket: p.draftId, expires,
    title: submission.title.trim(), description: submission.description.trim(), changeLog: submission.changeLog?.trim() ?? '',
    wasPublic: p.isPublic, isPublic: submission.isPublic, artifactHash: p.artifactHash, bytes: p.bytes };
}

async function applyRelease(client, work, grant, args, guard) {
  const pending = grant.release;
  if (!pending || pending.ticket !== args.ticket || !args.confirmed || pending.expires <= Date.now()) throw expired();
  const { draft, submission, bound } = pending;
  const input = { ...submission, includeDependencies: args.includeDependencies === true };
  work.draft = draft;
  releaseBody(work, input, client.version);
  await recheck(client, work, draft);
  // 丢回执只允许按原 ticket 和原始正文重试，同一次提交使用同一幂等键。
  const result = await publish(client, work, input, () => guard(pending));
  grant.release = null;
  const receipt = { actionId: draft.originalId, sharedActionId: result.id, revision: result.revision,
    url: result.url, isPublic: input.isPublic };
  if (result.revision !== draft.preview.revision + 1) return { ...receipt, verification: 'unconfirmed' };
  const submitted = { ...draft, remote: null };
  if (!bound) {
    const binding = await bindRelease(client, work, submitted, result.revision, input.isPublic);
    return { ...receipt, ...binding, ...(binding.binding === 'saved' && { etag: requireItem(work, draft.preview.sourceKey).etag }),
      verification: binding.binding === 'saved' ? 'verified' : 'unconfirmed' };
  }
  try {
    const { reviewState } = await proof(client, work, submitted, result.revision, input.isPublic);
    return { ...receipt, reviewState, verification: 'verified' };
  } catch {
    return { ...receipt, verification: 'unconfirmed' };
  }
}

// 短授权只引用当前网页登录。独立授权的凭据只在处理请求时解密，预览始终只保留在内存中。
export function mcpAccounts(store, sessions, client, origin) {
  const grants = new Map();
  const managementUrl = origin + '/?view=mcp&tab=keys';
  function logout(sessionId) {
    if (!sessionId) return;
    for (const [id, grant] of grants) if (grant.sessionId === sessionId) grants.delete(id);
  }
  function prune() {
    const now = Date.now();
    for (const [id, grant] of grants) {
      if (grant.expires <= now || (grant.version && store.grantInfo(id)?.version !== grant.version)) grants.delete(id);
      if (grant.release?.expires <= now) grant.release = null;
      if (grant.save?.expires <= now) {
        grant.save = null;
        grant.work = {};
      }
    }
  }
  function access(space) {
    let grant = grants.get(space);
    const saved = store.grantInfo(space);
    if (saved?.version !== grant?.version) {
      if (!saved) return void grants.delete(space);
      grant = { ...saved, work: {} };
      grants.set(space, grant);
    }
    if (!grant) return;
    if (grant.expires <= Date.now()) return void grants.delete(space);
    return { scope: grant.scope, expires: grant.expires, days: grant.days ?? 0 };
  }
  function manage(sessionId, session, action, input) {
    if (action === 'authorize') {
      const { id, scope, confirmed, days = 0, mcpKey } = input;
      if (!['draft', 'save', 'publish'].includes(scope) || confirmed !== true || ![0, 30, 90].includes(days)
          || (scope === 'draft' && days)) throw invalid();
      const slot = store.manage(session.accountId, 'list', {}).spaces.find(s => s.id === id);
      if (!slot) throw denied();
      if (days) {
        store.saveGrant(session, id, scope, days, mcpKey);
      } else {
        store.clearGrant(id);
        if (scope === 'draft') grants.delete(id);
        else grants.set(id, { sessionId, label: slot.label, scope, expires: Math.min(slot.expires, session.expiresAt), work: {} });
      }
      return { access: access(id) ?? { scope: 'draft' } };
    }
    const result = store.manage(session.accountId, action, input);
    if (action === 'revoke') grants.delete(input.id);
    if (action === 'list') {
      result.sessionExpires = session.expiresAt;
      result.accountExpires = Number.isFinite(session.expiry) ? session.expiry : null;
      for (const slot of result.spaces) slot.access = access(slot.id);
    }
    return result;
  }
  async function call(space, authorization, name, args) {
    const active = access(space);
    if (name === 'get_account_access') return { managementUrl, ...(active ? { ...active, label: grants.get(space).label } : { scope: 'draft' }) };
    if (!active || (publishTools.has(name) && active.scope !== 'publish')) throw denied();
    const grant = grants.get(space);
    const guard = pending => {
      if (!access(space) || grants.get(space) !== grant || store.authenticate(authorization) !== space) throw denied();
      if (pending?.expires <= Date.now()) throw expired();
      if (pending?.draftId) draftAt(store, space, pending);
    };
    const run = grant.version
      ? task => sessions.serial('mcp:' + space, () => task(store.openGrant(space, grant.version, authorization)))
      : task => sessions.run(grant.sessionId, task);
    return run(async session => {
      if (!session) {
        logout(grant.sessionId);
        throw denied();
      }
      guard();
      const work = grant.work;
      const save = grant.save;
      const guarded = { ...client };
      for (const method of ['saveProgram', 'createAction', 'submitRelease']) {
        guarded[method] = (...params) => {
          guard(name === 'save_action' ? save : grant.release);
          return client[method](...params);
        };
      }
      Object.assign(work, { token: session.token, accountId: session.accountId, isPro: session.isPro, catalog: session.catalog });
      try {
        switch (name) {
          case 'list_account_actions': {
            await refresh(client, work);
            const query = args.query?.trim().toLowerCase() ?? '', start = args.offset ?? 0;
            const rows = [...work.catalog.items.values()].filter(r => r.type === 1 &&
              (r.id.includes(query) || r.title.toLowerCase().includes(query)));
            return { total: rows.length, actions: rows.slice(start, start + 30).map(summary),
              ...(start + 30 < rows.length && { nextOffset: start + 30 }) };
          }
          case 'get_account_action': {
            if (!guid(args.actionId)) throw invalid();
            await refresh(client, work);
            const item = requireItem(work, '1:' + guid(args.actionId));
            const content = await client.readItem(work, item);
            prepareProgram(item, content, content, { allowUnchanged: true });
            return { ...summary(item), content };
          }
          case 'prepare_save': return await prepareSave(store, space, client, work, grant, args);
          case 'save_action': {
            if (!save || args.ticket !== save.ticket || !args.confirmed) throw expired();
            guard(save);
            grant.save = null;
            const { entry } = await programCommand(guarded, work, 'apply', args);
            return { ...summary(entry), saved: true };
          }
          case 'get_publication': case 'prepare_publish':
            return await publication(client, work, grant, args, name === 'prepare_publish');
          case 'publish_action': return await applyRelease(guarded, work, grant, args, guard);
          default: throw invalid();
        }
      } catch (error) {
        if (error.status === 401) {
          if (grant.version) {
            store.clearGrant(space, grant.version);
            if (grants.get(space) === grant) grants.delete(space);
          } else logout(grant.sessionId);
          throw denied();
        }
        if (error instanceof Problem && session.token && error.message.includes(session.token)) {
          throw new Problem(error.status, 'Quicker 拒绝了本次操作。');
        }
        throw error;
      } finally {
        if (!grant.version) {
          session.catalog = work.catalog;
          if (work.cacheDirty) session.cacheDirty = true;
        }
        for (const key of Object.keys(work)) delete work[key];
      }
    });
  }
  return { manage, call, logout, prune };
}
