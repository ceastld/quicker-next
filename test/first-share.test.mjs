import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { actionId, programId } from '../fixtures/quicker.mjs';
import { mockWorkspace } from '../fixtures/workspace.mjs';

const releasePath = '/api/v2/shared-action-releases';
const first = { actionId, mode: 'preview', isPublic: true, title: '初次分享', description: '模拟账号的独立测试动作' };
const publish = (preview) => ({ ...first, mode: 'publish', expectedPlan: preview.plan });

async function setup(t) {
  const site = await mockWorkspace(undefined, { apiOnly: true });
  t.after(site.close);
  const row = site.rows.get(actionId);
  row.ItemData = row.ItemData.replace('"presentation":{', '"presentation":{"icon":"fa:Light_Bolt:#e9bd68",');
  const posts = () => site.seen.filter(({ path, method }) => method === 'POST' && path === releasePath);
  async function request(body, status = 200, headers = {}, route = 'first-share') {
    const response = await fetch(site.origin + '/api/v1/actions/' + route, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer private-upstream-token', ...headers },
    });
    const raw = await response.text();
    assert.equal(response.status, status, raw);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(raw, /private-upstream-token|one-shot|quicker_session=|测试内容|operationPayload/);
    return JSON.parse(raw);
  }
  return { ...site, request, posts };
}

test('首次分享回读 V2 制品并保存账号绑定，后续模板只需账号动作 ID', async (t) => {
  const s = await setup(t);
  s.options.omitOriginalActionId = true;
  const preview = await s.request(first);
  assert.equal(preview.operation, 'publish');
  assert.equal(preview.actionId, actionId);
  assert.equal(preview.catalogRevision, 7);
  assert.match(preview.plan, /^[a-f0-9]{64}$/);
  assert.equal(s.posts().length, 0);
  assert.equal(s.writes.length, 0);

  const { sharedActionId } = preview;
  const result = await s.request(publish(preview));
  assert.equal(result.mode, 'publish');
  assert.equal(result.binding, 'saved');
  assert.equal(result.sharedActionId, sharedActionId);
  assert.equal(result.revision, 1);
  assert.equal(result.reviewState, 1);
  assert.equal(result.url, 'https://getquicker.net/Sharedaction?code=' + sharedActionId);
  assert.equal(s.posts().length, 1);
  const { input } = s.posts()[0];
  assert.equal(input.actionId, sharedActionId);
  assert.equal(input.originalActionId, actionId);
  assert.equal(input.expectedLatestRevision, 0);
  assert.equal(input.metadata.isPublic, true);
  assert.equal(input.metadata.title, first.title);
  assert.equal(input.metadata.description, first.description);
  assert.match(input.artifacts[0].payload, /9007199254740993/);
  assert.ok(s.seen.some(({ method, path }) => method === 'GET' && path === releasePath + '/' + sharedActionId));

  const row = s.rows.get(actionId);
  assert.equal(row.BaseRevision, 8);
  assert.match(row.ItemData, /9007199254740993/);
  assert.match(row.ItemMetadata, /"Unknown":9007199254740993/);
  const { sharedActionInfo } = JSON.parse(row.ItemData);
  assert.equal(sharedActionInfo.format, 2);
  assert.equal(sharedActionInfo.sharedActionId, sharedActionId);
  assert.equal(sharedActionInfo.sharedActionRevision, 1);
  assert.ok(Number.isFinite(Date.parse(sharedActionInfo.shareTimeUtc)));
  const template = await s.request({ mode: 'template', actions: [{ actionId }] }, 200, {}, 'update');
  assert.deepEqual(template.request.actions, [{ actionId, sharedActionId, expectedRevision: 8,
    expectedShareRevision: 1, expectedMetadataVersion: 1 }]);

  assert.equal((await s.request(first)).operation, 'bound');
  await s.request(publish(preview), 409);
  await s.request({ ...first, sharedActionId: randomUUID() }, 409);
  assert.equal(s.posts().length, 1);
  assert.equal(s.writes.length, 1);

  const update = { ...template.request, changeLog: '第二版' };
  const checked = await s.request(update, 200, {}, 'update');
  const published = await s.request({ ...update, mode: 'publish', expectedPlan: checked.plan }, 200, {}, 'update');
  assert.equal(published.published[0].id, sharedActionId);
  assert.equal(published.published[0].revision, 2);
  assert.equal(s.shares.size, 1);
  assert.equal(s.writes.length, 1);
  assert.equal((await s.request(first)).revision, 2);
});

test('公开首发要求可用的图标，非公开可分享且不会提交审核', async (t) => {
  const s = await setup(t);
  const row = s.rows.get(actionId);
  const source = row.ItemData;
  for (const icon of [null, '  ', {}, '_system']) {
    row.ItemData = source.replace('"fa:Light_Bolt:#e9bd68"', JSON.stringify(icon));
    await s.request(first, 422);
  }
  assert.equal(s.posts().length, 0);
  row.ItemData = source.replace('"fa:Light_Bolt:#e9bd68"', 'null');
  const input = { actionId, isPublic: false };
  const plan = await s.request(input);
  assert.equal((await s.request({ ...input, mode: 'publish', expectedPlan: plan.plan })).binding, 'saved');
  assert.equal(s.posts()[0].input.metadata.isPublic, false);
  assert.equal(s.seen.filter((call) => call.method === 'POST').length, 1);
});

test('首发时展示并确认公共子程序，仅在分发副本嵌入正文', async (t) => {
  const s = await setup(t);
  const row = s.rows.get(actionId);
  const action = JSON.parse(row.ItemData);
  action.operationType = 'xAction';
  action.operationPayload = { steps: [{ stepRunnerKey: 'sys:subprogram', inputParams: { subProgram: { value: '%%' + programId } } }] };
  row.ItemData = JSON.stringify(action);
  row.ReferencedItems = JSON.stringify([programId]);
  const preview = await s.request(first);
  assert.deepEqual(preview.dependencies, [{ id: programId, name: '示例子程序', revision: 7 }]);
  await s.request(publish(preview), 400);
  assert.equal(s.posts().length, 0);
  s.rows.get(programId).BaseRevision++;
  await s.request({ ...publish(preview), includeDependencies: true }, 409);
  assert.equal(s.posts().length, 0);
  const result = await s.request({ ...publish(await s.request(first)), includeDependencies: true });
  assert.equal(result.binding, 'saved');
  assert.deepEqual(s.writes.map((entry) => entry.ItemId), [actionId]);
  assert.deepEqual(JSON.parse(row.ItemData).operationPayload, action.operationPayload);
  const released = JSON.parse(s.posts()[0].input.artifacts[0].payload).operationPayload;
  assert.equal(released.steps[0].inputParams.subProgram.value, '示例子程序');
  assert.equal(released.subPrograms[0].id, programId);
});

test('首次分享丢回执后，服务未返回来源时凭原始制品补绑，绝不再次发布', async (t) => {
  const s = await setup(t);
  s.options.omitOriginalActionId = true;
  const preview = await s.request(first);
  s.options.loseReceipt = true;
  await s.request(publish(preview), 502);
  assert.equal(s.posts().length, 1);
  assert.equal(s.writes.length, 0);
  // 同一同步库改用登录令牌重新预览，也只能发现已经提交的分享。
  const retry = await s.request(first, 200, { Authorization: 'QuickerToken one-shot' });
  assert.equal(retry.operation, 'bind');
  assert.equal(retry.sharedActionId, preview.sharedActionId);
  const recover = { ...first, sharedActionId: preview.sharedActionId };
  const check = await s.request(recover);
  assert.equal(check.operation, 'bind');
  assert.equal(check.sharedActionId, preview.sharedActionId);
  assert.notEqual(check.plan, preview.plan);
  const bind = { ...recover, mode: 'bind', expectedPlan: check.plan };
  await s.request({ ...bind, mode: 'publish' }, 400);
  await s.request(publish(preview), 409);
  await s.request({ ...bind, expectedPlan: preview.plan }, 409);
  assert.equal(s.writes.length, 0);
  const done = await s.request(bind);
  assert.equal(done.binding, 'saved');
  assert.equal(done.sharedActionId, preview.sharedActionId);
  assert.equal(s.writes.length, 1);
  assert.equal(s.posts().length, 1);
  assert.equal((await s.request(first)).operation, 'bound');
});

test('发布后账号保存冲突只报告绑定未确认，补绑前复查来源与完整制品', async (t) => {
  const s = await setup(t);
  const preview = await s.request(first);
  s.options.saveConflict = true;
  const result = await s.request(publish(preview));
  assert.equal(result.binding, 'unconfirmed');
  assert.equal(result.sharedActionId, preview.sharedActionId);
  assert.equal(result.revision, 1);
  assert.equal(s.posts().length, 1);
  assert.equal(s.writes.length, 0);
  s.options.saveConflict = false;
  const recover = { ...first, sharedActionId: preview.sharedActionId };
  const check = await s.request(recover);
  assert.equal(check.operation, 'bind');
  const bind = { ...recover, mode: 'bind', expectedPlan: check.plan };
  await s.request({ ...bind, sharedActionId: undefined }, 400);
  s.options.forbiddenShareId = preview.sharedActionId;
  await s.request(bind, 403);
  delete s.options.forbiddenShareId;
  const state = s.shares.get(preview.sharedActionId);
  state.originalActionId = randomUUID();
  await s.request(bind, 409);
  state.originalActionId = actionId;
  const { artifact } = s.releases.get(preview.sharedActionId + ':1');
  artifact.payload = artifact.payload.replace('9007199254740993', '9007199254740992');
  await s.request(bind, 409);
  assert.equal(s.writes.length, 0);
  assert.equal(s.posts().length, 1);
});

test('输入、授权和确认计划缺失或过期均在首次写入前拦截', async (t) => {
  const s = await setup(t);
  await s.request(first, 401, { Authorization: '' });
  await s.request(first, 403, { Origin: s.origin });
  await s.request({ ...first, actionId: programId }, 404);
  for (const isPublic of [undefined, null, 'true']) await s.request({ ...first, isPublic }, 400);
  await s.request({ ...first, mode: 'publish' }, 400);
  const preview = await s.request(first);
  await s.request({ ...publish(preview), expectedPlan: [preview.plan] }, 400);
  await s.request({ ...publish(preview), isPublic: false }, 409);
  await s.request({ ...publish(preview), description: '未经确认的新说明' }, 409);
  s.rows.get(actionId).BaseRevision++;
  await s.request(publish(preview), 409);
  assert.equal(s.posts().length, 0);
  assert.equal(s.writes.length, 0);
});
