import { randomUUID } from 'node:crypto';
import { manifestStep, previewManifest, previewSource, resumeBatch } from './action-update.mjs';
import { Problem } from './quicker.mjs';

// 与普通分享草稿分开，仅存当前会话的一批操作。store.run 已串行化同一浏览器的请求。
const batches = new WeakMap();
const expiry = () => Date.now() + 10 * 60_000;
const stale = () => new Problem(409, '批次已失效或已处理，请先核对账号与分享版本。');

function matches(draft, { request, changed }) {
  if (!draft) return false;
  return request.actions.some((a) => a.sharedActionId === draft.preview.id || a.actionId === draft.originalId)
    || draft.references.some(({ id }) => changed.has('2:' + id));
}

export async function manifestCommand(client, session, step, input) {
  if (step === 'resume') {
    const batch = resumeBatch(input);
    const result = await manifestStep(client, session.token, 'resume', batch);
    const ticket = randomUUID();
    batches.set(session, { ...batch, step: 'publish', ticket, plan: result.plan, changed: new Set(), expires: expiry() });
    return { phase: 'ready', ticket, ...result, ...batch.progress };
  }
  if (step === 'prepare' || step === 'review' || step === 'compile') {
    const preview = step === 'compile' ? await previewSource(client, session.token, input)
      : await previewManifest(client, session.token, input, step === 'review');
    const ticket = randomUUID();
    // 保存前还没有回执。用预览里的变更集保护其他分享草稿依赖的公共子程序。
    const changed = new Set(preview.items.filter((item) => item.changes.length).map((item) => item.key));
    batches.set(session, { step: 'apply', ticket, request: preview.request, changed, expires: expiry(),
      progress: { account: 'untouched', published: [] } });
    return { ...preview, ticket };
  }

  const write = step === 'apply' || step === 'publish';
  if (!input || typeof input.ticket !== 'string' || (write && input.confirmed !== true)
      || Object.keys(input).some((key) => key !== 'ticket' && !(write && key === 'confirmed'))) {
    throw new Problem(400, '请使用本次预览的凭据并分别确认保存和发布。');
  }
  const batch = batches.get(session);
  if (!batch || batch.expires <= Date.now()) throw stale();
  if (step === 'status') {
    if (batch.last !== input.ticket || !batch.response) throw stale();
    return batch.response;
  }
  if (step !== batch.step || input.ticket !== batch.ticket) throw stale();
  const { progress } = batch;
  // 在首次异步请求前消费票据。失败时只允许读取结果或重新核对，不能重放写入。
  batch.last = input.ticket;
  batch.ticket = batch.step = batch.response = null;
  try {
    if (session.draft?.body && matches(session.draft, batch)) {
      throw new Problem(409, '上次发布结果未确认，请先核对原分享。');
    }
    const result = await manifestStep(client, session.token, step,
      step === 'recheck' ? { ...batch, plan: undefined } : batch);
    if (step === 'publish') {
      batch.response = { phase: 'done', ...progress };
    } else {
      batch.ticket = randomUUID();
      batch.step = 'publish';
      batch.plan = result.plan;
      batch.response = { phase: 'ready', ticket: batch.ticket, ...result, ...progress };
    }
    return batch.response;
  } catch (reason) {
    const error = reason instanceof Problem && !reason.message.includes(session.token)
      ? reason : new Problem(500, '处理动作更新时出错。');
    if (progress.recovery?.actions.length) {
      batch.ticket = input.ticket;
      batch.step = 'recheck';
    }
    batch.response = { phase: 'stopped', error: error.message, ...progress };
    error.progress = progress;
    throw error;
  } finally {
    batch.expires = expiry();
    if (progress.account !== 'untouched') {
      if (!session.draft?.body && matches(session.draft, batch)) session.draft = null;
      if (step === 'apply' && progress.account !== 'unchanged') {
        session.catalog = null;
        session.cacheDirty = true;
      }
    }
  }
}
