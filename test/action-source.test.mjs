import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileSource } from '../action-source.mjs';
import { runCli } from '../cli.mjs';
import { createWorkspaceApi, reviewFile, sourceInput, sourceProgress, sourceRequest } from '../public/workspace-api.js';
import { mockWorkspace } from '../fixtures/workspace.mjs';
import { seedReleaseDemo } from '../fixtures/release-demo.mjs';
import source from '../examples/updates/source.json' with { type: 'json' };

const [first, second] = source.actions;
const sourceFile = fileURLToPath(new URL('../examples/updates/source.json', import.meta.url));
const headers = { Authorization: 'Bearer private-upstream-token' };
const path = '/api/v1/actions/update';
const one = (row) => ({ ...source, actions: [{ actionId: first.actionId, ...row }] });

async function setup(t) {
  const site = await mockWorkspace();
  t.after(site.close);
  seedReleaseDemo(site);
  async function post(url, body, auth, status = 200) {
    const reply = await fetch(site.origin + url, {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const text = await reply.text();
    assert.equal(reply.status, status, text);
    assert.doesNotMatch(text, /private-upstream-token|one-shot|quicker_session=/);
    return { data: JSON.parse(text), headers: reply.headers };
  }
  async function session() {
    const Origin = site.origin;
    const login = await post('/api/login', { token: 'one-shot' }, { Origin });
    const auth = { Origin, Cookie: login.headers.get('set-cookie').split(';')[0],
      'X-Quicker-Session': login.headers.get('x-quicker-session') };
    const send = async (url, body, status) => (await post(url, body, auth, status)).data;
    return { send, api: createWorkspaceApi(send) };
  }
  return { ...site, session, token: async (body, status) => (await post(path, body, headers, status)).data };
}

test('模板复用、内联分支、类型和变量绑定由同一个步骤编译器生成，参数按字符串只展开一次', () => {
  const before = structuredClone(source);
  const { request, skipped, warnings } = compileSource(source);
  assert.deepEqual(source, before);
  assert.deepEqual(skipped, []);
  assert.equal(request.mode, 'preview');
  assert.equal(request.changeLog, '更新剪贴板和超级菜单至 1.1.0.0。');
  assert.ok(warnings.length);
  for (const [i, row] of request.actions.entries()) {
    assert.equal(row.variables[0].defaultValue, source.version);
    assert.equal(row.steps[0].stepRunnerKey, 'sys:subprogram');
    assert.equal(row.steps[0].inputParams['var:cmd'].value, source.actions[i].args.command);
  }
  const value = '"\n{{version}}$&';
  const literal = compileSource(one({ ...first, args: { command: value } }));
  assert.equal(literal.request.actions[0].steps[0].inputParams['var:cmd'].value, value);
  const { variables, steps } = compileSource(one({
    variables: [{ name: '继续', type: 'Boolean', defaultValue: 'true' }, { name: '结果', type: 'Text' }],
    steps: [{ runner: 'sys:if', inputs: { condition: { var: '继续' } }, ifSteps: [
      { runner: 'sys:assign', inputs: { input: '{{version}}' }, outputs: { output: '结果' } },
    ], elseSteps: [] }],
  })).request.actions[0];
  assert.equal(variables[0].type, 2);
  assert.equal(variables[1].preserveDefault, true);
  assert.deepEqual(steps[0].inputParams.condition, { varKey: '继续' });
  assert.deepEqual(steps[0].elseSteps, []);
  assert.equal(steps[0].ifSteps[0].outputParams.output, '结果');
  assert.equal(steps[0].ifSteps[0].inputParams.input.value, source.version);
});

test('最后更新版本按数字比较，跳过的动作不再读取、保存或发布', async (t) => {
  const site = await setup(t);
  site.rows.delete(second.actionId);
  const next = { ...source, version: '1.10.0.0', actions: [first, { ...second, lastVersion: '1.9.0.0' }] };
  const preview = await site.token(next);
  assert.deepEqual(preview.skipped, [{ actionId: second.actionId, lastVersion: '1.9.0.0' }]);
  const request = sourceRequest(preview, next);
  assert.equal(request.actions.length, 1);
  assert.equal((await site.token({ ...request, mode: 'publish' })).published.length, 1);
  assert.deepEqual(site.writes.map((v) => v.ItemId), [first.actionId]);
  assert.equal(site.shares.get('00000000-0000-4000-8000-000000000202').latestRevision, 4);
});

test('拒绝重复 ID、混合写入、非法参数、未声明变量、空步骤和失效版本，源码不能冒充依赖清单', async (t) => {
  const site = await setup(t);
  for (const invalid of [
    { ...source, actions: [first, first] }, { ...source, version: '1.01.0.0' },
    { ...source, version: '1.2.3' }, { ...source, confirmed: true }, { ...source, expectedPlan: 'x' },
    one({ ...second, lastVersion: '1.0.0.0' }), one({ ...first, args: {} }), one({ ...first, steps: [] }),
    one({ ...first, args: { ...first.args, version: '覆盖' } }), one({ template: '未知' }),
    one({ steps: [] }), one({ steps: [{ runner: 'sys:不存在' }] }),
    one({ steps: [{ runner: 'sys:notify', inputs: { msg: { var: '缺失' } } }] }),
    one({ steps: [{ runner: 'sys:notify' }], presentation: { title: '不可写入' } }),
  ]) await site.token(invalid, 422);
  const result = await site.token(source);
  assert.throws(() => reviewFile(result.request));
  result.request.actions[0].presentation = { title: '夹带修改' };
  assert.throws(() => sourceRequest(result, source));
  await site.token({ ...source, mode: 'publish' }, 422);
  assert.equal(site.writes.length, 0);
});

test('网页源码预览绑定当前分享与会话，确认保存与发布分离，中断后仅补发剩余目标', async (t) => {
  const site = await setup(t);
  const { api, send } = await site.session();
  const { items } = await api.refresh();
  const draft = await api.previewRelease(items.find((row) => row.id === first.actionId));
  assert.throws(() => sourceInput(one(second), items, draft));
  assert.throws(() => sourceInput(one({ ...first, expectedRevision: 3 }), items, draft));
  const independent = sourceInput(source, items);
  assert.equal(independent.actions[0].expectedRevision, items.find(row => row.id === first.actionId).revision);
  assert.throws(() => sourceInput(source, []));
  const independentPreview = await api.previewSource(independent);
  assert.equal(independentPreview.actions.length, 2);
  assert.equal(site.writes.length, 0);
  const input = sourceInput(source, items, draft);
  const preview = await api.previewSource(input);
  assert.deepEqual(sourceRequest(preview, input), sourceRequest(await site.token(input), input));
  assert.equal(site.writes.length, 0);
  const confirm = { confirmed: true, ticket: preview.ticket };
  await (await site.session()).send('/api/publish/manifest/apply', confirm, 409);
  await send('/api/publish/manifest/apply', { ticket: preview.ticket }, 400);
  await send('/api/publish/manifest/publish', confirm, 409);
  const saved = await api.saveManifest(preview.ticket);
  assert.equal(saved.phase, 'ready');
  assert.equal(site.writes.length, 2);
  assert.deepEqual(saved.published, []);
  assert.match(site.rows.get(first.actionId).ItemData, /%%0000/);
  site.options.conflictId = saved.actions[1].sharedActionId;
  const stopped = await send('/api/publish/manifest/publish', { confirmed: true, ticket: saved.ticket }, 409);
  assert.equal(stopped.progress.published.length, 1);
  site.options.conflictId = null;
  const remaining = await api.recheckManifest(saved.ticket);
  assert.equal(remaining.actions.length, 1);
  const done = await api.publishManifest(remaining.ticket);
  assert.equal(done.published.length, 2);
  assert.equal(site.writes.length, 2);
  assert.equal(site.shares.get(draft.id).latestRevision, 5);
});

test('CLI 离线编译不需要令牌，在线绑定版本，拒绝篡改、过期计划和未确认发布', async (t) => {
  const local = await runCli(['compile', sourceFile], {});
  assert.deepEqual(local, compileSource(source));
  const site = await setup(t);
  const dir = await mkdtemp(join(tmpdir(), 'next-source-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'update.json');
  const cli = (...args) => runCli(args, { QUICKER_ACCOUNT_TOKEN: 'private-upstream-token', QUICKER_NEXT_SERVER: site.origin });
  await assert.rejects(cli('update-source', sourceFile, '--confirm'), /源码编译/);
  const preview = await cli('update-source', sourceFile, '--out', file);
  const request = JSON.parse(await readFile(file, 'utf8'));
  assert.equal((await cli('update', file)).plan, preview.plan);
  await assert.rejects(cli('update', file, '--mode', 'publish'), /confirm/);
  request.actions[0].steps[0].note = '修改后不能沿用原计划';
  await site.token({ ...request, mode: 'publish' }, 409);
  const remote = site.shares.get(request.actions[1].sharedActionId);
  remote.latestRevision++;
  await assert.rejects(cli('update', file, '--mode', 'publish', '--confirm'), { status: 409 });
  assert.equal(site.writes.length, 0);
  remote.latestRevision--;
  assert.equal((await cli('update', file, '--mode', 'publish', '--confirm')).published.length, 2);
});

test('源码网页记录能从 CLI 续发且不重写账号，普通无分享保存仍允许动态子程序', async (t) => {
  const site = await setup(t);
  const { api, send } = await site.session();
  const preview = await api.previewSource(source);
  const saved = await api.saveManifest(preview.ticket);
  site.options.conflictId = saved.actions[1].sharedActionId;
  const stopped = await send('/api/publish/manifest/publish', { confirmed: true, ticket: saved.ticket }, 409);
  site.options.conflictId = null;
  const dir = await mkdtemp(join(tmpdir(), 'next-resume-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'update.json'), report = join(dir, 'progress.json');
  await writeFile(file, JSON.stringify(sourceRequest(preview, source)));
  const progress = sourceProgress(stopped.progress);
  assert.doesNotMatch(JSON.stringify(progress), /ticket|checkpoint|stepRunnerKey|changeLog/);
  await writeFile(report, JSON.stringify({ progress }));
  const resume = (...args) => runCli(['update', file, '--resume', report, ...args],
    { QUICKER_ACCOUNT_TOKEN: 'private-upstream-token', QUICKER_NEXT_SERVER: site.origin });
  const review = await resume();
  assert.deepEqual(review.actions.map((a) => a.actionId), [second.actionId]);
  const published = await resume('--mode', 'publish', '--plan', review.plan, '--confirm');
  assert.deepEqual(published.published.map((v) => v.id), [saved.actions[1].sharedActionId]);
  assert.equal(site.writes.length, 2);
  const dynamic = { stepRunnerKey: 'sys:subprogram', inputParams: { subProgram: { varKey: 'action_version' } } };
  const applied = await site.token({ mode: 'apply', actions: [{ actionId: first.actionId, steps: [dynamic] }] });
  assert.equal(applied.account, 'saved');
});

test('保护动作、变量类型冲突或回读不符时不发布，修改默认值保留原步骤和未知字段', async (t) => {
  const site = await setup(t);
  const row = site.rows.get(first.actionId);
  const original = JSON.parse(row.ItemData);
  const payload = original.operationPayload;
  payload.variables.push({ key: 'action_version', type: 2, defaultValue: 'true', extension: 'keep' });
  row.ItemData = JSON.stringify(original);
  await site.token(source, 422);
  payload.variables[0].type = 0;
  row.ItemData = JSON.stringify({ ...original, isProtected: true });
  await site.token(source, 422);
  row.ItemData = JSON.stringify(original);
  const config = one({ defaults: { action_version: '{{version}}' } });
  const preview = await site.token(config);
  assert.equal(site.writes.length, 0);
  await site.token({ ...sourceRequest(preview, config), mode: 'apply' });
  const after = JSON.parse(row.ItemData).operationPayload;
  assert.deepEqual(after.steps, payload.steps);
  assert.deepEqual(after.variables[0], { ...payload.variables[0], defaultValue: source.version });
  const fresh = await site.token(source);
  site.options.mismatch = true;
  await site.token({ ...fresh.request, mode: 'publish' }, 502);
  assert.ok(!site.seen.some((v) => v.input?.artifacts));
});
