import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { mockWorkspace } from '../fixtures/workspace.mjs';
import { actionId, programId } from '../fixtures/quicker.mjs';
import { seedReleaseDemo } from '../fixtures/release-demo.mjs';
import clip from '../examples/updates/clip.json' with { type: 'json' };
import rai from '../examples/updates/raishot.json' with { type: 'json' };

const sharedActionId = randomUUID();
const bearer = 'Bearer private-upstream-token';

function seed(site, id, share, payload, extra = {}) {
  site.rows.set(id, { ...site.rows.get(actionId), ItemId: id, ItemData: JSON.stringify({
    id, operationType: 'xAction', operationPayload: { payloadType: 'xAction', ...payload },
    presentation: { title: '原版', icon: 'custom' }, sharedActionInfo: { sharedActionId: share }, ...extra,
  }) });
  site.shares.set(share, { actionId: share, originalActionId: id, asSubProgram: false,
    title: '动作介绍', description: '已有说明', isPublic: true, latestRevision: 10, metadataVersion: 3 });
}

async function setup(t) {
  const site = await mockWorkspace();
  t.after(site.close);
  async function request(body, status = 200, headers = {}) {
    const r = await fetch(site.origin + '/api/v1/actions/update', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: bearer, ...headers },
      body: JSON.stringify(body),
    });
    const raw = await r.text();
    assert.equal(r.status, status, raw);
    assert.equal(r.headers.get('set-cookie'), null);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(raw, /one-shot|private-upstream-token|quicker_session=|operationPayload":\{/);
    return JSON.parse(raw);
  }
  seed(site, actionId, sharedActionId, { variables: [
    { key: 'package_name', defaultValue: 'cea.rustshot' },
    { key: 'launch_mode', defaultValue: 'tray', custom: true },
    { key: 'package_version', defaultValue: '1.0.0' },
  ], steps: [] });
  return { ...site, request };
}

const action = { actionId, sharedActionId, requireVariables: { package_name: 'cea.rustshot' },
  defaults: { package_version: '1.2.0' } };
const update = { actions: [action], changeLog: '更新依赖', mode: 'publish' };
const call = (id, extra = {}) => ({ stepRunnerKey: 'sys:subprogram',
  inputParams: { subProgram: { value: '%%' + id }, ...extra } });

function seedClip(site, ids) {
  const host = randomUUID();
  for (const [id, name, steps] of [[programId, 'CeaCore_Run', [call(host)]], [host, 'ClipHost', []]]) {
    site.rows.set(id, { ...site.rows.get(programId), ItemId: id, ItemData: JSON.stringify({
      id, name, variables: [{ key: 'rust_version', defaultValue: '1.0.0.0' },
        { key: 'rust_launcher_version', defaultValue: '0.31.14.1' }], steps,
    }) });
  }
  return ids.map(({ actionId, sharedActionId, command }) => {
    seed(site, actionId, sharedActionId, { steps: [call(programId, {
      'var:cmd': { value: command }, 'var:handleActionParam': { value: 'true' }, 'var:host_backend': { value: 'rust' },
    })] });
    return { actionId, sharedActionId, clipHost: { version: '1.1.0.0', minimumLauncherVersion: '0.31.14.1',
      updateGlobals: true, command } };
  });
}

test('机器接口只用请求头令牌，拒绝浏览器会话、无效凭据和非白名单字段', async (t) => {
  const s = await setup(t);
  for (const headers of [{ Authorization: '' }, { Authorization: 'Bearer wrong' }]) await s.request(update, 401, headers);
  for (const headers of [{ Origin: s.origin }, { Cookie: 'quicker_session=test' }]) await s.request(update, 403, headers);
  await s.request({ ...update, token: 'ignored' }, 422);
  await s.request({ ...update, actions: [{ ...action, id: randomUUID() }] }, 422);
  await s.request({ ...update, changeLog: '' }, 400);
  await s.request({ ...update, actions: [{ actionId }] }, 400);
  const preview = await s.request({ actions: [action] }, 200, { Authorization: 'QuickerToken one-shot' });
  assert.equal(preview.account, 'untouched');
  assert.equal(s.writes.length, 0);
});

test('用账号动作 ID 生成 Clip 与 RaiShot 的预览模板，保留顺序与三个版本条件', async (t) => {
  const s = await setup(t);
  seedReleaseDemo(s);
  const edits = [clip.actions[1], rai.actions[0], clip.actions[0]];
  const actions = edits.map(({ actionId }) => ({ actionId }));
  const reply = await s.request({ mode: 'template', actions });
  assert.deepEqual(reply, { mode: 'template', account: 'untouched', published: [], request: {
    mode: 'preview', changeLog: '', actions: edits.map(({ actionId, sharedActionId }) => ({
      actionId, sharedActionId, expectedRevision: 7, expectedShareRevision: 4, expectedMetadataVersion: 2,
    })),
  } });
  const request = { ...reply.request, changeLog: '升级剪贴板和截图组件',
    actions: reply.request.actions.map((item, i) => ({ ...item, ...edits[i] })) };
  const preview = await s.request(request);
  assert.deepEqual(preview.actions.map((a) => a.sharedActionId), edits.map((a) => a.sharedActionId));
  assert.equal(preview.actions[0].launcherVersion, '0.31.14.1');
  assert.equal(preview.account, 'untouched');
  const remote = s.shares.get(edits[1].sharedActionId);
  remote.metadataVersion++;
  await s.request({ ...request, mode: 'publish' }, 409);
  assert.equal(s.writes.length, 0);
  assert.equal(s.seen.some((call) => call.input?.artifacts), false);
});

test('模板仅接受已有分享的目标，拒绝越权字段、重复绑定、错配和不确定的版本', async (t) => {
  const s = await setup(t);
  const input = { mode: 'template', actions: [{ actionId }] };
  for (const part of [{ changeLog: '说明' }, { expectedPlan: 'abc' }, { actions: [action] },
    { actions: [{ actionId, expectedRevision: 7 }] }]) await s.request({ ...input, ...part }, 422);
  await s.request({ ...input, actions: Array(21).fill({ actionId }) }, 400);
  await s.request({ ...input, actions: [{ actionId, sharedActionId: randomUUID() }] }, 409);
  await s.request(input, 403, { Origin: s.origin });
  const other = randomUUID();
  seed(s, other, sharedActionId, { steps: [] });
  await s.request({ ...input, actions: [{ actionId }, { actionId: other }] }, 400);
  await s.request(input, 409);
  seed(s, actionId, sharedActionId, { steps: [] }, { sharedActionInfo: null });
  await s.request(input, 400);
  const explicit = { mode: 'template', actions: [{ actionId, sharedActionId }] };
  const reply = await s.request(explicit, 200, { Authorization: 'QuickerToken one-shot' });
  assert.equal(reply.request.actions[0].expectedMetadataVersion, 3);
  const remote = s.shares.get(sharedActionId);
  for (const originalActionId of [undefined, null, '', false, 0]) {
    remote.originalActionId = originalActionId;
    await s.request(explicit, 409);
  }
  remote.originalActionId = actionId;
  remote.metadataVersion = -1;
  await s.request(explicit, 422);
  s.shares.delete(sharedActionId);
  await s.request(explicit, 422);
  assert.equal(s.writes.length, 0);
  assert.equal(s.seen.some((call) => call.input?.artifacts), false);
});

test('只改变远端来源也会使旧计划失效，已有本地绑定的旧分享可重新预览', async (t) => {
  const s = await setup(t);
  const original = await s.request({ ...update, mode: 'preview' });
  const remote = s.shares.get(sharedActionId);
  for (const invalid of [false, 0, 'not-a-guid']) {
    remote.originalActionId = invalid;
    await s.request({ ...update, mode: 'preview' }, 409);
  }
  delete remote.originalActionId;
  await s.request({ ...update, expectedPlan: original.plan }, 409);
  const legacy = await s.request({ ...update, mode: 'preview' });
  assert.notEqual(legacy.plan, original.plan);
  assert.equal(s.writes.length, 0);
  assert.equal(s.seen.some((call) => call.input?.artifacts), false);
  const result = await s.request({ ...update, expectedPlan: legacy.plan });
  assert.equal(result.published[0].revision, 11);
});

test('写回成功但提交前复核失败时，保留未完成项且不声称已发出分享请求', async (t) => {
  const s = await setup(t);
  let reads = 0;
  const get = s.shares.get.bind(s.shares);
  t.mock.method(s.shares, 'get', (id) => {
    const row = get(id);
    if (++reads === 2) return { ...row, originalActionId: null };
    return row;
  });
  const { progress } = await s.request(update, 409);
  assert.equal(reads, 2);
  assert.equal(progress.account, 'saved');
  assert.equal(progress.recovery.actions[0].sharedActionId, sharedActionId);
  assert.equal(Object.hasOwn(progress, 'pendingShare'), false);
  assert.equal(progress.published.length, 0);
  assert.equal(s.seen.some((call) => call.input?.artifacts), false);
});

test('独立服务不开放网页和工作台会话，令牌写回仍走同一接口', async (t) => {
  const s = await mockWorkspace(undefined, { apiOnly: true });
  t.after(s.close);
  for (const path of ['/', '/api/session', '/api/catalog']) {
    const page = await fetch(s.origin + path);
    assert.equal(page.status, 404);
    await page.text();
  }
  seedReleaseDemo(s);
  const template = await fetch(s.origin + '/api/v1/actions/update', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: bearer },
    body: JSON.stringify({ mode: 'template', actions: [{ actionId: rai.actions[0].actionId }] }) });
  assert.equal(template.status, 200);
  assert.equal((await template.json()).request.actions[0].sharedActionId, rai.actions[0].sharedActionId);
  assert.equal(s.writes.length, 0);
  const response = await fetch(s.origin + '/api/v1/actions/update', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: bearer },
    body: JSON.stringify({ mode: 'apply', actions: [{ actionId, presentation: { title: '改名' } }] }) });
  assert.equal((await response.json()).account, 'saved');
  assert.match(s.writes[0].ItemData, /9007199254740993/);
});

test('RaiShot 通过清单升级后再同步源码，只补足最低版本，保留更高版本和启动偏好', async (t) => {
  const s = await setup(t);
  seedReleaseDemo(s);
  const { actionId, sharedActionId } = rai.actions[0];
  const manifest = await s.request({ mode: 'manifest', actions: [{ actionId, role: 'raishot' }],
    changeLog: '更新依赖', raiseMinimum: true, rai: { schema_version: 1, package_name: 'cea.rustshot',
      package_version: '0.4.20', product_version: '0.4.20', architecture: 'windows-x64' } });
  await s.request({ ...manifest.request, mode: 'apply' });
  function sync(version, options = {}) {
    return { mode: 'apply', actions: [{ actionId, sharedActionId, requireVariables: { package_name: 'cea.rustshot' },
      variables: [{ key: 'package_version', defaultValue: version, isLocked: true, keepHigherVersion: true, ...options },
        { key: 'launch_mode', defaultValue: 'region', preserveDefault: true }] }] };
  }
  const vars = () => JSON.parse(s.rows.get(actionId).ItemData).operationPayload.variables;
  const value = (key) => vars().find((v) => v.key === key);
  await s.request(sync('0.4.18'));
  assert.equal(value('package_version').defaultValue, '0.4.20');
  assert.equal(value('package_version').isLocked, true);
  assert.equal(value('launch_mode').defaultValue, 'tray');
  assert.equal((await s.request(sync('0.4.9'))).account, 'unchanged');
  await s.request(sync('0.4.100'));
  assert.equal(value('package_version').defaultValue, '0.4.100');
  const count = s.writes.length;
  await s.request(sync('0.4.20', { preserveDefault: true }), 422);
  await s.request(sync('0.4.20', { keepHigherVersion: 'true' }), 422);
  for (const v of ['0.04.20', '0.4.2147483648', '0.4.21.0']) await s.request(sync(v), 400);
  const row = s.rows.get(actionId);
  row.ItemData = row.ItemData.replace('0.4.100', 'bad');
  await s.request(sync('0.4.21'), 400);
  assert.equal(s.writes.length, count);
  assert.equal(s.seen.some((v) => v.input?.artifacts), false);
});

test('V2 预览、写回和更新已有分享，保留用户设置，重复执行不重复写回', async (t) => {
  const s = await setup(t);
  const actions = [{ ...action, presentation: { title: 'RaiShot', description: '截图' }, contextMenuData: '菜单',
    variables: [{ key: 'launch_mode', defaultValue: 'region', preserveDefault: true },
      { key: 'added', isLocked: true, defaultValue: 'yes' }],
    steps: [{ stepRunnerKey: 'sys:assign', inputParams: { input: { value: '测试' } } }] }];
  const preview = await s.request({ actions, changeLog: update.changeLog });
  assert.equal(preview.actions[0].shareRevision, 10);
  const { details } = preview.items[0];
  assert.ok(details.some((v) => v.kind === 'variable' && v.key === 'package_version' && v.operation === 'modified'));
  assert.ok(details.some((v) => v.key === 'added' && v.operation === 'added'));
  assert.ok(details.some((v) => v.kind === 'steps' && v.before === 0 && v.after === 1));
  assert.ok(details.some((v) => v.field === 'options.contextMenuData'));
  assert.equal(details.find((v) => v.key === 'package_version').beforeVersion, '1.0.0');
  assert.equal(details.find((v) => v.key === 'package_version').afterVersion, '1.2.0');
  assert.doesNotMatch(JSON.stringify(details), /tray|sys:assign|defaultValue/);
  assert.equal(s.writes.length, 0);
  const result = await s.request({ ...update, actions, expectedPlan: preview.plan });
  assert.equal(result.account, 'saved');
  assert.equal(result.published[0].revision, 11);
  const saved = JSON.parse(s.writes[0].ItemData);
  assert.equal(saved.presentation.icon, 'custom');
  assert.equal(saved.operationPayload.variables[1].defaultValue, 'tray');
  assert.equal(saved.operationPayload.variables[1].custom, true);
  assert.equal(saved.operationPayload.variables[2].defaultValue, '1.2.0');
  assert.equal(saved.operationPayload.variables[3].isLocked, true);
  assert.equal(saved.options.contextMenuData, '菜单');
  const release = s.seen.at(-1).input;
  assert.equal(release.originalActionId, actionId);
  assert.equal(release.metadata.expectedMetadataVersion, 3);
  assert.equal(release.metadata.isPublic, true);
  assert.equal(release.metadata.title, '动作介绍');
  assert.equal(release.artifacts[0].format, 2);
  const artifact = JSON.parse(release.artifacts[0].payload);
  assert.deepEqual(artifact.operationPayload, saved.operationPayload);
  assert.equal(artifact.sharedActionInfo, undefined);
  assert.equal((await s.request({ ...update, actions, mode: 'apply' })).account, 'unchanged');
  assert.equal(s.writes.length, 1);
  assert.equal(s.seen.filter((v) => v.input?.artifacts).length, 1);
});

test('动作或分享错配、预览过期、保护标志与发布格式错误在写回前拦截', async (t) => {
  const s = await setup(t);
  const { plan } = await s.request({ ...update, mode: 'preview' });
  for (const patch of [{ expectedRevision: 2 }, { expectedShareRevision: 1 }, { sharedActionId: randomUUID() }]) {
    await s.request({ ...update, actions: [{ ...action, ...patch }] }, 409);
  }
  await s.request({ ...update, actions: [{ ...action, requireVariables: { package_name: 'other' } }] }, 422);
  await s.request({ ...update, actions: [{ ...action, steps: [{ stepRunnerKey: 'script.csharp' }] }] }, 422);
  const share = s.shares.get(sharedActionId);
  share.metadataVersion++;
  await s.request({ ...update, expectedPlan: plan }, 409);
  share.originalActionId = randomUUID();
  await s.request(update, 409);
  s.shares.clear();
  await s.request(update, 422);
  const row = s.rows.get(actionId);
  row.ItemData = JSON.stringify({ ...JSON.parse(row.ItemData), isProtected: true });
  await s.request(update, 422);
  assert.equal(s.writes.length, 0);
});

test('保存冲突或回读不一致禁止提交，发布异常返回实际完成阶段', async (t) => {
  const s = await setup(t);
  s.options.saveConflict = true;
  await s.request(update, 409);
  s.options.saveConflict = false;
  s.options.mismatch = true;
  assert.equal((await s.request(update, 502)).progress.account, 'unconfirmed');
  assert.equal(s.seen.some((v) => v.input?.artifacts), false);
  const b = await setup(t);
  b.options.loseReceipt = true;
  const failed = await b.request(update, 502);
  assert.equal(failed.progress.account, 'saved');
  assert.equal(failed.progress.pendingShare, sharedActionId);
  const retry = await b.request(update);
  assert.equal(retry.account, 'unchanged');
  assert.equal(retry.published[0].revision, 11);
  assert.equal(b.writes.length, 1);
  assert.equal(new Set(b.seen.filter((v) => v.input?.artifacts).map((v) => v.input.idempotencyKey)).size, 1);
});

test('指定计划或任一版本条件时，同一幂等回执不能算作新发布', async (t) => {
  const s = await setup(t);
  const first = await s.request(update);
  const preview = await s.request({ ...update, mode: 'preview' });
  const [{ shareRevision, metadataVersion, artifactHash }] = preview.actions;
  assert.equal(shareRevision, first.published[0].revision);
  const expected = { expectedRevision: preview.items[0].revision, expectedShareRevision: shareRevision,
    expectedMetadataVersion: metadataVersion, expectedArtifactHash: artifactHash };
  const conditions = Object.entries(expected).map(([key, value]) => ({ actions: [{ ...action, [key]: value }] }));
  for (const condition of [{ expectedPlan: preview.plan }, ...conditions]) {
    const { progress } = await s.request({ ...update, ...condition }, 409);
    assert.equal(progress.account, 'unchanged');
    assert.deepEqual(progress.published, []);
    assert.equal(progress.pendingShare, sharedActionId);
    assert.equal(progress.recovery.actions[0].expectedShareRevision, shareRevision);
  }
  assert.equal(s.shares.get(sharedActionId).latestRevision, shareRevision);
  assert.equal(s.writes.length, 1);
});

test('即使无版本条件，幂等回执早于当前分享修订时也停止', async (t) => {
  const s = await setup(t);
  await s.request(update);
  const second = await s.request({ ...update, changeLog: '后续版本' });
  assert.equal(second.published[0].revision, 12);
  const { progress } = await s.request(update, 409);
  assert.equal(progress.pendingShare, sharedActionId);
  assert.deepEqual(progress.published, []);
  assert.equal(progress.recovery.actions[0].expectedShareRevision, 12);
  assert.equal(s.shares.get(sharedActionId).latestRevision, 12);
});

test('第二项命中旧回执时，保留第一项成功记录和第二项的续发条件', async (t) => {
  const s = await setup(t);
  const actions = seedClip(s, [{ actionId, sharedActionId, command: 'clip toggle' },
    { actionId: randomUUID(), sharedActionId: randomUUID(), command: 'menu' }]);
  const pending = actions[1].sharedActionId;
  await s.request({ ...update, actions: [actions[1]] });
  const preview = await s.request({ ...update, actions, mode: 'preview' });
  const { progress } = await s.request({ ...update, actions, expectedPlan: preview.plan }, 409);
  assert.deepEqual(progress.published.map((r) => r.id), [sharedActionId]);
  assert.equal(progress.pendingShare, pending);
  assert.deepEqual(progress.recovery.actions.map((a) => a.sharedActionId), [pending]);
  assert.equal(progress.recovery.actions[0].expectedShareRevision, 11);
  assert.equal(s.shares.get(sharedActionId).latestRevision, 11);
  assert.equal(s.shares.get(pending).latestRevision, 11);
});

test('Clip 两个入口共享子程序，只更新一次宿主版本，发布时逐级嵌入 V2 快照', async (t) => {
  const s = await setup(t);
  const actions = seedClip(s, [{ actionId, sharedActionId, command: 'clip toggle' },
    { actionId: randomUUID(), sharedActionId: randomUUID(), command: 'menu' }]);
  const spec = actions[1].clipHost;
  for (const patch of [{ command: 'wrong' }, { minimumLauncherVersion: '0.31.14.2' }, { updateGlobals: false }]) {
    await s.request({ ...update, actions: [actions[0], { ...actions[1], clipHost: { ...spec, ...patch } }] }, 422);
  }
  assert.equal(s.writes.length, 0);
  const r = await s.request({ ...update, actions });
  assert.equal(r.published.length, 2);
  assert.equal(s.writes.length, 2);
  assert.ok(s.writes.every((v) => v.ItemType === 2));
  assert.match(s.rows.get(actionId).ItemData, /%%/);
  const submitted = s.seen.filter((v) => v.input?.artifacts);
  assert.equal(submitted.length, 2);
  for (const release of submitted) {
    const raw = release.input.artifacts[0].payload;
    assert.doesNotMatch(raw, /%%/);
    const { steps, subPrograms } = JSON.parse(raw).operationPayload;
    assert.equal(steps[0].inputParams.subProgram.value, 'CeaCore_Run');
    assert.equal(subPrograms[0].steps[0].inputParams.subProgram.value, 'ClipHost');
    assert.equal(subPrograms.length, 2);
    for (const sub of subPrograms) {
      assert.equal(sub.variables[0].defaultValue, '1.1.0.0');
      assert.equal(sub.variables[1].defaultValue, '0.31.14.1');
    }
  }
});

test('Clip 官方发布对两个共享子程序都只允许升级，同版可复核，普通编辑仍能回退', async (t) => {
  const s = await setup(t);
  const actions = seedClip(s, [{ actionId, sharedActionId, command: 'clip toggle' },
    { actionId: randomUUID(), sharedActionId: randomUUID(), command: 'menu' }]);
  const official = actions.map((row) => ({ ...row, clipHost: { ...row.clipHost, upgradeOnly: true } }));
  const input = { mode: 'preview', actions: official, changeLog: '更新宿主依赖' };
  const plan = (await s.request(input)).plan;
  const programs = [...s.rows.values()].filter((r) => r.ItemType === 2);
  assert.equal(programs.length, 2);
  for (const row of programs) {
    const original = row.ItemData;
    const data = JSON.parse(original);
    data.variables[0].defaultValue = '1.10.0.0';
    row.ItemData = JSON.stringify(data);
    await s.request(input, 422);
    await s.request({ ...input, mode: 'publish', expectedPlan: plan }, 422);
    await s.request({ ...input, actions });
    row.ItemData = original;
  }
  await s.request({ ...input, actions: [actions[0], official[1]] }, 400);
  await s.request({ ...input, actions: [{ ...official[0], clipHost: { ...official[0].clipHost, upgradeOnly: 'false' } }] }, 422);
  assert.equal(s.writes.length, 0);
  assert.equal(s.seen.some((r) => r.input?.artifacts), false);
  const result = await s.request({ ...input, mode: 'publish', expectedPlan: plan });
  assert.equal(result.published.length, 2);
  const again = await s.request(input);
  assert.ok(again.items.every((row) => !row.changes.length));
  assert.equal(s.writes.length, 2);
});

test('第二个分享发生冲突时返回已完成的账号修订和第一个发布回执', async (t) => {
  const s = await setup(t);
  const actions = seedClip(s, [{ actionId, sharedActionId, command: 'clip toggle' },
    { actionId: randomUUID(), sharedActionId: randomUUID(), command: 'menu' }]);
  s.options.conflictId = actions[1].sharedActionId;
  const { progress } = await s.request({ ...update, actions }, 409);
  assert.equal(progress.account, 'saved');
  assert.equal(progress.revisions['2:' + programId], 8);
  assert.deepEqual(progress.published.map((r) => r.id), [sharedActionId]);
  assert.equal(progress.pendingShare, actions[1].sharedActionId);
  assert.equal(progress.recovery.actions.length, 1);
  const pending = progress.recovery.actions[0];
  assert.equal(pending.actionId, actions[1].actionId);
  assert.equal(pending.expectedRevision, 7);
  assert.doesNotMatch(JSON.stringify(progress.recovery), /clipHost|token|changeLog|rust_version|steps/);
  s.options.conflictId = null;
  const retry = { ...progress.recovery, changeLog: update.changeLog };
  const review = await s.request(retry);
  assert.ok(review.items.every((v) => !v.changes.length));
  for (const patch of [{ expectedArtifactHash: '0'.repeat(64) }, { expectedMetadataVersion: 50 }]) {
    await s.request({ ...retry, mode: 'publish', actions: [{ ...pending, ...patch }] }, 409);
  }
  const result = await s.request({ ...retry, mode: 'publish', expectedPlan: review.plan });
  assert.equal(result.account, 'unchanged');
  assert.deepEqual(result.published.map((v) => v.id), [pending.sharedActionId]);
  assert.equal(s.writes.length, 2);
  assert.equal(s.seen.filter((v) => v.input?.artifacts && v.input.actionId === sharedActionId).length, 1);
  await s.request({ ...retry, mode: 'publish' }, 409);
});

test('Clip 动作已内嵌子程序时只改该动作，保护标志阻止整个批次', async (t) => {
  const s = await setup(t);
  const [entry] = seedClip(s, [{ actionId, sharedActionId, command: 'clip toggle' }]);
  const row = s.rows.get(actionId);
  const body = JSON.parse(row.ItemData);
  const root = body.operationPayload;
  const [core, host] = [...s.rows.values()].filter((v) => v.ItemType === 2).map((v) => JSON.parse(v.ItemData));
  root.steps[0].inputParams.subProgram.value = core.name;
  core.steps[0].inputParams.subProgram.value = host.name;
  root.subPrograms = [core, host];
  entry.clipHost.updateGlobals = false;
  host.isProtected = true;
  row.ItemData = JSON.stringify(body);
  await s.request({ ...update, actions: [entry] }, 422);
  assert.equal(s.writes.length, 0);
  delete host.isProtected;
  row.ItemData = JSON.stringify(body);
  await s.request({ ...update, actions: [entry] });
  assert.deepEqual(s.writes.map((r) => r.ItemId), [actionId]);
  assert.equal(JSON.parse(s.writes[0].ItemData).operationPayload.subPrograms[1].variables[0].defaultValue, '1.1.0.0');
});
