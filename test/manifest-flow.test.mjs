import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli } from '../cli.mjs';
import { createWorkspaceApi, manifestConfig, manifestFiles, manifestInput, manifestRequest, manifestTargets,
  parseManifestText, reviewFile } from '../public/workspace-api.js';
import { seedReleaseDemo } from '../fixtures/release-demo.mjs';
import { mockWorkspace } from '../fixtures/workspace.mjs';
import config from '../examples/updates/manifest.json' with { type: 'json' };
import clip from '../examples/updates/clip-version.json' with { type: 'json' };
import rai from '../examples/updates/raishot-manifest.json' with { type: 'json' };

const spec = { ...config, clip: [clip], rai };
const versioned = (id) => ({ actionId: id, expectedRevision: 7, expectedShareRevision: 4, expectedMetadataVersion: 2 });
const path = '/api/v1/actions/update';
const preview = '/api/publish/manifest/prepare';
const auth = { Authorization: 'Bearer private-upstream-token' };
const example = (file) => fileURLToPath(new URL('../examples/updates/' + file, import.meta.url));

async function workspace(t, apiOnly = false) {
  const site = await mockWorkspace(undefined, { apiOnly });
  t.after(site.close);
  seedReleaseDemo(site);
  const post = async (url, body, headers = auth, status = 200) => {
    const response = await fetch(site.origin + url, { method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const text = await response.text();
    assert.equal(response.status, status, text);
    assert.doesNotMatch(text, /private-upstream-token|one-shot|"operationPayload":\{|local-only/);
    if (url === path || url === preview) assert.equal(response.headers.get('set-cookie'), null);
    return { data: JSON.parse(text), headers: response.headers };
  };
  const untouched = () => {
    assert.equal(site.writes.length, 0);
    assert.equal(site.seen.some((v) => v.input?.artifacts), false);
  };
  return { ...site, post, untouched };
}

test('Web 与令牌预检结果相同，工作台保留原分享草稿，浏览器接口拒绝写入和跨会话请求', async (t) => {
  const s = await workspace(t);
  const Origin = s.origin;
  const login = await s.post('/api/login', { token: 'one-shot' }, { Origin });
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  const headers = { Origin, Cookie, 'X-Quicker-Session': login.headers.get('x-quicker-session') };
  const api = createWorkspaceApi(async (url, body) => (await s.post(url, body, headers)).data);
  const { items } = await api.refresh();
  const draft = await api.previewRelease(items.find((v) => v.id === config.actions[2].actionId));
  await s.post(preview, spec, { Origin, Cookie }, 403);
  await s.post(preview, spec, { ...headers, 'X-Quicker-Session': 'other' }, 401);
  await s.post(preview, spec, { ...headers, Origin: 'https://example.invalid' }, 403);
  await s.post(path, spec, { ...headers, ...auth }, 403);
  for (const mode of ['apply', 'publish', 'preview']) await s.post(preview, { ...spec, mode }, headers, 400);
  const result = await api.previewManifest(spec);
  // 两次预览各自产生 lastEditTimeUtc，正文摘要包含该时间。计划、版本与变更应保持一致。
  const compare = ({ actions, ticket, ...rest }) => ({ ...rest, actions: actions.map(({ artifactHash, ...row }) => {
    assert.match(artifactHash, /^[0-9a-f]{64}$/);
    return row;
  }) });
  assert.deepEqual(compare(result), compare((await s.post(path, spec)).data));
  assert.equal(result.account, 'untouched');
  const file = manifestRequest(result, spec);
  assert.equal(file.mode, 'preview');
  assert.equal(file.expectedPlan, result.plan);
  assert.equal((await s.post(path, file)).data.plan, result.plan);
  assert.equal(result.items.filter((v) => v.changes.length).length, 3);
  assert.equal(result.actions.length, 3);
  for (const [i, row] of file.actions.entries()) {
    for (const [key, value] of Object.entries(versioned(spec.actions[i].actionId))) assert.equal(row[key], value);
  }
  s.untouched();
  const posted = await api.release(draft.draftId, { ...draft, changeLog: '保留原草稿', includeDependencies: true });
  assert.equal(posted.revision, 5);
  assert.equal(s.writes.length, 0);
});

test('清单解析先于临时令牌兑换，绑定和三项版本均在模拟账号上复核', async (t) => {
  const s = await workspace(t, true);
  const shot = spec.actions[2], body = { ...spec, actions: [{ ...shot, ...versioned(shot.actionId) }, ...spec.actions.slice(0, 2)] };
  const temp = { Authorization: 'QuickerToken one-shot' };
  const before = s.seen.length;
  await s.post(path, { ...spec, actions: [] }, temp, 400);
  assert.equal(s.seen.length, before);
  const { data } = await s.post(path, body, temp);
  assert.deepEqual(data.request.actions.map((v) => v.actionId), body.actions.map((v) => v.actionId));
  await s.post(preview, spec, { Origin: s.origin }, 404);
  for (const key of ['expectedRevision', 'expectedShareRevision', 'expectedMetadataVersion']) {
    const wrong = structuredClone(body);
    wrong.actions[0][key]++;
    await s.post(path, wrong, auth, 409);
  }
  const { sharedActionId } = data.request.actions[0];
  const row = s.rows.get(shot.actionId), value = JSON.parse(row.ItemData);
  delete value.sharedActionInfo;
  row.ItemData = JSON.stringify(value);
  await s.post(path, body, auth, 400);
  body.actions[0].sharedActionId = sharedActionId;
  await s.post(path, body);
  s.shares.get(sharedActionId).originalActionId = spec.actions[0].actionId;
  await s.post(path, body, auth, 409);
  s.untouched();
});

test('两个 Clip 子程序或 RaiShot 任一版本过高时阻止误降级，旧计划无法继续发布', async (t) => {
  const s = await workspace(t);
  const file = (await s.post(path, spec)).data.request;
  const checked = [];
  for (const row of s.rows.values()) {
    const data = JSON.parse(row.ItemData);
    const variable = (data.operationPayload ?? data).variables?.find((v) => ['package_version', 'rust_version'].includes(v.key));
    if (!variable) continue;
    checked.push(data.name ?? data.presentation.title);
    const backup = { ...row };
    variable.defaultValue = variable.key === 'rust_version' ? '1.10.0.0' : '0.4.21';
    row.ItemData = JSON.stringify(data);
    row.BaseRevision++;
    await s.post(path, spec, auth, 422);
    await s.post(path, { ...file, mode: 'publish' }, auth, 409);
    Object.assign(row, backup);
  }
  assert.deepEqual(checked.sort(), ['CeaCore_Run', 'ClipHost', 'RaiShot · 截图']);
  s.untouched();
  const done = (await s.post(path, { ...file, mode: 'publish' })).data;
  assert.equal(done.published.length, 3);
  assert.equal(s.writes.length, 3);
});

test('客户端筛掉附加清单数据，拒绝展示结果与请求文件不一致的目标和修订', async (t) => {
  const s = await workspace(t);
  const source = { ...spec, clip: [{ ...clip, path: 'local-only' }], rai: { ...rai, files: ['local-only'] } };
  assert.deepEqual(manifestInput(source), spec);
  assert.throws(() => manifestInput({ ...spec, token: 'local-only' }));
  assert.throws(() => manifestInput({ ...spec, actions: [{ ...spec.actions[0], extras: true }] }));
  const { data } = await s.post(path, source);
  for (const patch of [
    (r) => { r.request.actions.reverse(); }, (r) => { r.request.mode = 'publish'; },
    (r) => { r.request.actions[0].sharedActionId = r.request.actions[1].sharedActionId; },
    (r) => { r.request.actions[0].expectedShareRevision++; }, (r) => { r.actions[1].metadataVersion++; },
    (r) => { r.request.actions[0].clipHost.minimumLauncherVersion = '0.0.0.0'; },
    (r) => { r.request.actions[2].defaults.package_version = '0.1.0'; },
    (r) => { r.items[0].revision++; }, (r) => { r.request.expectedPlan = 'f'.repeat(64); },
  ]) {
    const bad = structuredClone(data);
    patch(bad);
    assert.throws(() => manifestRequest(bad, spec));
  }
  data.request.actions[0].steps = [{ stepRunnerKey: 'local-only' }];
  data.request.actions[2].defaults.extra = 'local-only';
  assert.doesNotMatch(JSON.stringify(manifestRequest(data, spec)), /local-only/);
  s.untouched();
});

test('网页复用绑定时核对当前动作、账号目录和分享，原始和导出清单的预览一致', async (t) => {
  const s = await workspace(t);
  const { data } = await s.post(path, spec);
  const request = manifestRequest(data, spec);
  const saved = manifestConfig(spec, request);
  assert.doesNotMatch(JSON.stringify(saved), /changeLog|version|expected|revision|token|ticket|step|plan/i);
  const choices = saved.actions.map(({ actionId: id }) => ({ id }));
  const draft = { sourceKey: '1:' + choices[1].id, id: saved.actions[1].sharedActionId };
  assert.deepEqual(manifestTargets(saved, choices, draft), saved.actions);
  assert.deepEqual(manifestTargets(saved, choices), saved.actions);
  assert.throws(() => manifestTargets(saved, choices.slice(1)));
  assert.throws(() => manifestTargets(saved, choices.slice(1), draft));
  assert.throws(() => manifestTargets(saved, choices, { ...draft, id: saved.actions[0].sharedActionId }));
  for (const bad of [{ ...saved, mode: 'publish' }, { ...saved, token: 'ignored' },
    { ...saved, actions: [saved.actions[1], saved.actions[1]] }, { ...saved, actions: request.actions }]) {
    assert.throws(() => manifestTargets(bad, choices, draft));
  }
  const base = { ...saved, changeLog: spec.changeLog };
  const inputs = [{ kind: 'clip', value: { clip: [clip] } }, { kind: 'rai', value: { rai } }];
  const normalized = manifestFiles(base, inputs);
  assert.deepEqual(normalized, { ...base, clip: [clip], rai });
  assert.deepEqual(normalized, manifestFiles(base, inputs.map(({ value }) => ({ kind: 'package', value }))));
  assert.deepEqual(normalized, manifestFiles(base, [{ kind: 'clip', value: clip }, { kind: 'rai', value: rai }]));
  assert.equal((await s.post(path, normalized)).data.plan, data.plan);
  for (const file of [{ kind: 'clip', value: { rai } }, { kind: 'rai', value: { clip: [clip] } },
    { kind: 'package', value: { clip: [clip], rai } }, { kind: 'package', value: { rai, allowGlobals: true } },
    { kind: 'package', value: { mode: 'publish' } }, { kind: 'clip', value: { clip: [clip, clip, clip] } }]) {
    assert.throws(() => manifestFiles(base, [file]));
  }
  s.untouched();
});

test('CLI 可使用网页保存的目标配置与新版日志，不沿用旧说明或预览计划', async (t) => {
  const s = await workspace(t);
  const dir = await mkdtemp(join(tmpdir(), 'next-release-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { QUICKER_ACCOUNT_TOKEN: 'private-upstream-token', QUICKER_NEXT_SERVER: s.origin, QUICKER_NEXT_HOME: dir };
  const request = manifestRequest((await s.post(path, spec)).data, spec);
  const saved = manifestConfig(spec, request);
  const file = join(dir, 'targets.json'), notes = join(dir, 'release.md');
  const shot = join(dir, 'shot.json'), host = join(dir, 'host.json');
  await writeFile(file, JSON.stringify(saved));
  await writeFile(shot, JSON.stringify({ rai }));
  await writeFile(host, JSON.stringify({ clip: [clip] }));
  const args = ['update-manifest', file, '--package', host, '--package', shot];
  await assert.rejects(runCli(args, env), /--notes/);
  await writeFile(notes, '\uFEFF更新依赖版本。\r\n');
  const out = await runCli([...args, '--notes', notes], env);
  assert.equal(out.changeLog, '更新依赖版本。');
  assert.notEqual(out.expectedPlan, request.expectedPlan);
  assert.deepEqual(out.actions, request.actions);
  assert.equal((await s.post(path, out)).data.plan, out.expectedPlan);
  await assert.rejects(runCli(['update-manifest', example('manifest.json'), '--notes', notes], env), /已有更新日志/);
  await assert.rejects(runCli(['update-manifest', '-', '--notes', '-'], env), /标准输入/);
  await assert.rejects(runCli(['update', file, '--notes', notes], env), /仅适用于/);
  s.untouched();
});

test('CLI 更新文件在网页复核时保留 CRLF、动作顺序和计划，客户端拒绝额外字段和失真的响应', async (t) => {
  const s = await workspace(t);
  const dir = await mkdtemp(join(tmpdir(), 'next-review-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { QUICKER_ACCOUNT_TOKEN: 'private-upstream-token', QUICKER_NEXT_SERVER: s.origin, QUICKER_NEXT_HOME: dir };
  const source = join(dir, 'targets.json'), out = join(dir, 'update.json');
  const changeLog = '首行提示 "key": "value"\r\n第二行保留反斜杠 \\ 与引号 "。';
  await writeFile(source, JSON.stringify({ ...spec, changeLog }));
  await runCli(['update-manifest', source, '--out', out], env);
  const raw = await readFile(out, 'utf8');
  const file = parseManifestText('\uFEFF' + raw);
  const { request, config: profile } = reviewFile(file);
  assert.deepEqual(request, file);
  assert.equal(request.changeLog, changeLog);
  assert.deepEqual(profile.actions.map((a) => a.role), spec.actions.map((a) => a.role));
  const login = await s.post('/api/login', { token: 'one-shot' }, { Origin: s.origin });
  const headers = { Origin: s.origin, Cookie: login.headers.get('set-cookie').split(';')[0],
    'X-Quicker-Session': login.headers.get('x-quicker-session') };
  let calls = 0;
  const api = createWorkspaceApi(async (path, body) => {
    calls++;
    assert.equal(path, '/api/publish/manifest/review');
    return (await s.post(path, body, headers)).data;
  });
  for (const patch of [
    (r) => { r.token = 'local-only'; }, (r) => { r.actions[0].clipHost.command = 'other'; },
    (r) => { r.actions[1].clipHost.updateGlobals = false; }, (r) => { r.actions[0].clipHost.version = '1.2'; },
    (r) => { r.actions[0].steps = []; }, (r) => { r.actions[2].defaults.hidden = true; },
    (r) => { r.actions.push(r.actions[0]); }, (r) => { delete r.expectedPlan; },
    (r) => { r.actions[1].expectedRevision = 2.5; }, (r) => { r.actions[2].defaults.package_version = '0.4.020'; },
  ]) {
    const bad = structuredClone(file);
    patch(bad);
    assert.throws(() => api.reviewManifest(bad));
  }
  assert.equal(calls, 0);
  const result = await api.reviewManifest(file);
  assert.deepEqual(manifestRequest(result, file), file);
  for (const patch of [
    (r) => { r.request.actions[2].defaults.package_version = '0.4.22'; },
    (r) => { r.request.actions[0].clipHost.minimumLauncherVersion = '1.0.0.0'; },
    (r) => { r.request.actions[0].variables = []; },
    (r) => { r.request.actions.reverse(); }, (r) => { r.plan = r.request.expectedPlan = '0'.repeat(64); },
  ]) {
    const bad = structuredClone(result);
    patch(bad);
    assert.throws(() => manifestRequest(bad, file));
  }
  const duplicate = raw.replace('"clipHost": {', '"clipHost": {"ver\\u0073ion":"1.2.3.4",');
  assert.notEqual(duplicate, raw);
  assert.throws(() => parseManifestText(duplicate), /重复字段/);
  const wrong = join(dir, 'wrong.json');
  await writeFile(wrong, duplicate);
  await assert.rejects(runCli(['update', wrong], env), /重复字段/);
  assert.equal(calls, 1);
  s.untouched();
});

test('CLI 读取两个架构和独立校验结果，导出文件可重放，不覆盖文件或接受重复清单', async (t) => {
  const s = await workspace(t);
  const dir = await mkdtemp(join(tmpdir(), 'next-manifest-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { QUICKER_ACCOUNT_TOKEN: 'private-upstream-token', QUICKER_NEXT_SERVER: s.origin, QUICKER_NEXT_HOME: dir };
  const target = example('manifest.json'), out = join(dir, 'update.json');
  const direct = ['update-manifest', target, '--clip', example('clip-version.json'), '--rai', example('raishot-manifest.json')];
  const file = await runCli(direct, env);
  assert.equal(file.mode, 'preview');
  const arm = { ...clip, packageName: 'cea.cliphost.rust.arm64', launcherVersion: '0.31.14.1', CeaQuicker: '0.31.14.1' };
  const shot = join(dir, 'shot.json'), host = join(dir, 'host.json');
  await writeFile(shot, JSON.stringify({ rai: { ...rai, files: ['local-only'] } }));
  await writeFile(host, JSON.stringify({ clip: [arm] }));
  const args = ['update-manifest', target, '--clip', example('clip-version.json'),
    '--package', host, '--package', shot, '--out', out];
  assert.deepEqual(await runCli(args, env), { file: out });
  assert.deepEqual(JSON.parse(await readFile(out, 'utf8')), file);
  assert.equal((await runCli(['update', out], env)).plan, file.expectedPlan);
  await assert.rejects(runCli(args, env), { code: 'EEXIST' });
  await assert.rejects(runCli([...direct, '--confirm'], env), /清单预览/);
  await assert.rejects(runCli([...direct, '--rai', shot], env), /只能指定一个/);
  await assert.rejects(runCli([...direct, '--package', shot], env), /不能覆盖/);
  await assert.rejects(runCli(['update-manifest', '-', '--clip', '-'], env), /标准输入/);
  await assert.rejects(runCli(['update', out, '--mode', 'publish'], env), /--confirm/);
  s.untouched();
});
