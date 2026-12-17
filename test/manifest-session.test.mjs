import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mockWorkspace } from '../fixtures/workspace.mjs';
import { seedReleaseDemo } from '../fixtures/release-demo.mjs';
import { manifestProgress, manifestRequest, manifestResume } from '../public/workspace-api.js';
import config from '../examples/updates/manifest.json' with { type: 'json' };
import clip from '../examples/updates/clip-version.json' with { type: 'json' };
import rai from '../examples/updates/raishot-manifest.json' with { type: 'json' };

const spec = { ...config, clip: [clip], rai };
const confirm = ({ ticket }) => ({ ticket, confirmed: true });
const ids = (actions) => actions.map((a) => a.sharedActionId);
const sent = (site) => site.seen.filter((call) => call.input?.artifacts).map((call) => call.input);
const data = (site, id) => JSON.parse(site.rows.get(id).ItemData);
const variable = (program, key) => program.variables.find((v) => v.key === key).defaultValue;

test('新工作台只接收原始清单和处理记录，重建服务后仍能核实旧回执、发布正文和分享范围', async (t) => {
  const before = await setup(t);
  const preview = await before.post('prepare', spec);
  const saved = await before.post('apply', confirm(preview));
  const shares = ids(saved.actions);
  before.options.conflictId = shares[1];
  const { progress } = await before.post('publish', confirm(saved), 409);
  const input = { request: preview.request, progress };
  const next = await setup(t);
  // 仅还原上游数据，不复制服务端会话、设备 ID、草稿和缓存。
  for (const [key, row] of before.rows) next.rows.set(key, structuredClone(row));
  for (const [key, share] of before.shares) next.shares.set(key, structuredClone(share));
  await next.post('status', { ticket: saved.ticket }, 409);
  await next.post('resume', input, 403, { Origin: 'https://example.invalid' });
  await next.post('resume', input, 403, { 'X-Quicker-Session': '' });
  await next.post('resume', input, 401, { 'X-Quicker-Session': 'another-session' });
  const earlier = next.shares.get(shares[0]);
  earlier.latestRevision++;
  await next.post('resume', input, 409);
  earlier.latestRevision--;
  const pending = next.shares.get(shares[1]);
  for (const [field, value] of [['title', '标题改变'], ['isPublic', !pending.isPublic], ['originalActionId', null]]) {
    const original = pending[field];
    pending[field] = value;
    await next.post('resume', input, 409);
    pending[field] = original;
  }
  assert.deepEqual(sent(next), []);
  const restored = await next.post('resume', input);
  assert.deepEqual(manifestProgress(restored), manifestProgress(progress));
  await next.post('apply', confirm(restored), 409);
  const done = await next.post('publish', confirm(restored));
  assert.deepEqual(done.published.map((r) => r.id), shares);
  assert.deepEqual(sent(next).map((r) => r.actionId), shares.slice(1));
  assert.equal(next.writes.length, 0);
});

test('续发只接受完整队列，拒绝冒领回执、额外写指令、混入凭据和重复字段', async (t) => {
  const s = await setup(t);
  const preview = await s.post('prepare', spec);
  const saved = await s.post('apply', confirm(preview));
  const shares = ids(saved.actions);
  s.options.conflictId = shares[1];
  const { progress } = await s.post('publish', confirm(saved), 409);
  const input = { request: preview.request, progress };
  for (const mutate of [
    (p) => { p.published[0].revision = 4; },
    (p) => { p.published[0].url = 'https://example.org/'; },
    (p) => { p.published[0].id = shares[1]; },
    (p) => { p.publishedChecks[0].extra = 'unexpected'; },
    (p) => { p.publishedChecks[0].artifactHash = 'invalid'; },
    (p) => { p.publishedChecks[0].sourceRequired = 1; },
    (p) => { p.publishedChecks[0].isPublic = 'true'; },
    (p) => { p.publishedChecks.pop(); },
    (p) => { p.pendingShare = shares[2]; },
    (p) => { p.account = 'unconfirmed'; },
    (p) => { p.recovery.actions[0].steps = []; },
    (p) => { p.recovery.actions[0].expectedRevision++; },
    (p) => { p.recovery.actions.pop(); },
    (p) => { p.revisions.token = 1; },
    (p) => { delete p.checkpoint; },
  ]) {
    const bad = structuredClone(input);
    mutate(bad.progress);
    assert.throws(() => manifestResume(bad.request, bad.progress), /不匹配/);
    await s.post('resume', bad, 400);
  }
  await s.post('resume', JSON.stringify(input).replace('"progress":', '"progress":{},"progress":'), 400);
  assert.equal(sent(s).length, 2);
  assert.equal(s.writes.length, 3);
});

async function setup(t) {
  const site = await mockWorkspace();
  t.after(site.close);
  seedReleaseDemo(site);

  async function signIn() {
    const headers = { Origin: site.origin, 'Content-Type': 'application/json' };
    const send = (path, body, extra) => fetch(site.origin + path, {
      method: 'POST', redirect: 'error', headers: { ...headers, ...extra },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    const login = await send('/api/login', { token: 'one-shot' });
    assert.equal(login.status, 200);
    await login.json();
    headers.Cookie = login.headers.get('set-cookie').split(';')[0];
    headers['X-Quicker-Session'] = login.headers.get('x-quicker-session');
    return async (step, body, status = 200, extra) => {
      const path = step.startsWith('/api/') ? step : '/api/publish/manifest/' + step;
      const response = await send(path, body, extra);
      const text = await response.text();
      assert.doesNotMatch(text, /private-upstream-token|one-shot|quicker_session=|"operationPayload":\{/);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      if (status !== null) assert.equal(response.status, status, step + ' ' + text);
      const result = JSON.parse(text);
      return status === null ? { status: response.status, result } : result;
    };
  }
  return { ...site, signIn, post: await signIn() };
}

test('三动作清单分开确认保存与发布，回查两次成功回执均不重复执行', async (t) => {
  const s = await setup(t);
  const preview = await s.post('prepare', spec);
  const shares = ids(preview.request.actions);
  assert.ok(preview.ticket);
  assert.equal(preview.account, 'untouched');
  assert.equal(s.writes.length, 0);
  assert.deepEqual(sent(s), []);

  const saved = await s.post('apply', confirm(preview));
  assert.equal(saved.phase, 'ready');
  assert.ok(saved.ticket && saved.ticket !== preview.ticket);
  assert.equal(saved.account, 'saved');
  assert.deepEqual(saved.published, []);
  assert.deepEqual(ids(saved.actions), shares);
  assert.equal(saved.recovery.mode, 'preview');
  assert.deepEqual(ids(saved.recovery.actions), shares);
  assert.deepEqual(saved.recovery.actions.map((a) => a.expectedRevision), [7, 7, 8]);
  for (const a of saved.recovery.actions) assert.match(a.expectedArtifactHash, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(saved.recovery), /clipHost|defaults|steps|changeLog/);
  assert.deepEqual(await s.post('status', { ticket: preview.ticket }), saved);
  // 两个 Clip 动作共享两个公共子程序，只写这两个程序和截图动作。
  const programs = s.writes.filter((w) => w.ItemType === 2).map((w) => data(s, w.ItemId));
  assert.deepEqual(programs.map((p) => p.name).sort(), ['CeaCore_Run', 'ClipHost']);
  for (const program of programs) assert.equal(variable(program, 'rust_version'), clip.version);
  const photo = data(s, spec.actions[2].actionId).operationPayload;
  assert.equal(variable(photo, 'package_version'), rai.package_version);
  assert.equal(variable(photo, 'launch_mode'), 'tray');
  assert.equal(s.writes.length, 3);
  assert.deepEqual(sent(s), []);

  const done = await s.post('publish', confirm(saved));
  assert.equal(done.phase, 'done');
  assert.equal(done.account, 'saved');
  assert.deepEqual(done.published.map((r) => r.id), shares);
  assert.deepEqual(await s.post('status', { ticket: saved.ticket }), done);
  await s.post('publish', confirm(saved), 409);
  assert.deepEqual(sent(s).map((r) => r.actionId), shares);
  assert.ok(sent(s).every((r) => r.changeLog === spec.changeLog));
  assert.deepEqual(shares.map((id) => s.shares.get(id).latestRevision), [5, 5, 5]);
  assert.equal(s.writes.length, 3);
});

test('清单要求更新日志、同源会话和独立确认，拒绝越步、跨会话或额外字段', async (t) => {
  const s = await setup(t);
  const other = await s.signIn();
  for (const changeLog of [undefined, '', '  ']) await s.post('prepare', { ...spec, changeLog }, 400);
  const preview = await s.post('prepare', spec);
  for (const step of ['prepare', 'apply', 'publish', 'status', 'recheck']) {
    const body = step === 'prepare' ? spec : ['status', 'recheck'].includes(step) ? { ticket: preview.ticket } : confirm(preview);
    await s.post(step, body, 403, { Origin: 'https://example.invalid' });
    await s.post(step, body, 403, { 'X-Quicker-Session': '' });
    await s.post(step, body, 401, { 'X-Quicker-Session': 'wrong-session' });
  }
  await s.post('publish', confirm(preview), 409);
  for (const step of ['apply', 'publish']) {
    const current = step === 'apply' ? preview : await s.post('apply', confirm(preview));
    const { ticket } = current;
    await other(step, confirm(current), 409);
    await other('status', { ticket }, 409);
    for (const confirmed of [undefined, false, 'true']) await s.post(step, { ticket, confirmed }, 400);
    await s.post(step, { ...confirm(current), changeLog: '替换发布说明' }, 400);
    await s.post('status', { ticket, confirmed: true }, 400);
    if (step === 'apply') {
      assert.equal(s.writes.length, 0);
    } else {
      await s.post('apply', confirm(preview), 409);
      await s.post('apply', confirm(current), 409);
      await other('status', { ticket: preview.ticket }, 409);
      assert.equal(s.writes.length, 3);
    }
    assert.deepEqual(sent(s), []);
  }
});

test('重复点击保存、发布各只执行一次，版本未变时不再写回账号', async (t) => {
  const s = await setup(t);
  async function twice(step, previous) {
    const send = () => s.post(step, confirm(previous), null);
    const replies = await Promise.all([send(), send()]);
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
    const ok = replies.find((r) => r.status === 200).result;
    assert.deepEqual(await s.post('status', { ticket: previous.ticket }), ok);
    return ok;
  }
  const ready = await twice('apply', await s.post('prepare', spec));
  const done = await twice('publish', ready);
  assert.equal(done.published.length, 3);
  const next = await s.post('prepare', { ...spec, changeLog: '再次核对版本' });
  const unchanged = await s.post('apply', confirm(next));
  assert.equal(unchanged.account, 'unchanged');
  assert.equal(unchanged.phase, 'ready');
  assert.equal(s.writes.length, 3);
  assert.equal(sent(s).length, 3);
});

async function checkFailedReadback(s, preview) {
  s.options.mismatch = true;
  const failure = await s.post('apply', confirm(preview), 502);
  const status = await s.post('status', { ticket: preview.ticket });
  assert.equal(status.phase, 'stopped');
  assert.equal(status.account, 'unconfirmed');
  assert.equal(status.error, failure.error);
  assert.equal(status.ticket, undefined);
  assert.equal(status.recovery, undefined);
  assert.deepEqual(status.published, []);
  await s.post('recheck', { ticket: preview.ticket }, 409);
  await s.post('apply', confirm(preview), 409);
  await s.post('publish', confirm(preview), 409);
  assert.equal(s.writes.length, 3);
  assert.deepEqual(sent(s), []);
}

test('账号回读失败时终止，原保存票据不能再保存或用于发布', async (t) => {
  const s = await setup(t);
  await checkFailedReadback(s, await s.post('prepare', spec));
});

for (const phase of ['apply', 'publish']) {
  test((phase === 'apply' ? '预览后' : '保存后') + '账号或分享漂移会使旧票据失效', async (t) => {
    const s = await setup(t);
    for (const reason of ['account', 'share', 'metadata', 'dependency']) {
      const preview = await s.post('prepare', spec);
      const previous = phase === 'publish' ? await s.post('apply', confirm(preview)) : preview;
      const share = s.shares.get(preview.request.actions[2].sharedActionId);
      const photo = s.rows.get(spec.actions[2].actionId);
      const host = [...s.rows.values()].find((r) => r.ItemType === 2 && JSON.parse(r.ItemData).name === 'ClipHost');
      const writes = s.writes.length;
      if (reason === 'account') photo.BaseRevision++;
      if (reason === 'share') share.latestRevision++;
      if (reason === 'metadata') share.metadataVersion++;
      if (reason === 'dependency') {
        const body = JSON.parse(host.ItemData);
        body.variables.push({ key: 'drift', type: 0, defaultValue: '另一次修改' });
        host.ItemData = JSON.stringify(body);
        host.BaseRevision++;
      }
      await s.post(phase, confirm(previous), 409);
      await s.post(phase, confirm(previous), 409);
      assert.equal(s.writes.length, writes, reason);
      assert.deepEqual(sent(s), [], reason);
    }
  });
}

test('首次分享丢失回执时只回查进度，不能重发已生效的分享', async (t) => {
  const s = await setup(t);
  const preview = await s.post('prepare', spec);
  const saved = await s.post('apply', confirm(preview));
  s.options.loseReceipt = true;
  const failure = await s.post('publish', confirm(saved), 502);
  const status = await s.post('status', { ticket: saved.ticket });
  assert.equal(status.phase, 'stopped');
  assert.equal(status.error, failure.error);
  assert.equal(status.pendingShare, preview.request.actions[0].sharedActionId);
  assert.deepEqual(status.published, []);
  assert.deepEqual(ids(status.recovery.actions), ids(preview.request.actions));
  assert.equal(s.shares.get(status.pendingShare).latestRevision, 5);
  await s.post('publish', confirm(saved), 409);
  assert.deepEqual(await s.post('status', { ticket: saved.ticket }), status);
  await s.post('recheck', { ticket: saved.ticket }, 409);
  assert.equal(sent(s).length, 1);
  assert.equal(s.writes.length, 3);
});

test('第二项冲突后只复核剩余两项，新票据确认续发时保留已发布的前缀', async (t) => {
  const s = await setup(t);
  const preview = await s.post('prepare', spec);
  const saved = await s.post('apply', confirm(preview));
  const shares = ids(saved.recovery.actions);
  s.options.conflictId = shares[1];
  const { progress } = await s.post('publish', confirm(saved), 409);
  assert.deepEqual(progress.published.map((r) => r.id), shares.slice(0, 1));
  assert.equal(progress.pendingShare, shares[1]);
  assert.deepEqual(progress.recovery.actions, saved.recovery.actions.slice(1));
  s.options.conflictId = null;
  const status = await s.post('status', { ticket: saved.ticket });
  assert.equal(status.phase, 'stopped');
  assert.deepEqual(status.published, progress.published);
  assert.deepEqual(status.recovery, progress.recovery);
  await s.post('publish', confirm(saved), 409);
  assert.deepEqual(sent(s).map((r) => r.actionId), shares.slice(0, 2));
  assert.deepEqual(shares.map((id) => s.shares.get(id).latestRevision), [5, 4, 4]);
  const other = await s.signIn();
  await other('recheck', { ticket: saved.ticket }, 409);
  await s.post('recheck', confirm(saved), 400);
  const checked = await s.post('recheck', { ticket: saved.ticket });
  assert.equal(checked.phase, 'ready');
  assert.ok(checked.ticket && checked.ticket !== saved.ticket);
  assert.deepEqual(ids(checked.actions), shares.slice(1));
  assert.deepEqual(checked.published, progress.published);
  assert.deepEqual(checked.recovery, progress.recovery);
  assert.deepEqual(await s.post('status', { ticket: saved.ticket }), checked);
  await s.post('recheck', { ticket: saved.ticket }, 409);
  await s.post('publish', confirm(saved), 409);
  assert.equal(sent(s).length, 2);
  const done = await s.post('publish', confirm(checked));
  assert.deepEqual(done.published.map((r) => r.id), shares);
  assert.deepEqual(sent(s).map((r) => r.actionId), [shares[0], shares[1], shares[1], shares[2]]);
  assert.deepEqual(shares.map((id) => s.shares.get(id).latestRevision), [5, 5, 5]);
  assert.equal(s.writes.length, 3);
});

test('同一会话重新核对和最终确认时都检查已发布的修订和来源', async (t) => {
  const s = await setup(t);
  const preview = await s.post('prepare', spec);
  const saved = await s.post('apply', confirm(preview));
  const shares = ids(preview.request.actions);
  s.options.conflictId = shares[1];
  const { progress } = await s.post('publish', confirm(saved), 409);
  s.options.conflictId = null;
  const first = s.shares.get(shares[0]);
  const original = structuredClone(first);
  const writes = s.writes.length;
  const stopped = async (step, ticket) => {
    const response = await s.post(step, step === 'publish' ? { ticket, confirmed: true } : { ticket }, null);
    assert.equal(response.status, 409);
    assert.deepEqual(response.result.progress, progress);
    const status = await s.post('status', { ticket });
    assert.equal(status.phase, 'stopped');
    assert.deepEqual(manifestProgress(status), progress);
    assert.deepEqual(sent(s).map((r) => r.actionId), shares.slice(0, 2));
    assert.equal(s.writes.length, writes);
  };
  first.latestRevision++;
  await stopped('recheck', saved.ticket);
  Object.assign(first, original);
  const checked = await s.post('recheck', { ticket: saved.ticket });
  first.originalActionId = preview.request.actions[2].actionId;
  await stopped('publish', checked.ticket);
  Object.assign(first, original);
  const retry = await s.post('recheck', { ticket: checked.ticket });
  const done = await s.post('publish', confirm(retry));
  assert.deepEqual(done.published.map((r) => r.id), shares);
  assert.deepEqual(sent(s).map((r) => r.actionId), [shares[0], shares[1], shares[1], shares[2]]);
  assert.equal(s.writes.length, writes);
});

test('续发也核对已发项的来源、可见性和账号快照，不以相同的分享修订掩盖变化', async (t) => {
  const s = await setup(t);
  const preview = await s.post('prepare', spec);
  const saved = await s.post('apply', confirm(preview));
  const shares = ids(saved.actions);
  // 两个 Clip 入口都已发出，剩余 RaiShot 不再引用它们的公共子程序。
  s.options.conflictId = shares[2];
  const { progress } = await s.post('publish', confirm(saved), 409);
  s.options.conflictId = null;
  const input = { request: preview.request, progress };
  const first = s.shares.get(shares[0]);
  const owner = s.rows.get(saved.actions[0].actionId);
  const dependency = s.rows.get(saved.actions[0].dependencies[0].id);
  const before = s.writes.length;
  const other = await s.signIn();
  for (const [object, key, changed] of [
    [first, 'originalActionId', null],
    [first, 'isPublic', !first.isPublic],
    [owner, 'BaseRevision', owner.BaseRevision + 1],
    [owner, 'ItemData', JSON.stringify({ ...JSON.parse(owner.ItemData), note: '同修订的不同账号正文' })],
    [dependency, 'BaseRevision', dependency.BaseRevision + 1],
    [dependency, 'ItemData', JSON.stringify({ ...JSON.parse(dependency.ItemData), note: '同修订的不同公共子程序' })],
  ]) {
    const previous = object[key];
    object[key] = changed;
    try {
      await other('resume', input, 409);
      await s.post('recheck', { ticket: saved.ticket }, 409);
    } finally { object[key] = previous; }
  }
  assert.deepEqual(sent(s).map((r) => r.actionId), shares);
  assert.equal(s.writes.length, before);
  const ready = await other('resume', input);
  assert.deepEqual(ids(ready.actions), [shares[2]]);
  // 预览后的修改必须在最终确认处再次发现。
  first.isPublic = !first.isPublic;
  await other('publish', confirm(ready), 409);
  first.isPublic = !first.isPublic;
  const result = await other('publish', confirm(await other('recheck', { ticket: ready.ticket })));
  assert.deepEqual(result.published.map((r) => r.id), shares);
  assert.deepEqual(sent(s).map((r) => r.actionId), [...shares, shares[2]]);
  assert.equal(s.writes.length, before);
});

test('新进度不能移除或降级已发项的核对条件，旧分享仍能依靠原有账号绑定', async (t) => {
  const s = await setup(t);
  const legacy = s.shares.get([...s.shares.keys()][0]);
  delete legacy.originalActionId;
  const preview = await s.post('prepare', spec);
  const saved = await s.post('apply', confirm(preview));
  const shares = ids(saved.actions);
  s.options.conflictId = shares[2];
  const { progress } = await s.post('publish', confirm(saved), 409);
  s.options.conflictId = null;
  delete s.shares.get(shares[0]).originalActionId;
  assert.deepEqual(progress.publishedChecks, saved.actions.slice(0, 2).map((action, i) => ({
    artifactHash: action.artifactHash, isPublic: action.isPublic, sourceRequired: i === 1,
  })));
  for (const change of [
    (p) => { delete p.publishedChecks; },
    (p) => { p.publishedChecks[1].sourceRequired = false; },
    (p) => { p.publishedChecks[1].artifactHash = '0'.repeat(64); },
  ]) {
    const changed = structuredClone(progress);
    change(changed);
    await s.post('resume', { request: preview.request, progress: changed }, 409);
  }
  const ready = await s.post('resume', { request: preview.request, progress });
  const done = await s.post('publish', confirm(ready));
  assert.equal(done.publishedChecks, undefined);
  assert.deepEqual(done.published.map((r) => r.id), shares);
  assert.deepEqual(sent(s).map((r) => r.actionId), [...shares, shares[2]]);
});

test('旧版清单进度沿用原摘要核对全部修订，再次中断也只续发剩余分享', async (t) => {
  const before = await setup(t);
  const { request, ticket } = await before.post('prepare', spec);
  const saved = await before.post('apply', confirm({ ticket }));
  const shares = ids(saved.actions);
  before.options.conflictId = shares[1];
  const { progress } = await before.post('publish', confirm(saved), 409);
  // 保留首项发布后的云端状态。在独立的原会话中取到两份剩余的发布正文。
  const s = await setup(t);
  for (const [key, row] of before.rows) s.rows.set(key, structuredClone(row));
  for (const [key, share] of before.shares) s.shares.set(key, structuredClone(share));
  before.options.conflictId = null;
  await before.post('publish', confirm(await before.post('recheck', { ticket: saved.ticket })));
  // 按旧协议从实际提交的字节重建记录，不依赖新版摘要实现。
  const digest = (data) => createHash('sha256').update(JSON.stringify(data, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value)).digest('hex');
  const { account, revisions, published, pendingShare, recovery } = progress;
  const proofs = before.seen.filter((row) => row.input?.artifacts).slice(-2)
    .map(({ input, body }) => digest([input.originalActionId, body]));
  const checkpoint = digest([request, account, revisions, published, pendingShare, recovery, proofs]);
  const input = { request, progress: { account, revisions, published, pendingShare, recovery, checkpoint } };
  const earlier = s.rows.get(request.actions[0].actionId);
  earlier.BaseRevision++;
  await s.post('resume', input, 409);
  earlier.BaseRevision--;
  const ready = await s.post('resume', input);
  s.options.conflictId = shares[2];
  const { progress: partial } = await s.post('publish', confirm(ready), 409);
  assert.equal(partial.publishedChecks, undefined);
  assert.deepEqual(partial.published.map(({ id }) => id), shares.slice(0, 2));
  s.options.conflictId = null;
  const final = await s.post('resume', { request, progress: partial });
  assert.deepEqual(ids(final.actions), [shares[2]]);
  const done = await s.post('publish', confirm(final));
  assert.deepEqual(done.published.map(({ id }) => id), shares);
  assert.deepEqual(sent(s).map((r) => r.actionId), [shares[1], shares[2], shares[2]]);
  assert.equal(s.writes.length, 0);
});

test('网页恢复处理记录后到确认前，已完成分享再次变化则整批停止', async (t) => {
  const s = await setup(t);
  const preview = await s.post('prepare', spec);
  const saved = await s.post('apply', confirm(preview));
  const shares = ids(preview.request.actions);
  s.options.conflictId = shares[2];
  const { progress } = await s.post('publish', confirm(saved), 409);
  assert.equal(progress.published.length, 2);
  s.options.conflictId = null;
  const other = await s.signIn();
  const restored = await other('resume', { request: preview.request, progress });
  s.shares.get(shares[1]).latestRevision++;
  const before = s.writes.length;
  const response = await other('publish', confirm(restored), null);
  assert.equal(response.status, 409);
  assert.deepEqual(response.result.progress, progress);
  assert.deepEqual(sent(s).map((r) => r.actionId), shares);
  assert.equal(s.writes.length, before);
});

test('冲突后公共子程序正文发生变化，即使修订号未变也不能续发', async (t) => {
  const s = await setup(t);
  const saved = await s.post('apply', confirm(await s.post('prepare', spec)));
  s.options.conflictId = saved.recovery.actions[1].sharedActionId;
  await s.post('publish', confirm(saved), 409);
  s.options.conflictId = null;
  const host = [...s.rows.values()].find((r) => r.ItemType === 2 && JSON.parse(r.ItemData).name === 'ClipHost');
  const body = JSON.parse(host.ItemData);
  body.variables.push({ key: 'drift', type: 0, defaultValue: '另一次修改' });
  host.ItemData = JSON.stringify(body);
  await s.post('recheck', { ticket: saved.ticket }, 409);
  const stopped = await s.post('status', { ticket: saved.ticket });
  assert.equal(stopped.phase, 'stopped');
  assert.equal(stopped.published.length, 1);
  assert.equal(stopped.recovery.actions.length, 2);
  assert.equal(sent(s).length, 2);
  assert.equal(s.writes.length, 3);
});

async function loseShareReceipt(s, action) {
  const { items } = await s.post('/api/catalog/refresh', {});
  const { key, etag } = items.find((item) => item.id === action.actionId);
  const draft = await s.post('/api/publish/prepare', { key, etag });
  const fields = { draftId: draft.draftId, title: draft.title, description: draft.description,
    isPublic: draft.isPublic, includeDependencies: true, changeLog: '单独更新此动作' };
  s.options.loseReceipt = true;
  await s.post('/api/publish/submit', fields, 502);
  return { draft, fields };
}

async function replayShare(s, { draft, fields }) {
  assert.equal(sent(s).length, 1);
  const receipt = await s.post('/api/publish/submit', fields);
  assert.equal(receipt.id, draft.id);
  assert.equal(receipt.revision, draft.revision + 1);
  assert.equal(s.shares.get(draft.id).latestRevision, receipt.revision);
  assert.equal(sent(s).length, 2);
  assert.deepEqual(sent(s)[0], sent(s)[1]);
}

test('清单发布不覆盖同一动作尚未收到回执的普通发布草稿', async (t) => {
  const s = await setup(t);
  const saved = await s.post('apply', confirm(await s.post('prepare', spec)));
  const pending = await loseShareReceipt(s, spec.actions[0]);
  await s.post('publish', confirm(saved), 409);
  await replayShare(s, pending);
  assert.equal(s.writes.length, 3);
});

test('中断后分享丢失原有来源，即使正文与修订号不变也不能复核续发', async (t) => {
  const s = await setup(t);
  const saved = await s.post('apply', confirm(await s.post('prepare', spec)));
  const shares = ids(saved.recovery.actions);
  s.options.conflictId = shares[1];
  await s.post('publish', confirm(saved), 409);
  s.options.conflictId = null;
  delete s.shares.get(shares[1]).originalActionId;
  await s.post('recheck', { ticket: saved.ticket }, 409);
  const status = await s.post('status', { ticket: saved.ticket });
  assert.equal(status.phase, 'stopped');
  assert.deepEqual(status.published.map((r) => r.id), shares.slice(0, 1));
  assert.deepEqual(ids(status.recovery.actions), shares.slice(1));
  assert.deepEqual(sent(s).map((r) => r.actionId), shares.slice(0, 2));
  assert.equal(s.writes.length, 3);
});

test('预览替换与十分钟超时均撤销旧票据，不会产生额外写入', async (t) => {
  const s = await setup(t);
  const old = await s.post('prepare', spec);
  const current = await s.post('prepare', spec);
  await s.post('apply', confirm(old), 409);
  const saved = await s.post('apply', confirm(current));
  const later = Date.now() + 601_000;
  t.mock.method(Date, 'now', () => later);
  await s.post('status', { ticket: current.ticket }, 409);
  await s.post('publish', confirm(saved), 409);
  assert.equal(sent(s).length, 0);
  assert.equal(s.writes.length, 3);
});

test('已有内容和日志命中旧幂等回执，网页不将旧修订计为新发布', async (t) => {
  const s = await setup(t);
  async function save() { return s.post('apply', confirm(await s.post('prepare', spec))); }
  const done = await s.post('publish', confirm(await save()));
  assert.equal(done.published.length, 3);
  const again = await save();
  const { progress } = await s.post('publish', confirm(again), 409);
  assert.equal(progress.account, 'unchanged');
  assert.deepEqual(progress.published, []);
  assert.equal(progress.pendingShare, done.published[0].id);
  assert.equal(s.shares.get(progress.pendingShare).latestRevision, 5);
  assert.equal(s.writes.length, 3);
});

// 与 CLI update-manifest 共用输出转换。普通令牌预览只补上服务端返回的计划。
async function previewFile(s, input = spec) {
  assert.ok(['manifest', 'preview'].includes(input.mode));
  const response = await fetch(s.origin + '/api/v1/actions/update', {
    method: 'POST', redirect: 'error', body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer private-upstream-token' },
  });
  const result = await response.json();
  assert.equal(response.status, 200, result.error);
  assert.equal(result.account, 'untouched');
  assert.deepEqual(result.published, []);
  assert.match(result.plan, /^[a-f0-9]{64}$/);
  if (input.mode === 'preview') return { ...input, expectedPlan: result.plan };
  const file = manifestRequest(result, input);
  assert.deepEqual(file, result.request);
  return file;
}

test('网页导入 CLI 更新文件只做预览，重复导入、跨会话和旧票据均不能跳过两次确认', async (t) => {
  const s = await setup(t);
  const other = await s.signIn();
  const file = await previewFile(s);
  await s.post('review', file, 403, { Origin: 'https://example.invalid' });
  await s.post('review', file, 403, { 'X-Quicker-Session': '' });
  await s.post('review', file, 401, { 'X-Quicker-Session': 'wrong-session' });
  const first = await s.post('review', file);
  const preview = await s.post('review', file);
  assert.equal(preview.mode, 'manifest');
  assert.equal(preview.account, 'untouched');
  assert.deepEqual(preview.published, []);
  assert.ok(preview.ticket && preview.ticket !== first.ticket);
  assert.deepEqual(preview.request, file);
  assert.deepEqual(manifestRequest(preview, file), file);
  assert.equal(preview.plan, file.expectedPlan);
  assert.deepEqual(ids(preview.actions), ids(file.actions));
  assert.equal(preview.items.filter((item) => item.changes.length).length, 3);
  await s.post('apply', confirm(first), 409);
  await other('apply', confirm(preview), 409);
  await s.post('apply', { ticket: preview.ticket }, 400);
  await s.post('publish', confirm(preview), 409);
  assert.equal(s.writes.length, 0);
  assert.deepEqual(sent(s), []);

  const saved = await s.post('apply', confirm(preview));
  assert.equal(saved.phase, 'ready');
  assert.equal(saved.account, 'saved');
  assert.ok(saved.ticket && saved.ticket !== preview.ticket);
  // 账号已更新，同一文件过期。导入失败不能撤销既有发布票据。
  await s.post('review', file, 409);
  assert.deepEqual(await s.post('status', { ticket: preview.ticket }), saved);
  await s.post('publish', { ticket: saved.ticket }, 400);
  await other('publish', confirm(saved), 409);
  assert.equal(s.writes.length, 3);
  assert.deepEqual(sent(s), []);
  const done = await s.post('publish', confirm(saved));
  assert.equal(done.phase, 'done');
  assert.deepEqual(done.published.map((r) => r.id), ids(file.actions));
  assert.deepEqual(await s.post('status', { ticket: saved.ticket }), done);
  await s.post('publish', confirm(saved), 409);
  assert.deepEqual(sent(s).map((r) => r.actionId), ids(file.actions));
  assert.ok(sent(s).every((r) => r.changeLog === file.changeLog));
  assert.equal(s.writes.length, 3);
});

test('导入更新文件后账号回读不一致，不能进入发布或续发', async (t) => {
  const s = await setup(t);
  await checkFailedReadback(s, await s.post('review', await previewFile(s)));
});

test('超级菜单发布回执丢失时，导入剪贴板更新不能写入两者共享的子程序', async (t) => {
  const s = await setup(t);
  const [clipboard, menu] = spec.actions;
  const file = await previewFile(s, { mode: 'manifest', actions: [clipboard], clip: [clip],
    allowGlobals: true, changeLog: '只更新剪贴板' });
  const preview = await s.post('review', file);
  assert.deepEqual(preview.actions.map((a) => a.actionId), [clipboard.actionId]);
  const pending = await loseShareReceipt(s, menu);
  assert.notEqual(pending.draft.id, file.actions[0].sharedActionId);
  assert.deepEqual(pending.draft.dependencies.map((d) => d.name).sort(), ['CeaCore_Run', 'ClipHost']);
  assert.deepEqual(pending.draft.dependencies, preview.actions[0].dependencies);
  await s.post('apply', confirm(preview), 409);
  assert.equal(s.writes.length, 0);
  await replayShare(s, pending);
  assert.equal(s.writes.length, 0);
});

test('更新文件仅允许依赖版本更新，非法结构和缺失版本条件不影响已有预览', async (t) => {
  const s = await setup(t);
  const file = await previewFile(s);
  const original = await s.post('prepare', spec);
  for (const patch of [
    { mode: 'publish' }, { mode: 'apply' }, { mode: 'manifest' }, { mode: undefined },
    { expectedPlan: undefined }, { expectedPlan: 'invalid' }, { changeLog: '' }, { actions: [] },
    { token: 'fixture' }, { recovery: { actions: file.actions } }, { confirmed: true },
  ]) await s.post('review', { ...file, ...patch }, 400);
  const [first, menu, shot] = file.actions;
  for (const patch of [
    { steps: [] }, { presentation: { title: '夹带修改' } }, { variables: [] }, { sharedActionId: undefined },
    { expectedRevision: undefined }, { expectedShareRevision: undefined }, { expectedMetadataVersion: undefined },
    { expectedArtifactHash: 'a'.repeat(64) }, { clipHost: { ...first.clipHost, extra: true } },
  ]) await s.post('review', { ...file, actions: [{ ...first, ...patch }, menu, shot] }, 400);
  for (const patch of [
    { defaults: { ...shot.defaults, extra: '1' } }, { requireVariables: { ...shot.requireVariables, extra: '2' } },
    { defaults: { ...shot.defaults, launch_mode: 'capture' } },
  ]) await s.post('review', { ...file, actions: [first, menu, { ...shot, ...patch }] }, 400);
  assert.equal(s.writes.length, 0);
  assert.deepEqual(sent(s), []);
  assert.equal((await s.post('apply', confirm(original))).phase, 'ready');
});

test('更新文件原文含同名或转义后重复的键时不访问上游，原复核票据仍有效', async (t) => {
  const s = await setup(t);
  const file = await previewFile(s);
  const original = await s.post('review', file);
  const requests = s.seen.length;
  const pulls = t.mock.method(s.rows, 'values');
  // 重复字段放在合法值之前。普通 JSON.parse 会覆盖前值，得到原本能通过核对的文件。
  for (const key of ['changeLog', '\\u0063hangeLog']) {
    const raw = '{"' + key + '":"额外说明",' + JSON.stringify(file).slice(1);
    assert.deepEqual(JSON.parse(raw), file);
    await s.post('review', raw, 400);
  }
  assert.equal(pulls.mock.callCount(), 0);
  assert.equal(s.seen.length, requests);
  assert.equal(s.writes.length, 0);
  assert.equal((await s.post('apply', confirm(original))).phase, 'ready');
});

test('更新文件的日志、计划、目标包或任一修订变化均需重新预览', async (t) => {
  const s = await setup(t);
  const file = await previewFile(s);
  const [first, menu, shot] = file.actions;
  await s.post('review', { ...file, changeLog: '另一次发行' }, 409);
  await s.post('review', { ...file, expectedPlan: '0'.repeat(64) }, 409);
  await s.post('review', { ...file, actions: [first, menu, { ...shot, defaults: { package_version: '0.4.21' } }] }, 409);
  for (const key of ['expectedRevision', 'expectedShareRevision', 'expectedMetadataVersion']) {
    await s.post('review', { ...file, actions: [{ ...first, [key]: first[key] + 1 }, menu, shot] }, 409);
  }
  s.shares.get(menu.sharedActionId).metadataVersion++;
  await s.post('review', file, 409);
  assert.equal(s.writes.length, 0);
  assert.deepEqual(sent(s), []);
});

test('普通令牌预览产生有效计划也不能经网页导入降级 Clip 或 RaiShot', async (t) => {
  const s = await setup(t);
  const file = await previewFile(s);
  for (const kind of ['clip', 'rai']) {
    const input = structuredClone(file);
    delete input.expectedPlan;
    for (const action of input.actions) {
      if (kind === 'clip' && action.clipHost) action.clipHost.version = '0.99.0.0';
      if (kind === 'rai' && action.defaults) action.defaults.package_version = '0.4.16';
    }
    const downgraded = await previewFile(s, input);
    assert.notEqual(downgraded.expectedPlan, file.expectedPlan);
    await s.post('review', downgraded, 422);
  }
  assert.equal(s.writes.length, 0);
  assert.deepEqual(sent(s), []);
});
