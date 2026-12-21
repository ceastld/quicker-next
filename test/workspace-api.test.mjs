import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkspaceApi, updatePreview } from '../public/workspace-api.js';
import { mockWorkspace } from '../fixtures/workspace.mjs';
import { seedReleaseDemo } from '../fixtures/release-demo.mjs';
import clip from '../examples/updates/clip.json' with { type: 'json' };
import { actionId, programId } from '../fixtures/quicker.mjs';

async function workspace(t) {
  const site = await mockWorkspace();
  t.after(site.close);
  async function signIn() {
    let cookie, tag;
    const api = createWorkspaceApi(async (path, body) => {
      const headers = { Origin: site.origin, 'Content-Type': 'application/json' };
      if (cookie) Object.assign(headers, { Cookie: cookie, 'X-Quicker-Session': tag });
      const r = await fetch(site.origin + path, { method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body) });
      const data = await r.json();
      if (!r.ok) throw Object.assign(new Error(data.error), { status: r.status });
      if (path === '/api/login') {
        cookie = r.headers.get('set-cookie').split(';')[0];
        tag = r.headers.get('x-quicker-session');
      }
      return data;
    });
    await api.login({ token: 'one-shot' });
    const { items } = await api.refresh();
    return { api, action: items.find((i) => i.id === actionId), program: items.find((i) => i.id === programId), cookie };
  }
  return { ...site, signIn };
}

test('面板移动通过共享 HTTP 操作预览和确认，一次同步两个面板，刷新后保留置顶和入口扩展', async (t) => {
  const site = await workspace(t);
  const groupId = randomUUID();
  for (const sceneExe of ['common', 'desktop']) {
    const ItemId = randomUUID();
    const root = { sceneExe, schemaVersion: 2, groupDefinitions: [{ id: groupId, name: '工具' }],
      entries: sceneExe === 'common' ? [{ actionId, isPinned: true, extra: 'private-field' }] : [] };
    site.rows.set(ItemId, { ItemId, ItemType: 14, ItemData: JSON.stringify(root), BaseRevision: 7, ServerTimestamp: 95,
      ItemMetadata: JSON.stringify({ LogicalId: 'panel:' + sceneExe }), ReferencedItems: '[]' });
  }
  const { api } = await site.signIn();
  const { scenesVersion, version } = await api.catalog();
  const { scenes } = await api.panels(scenesVersion);
  const tag = (exe) => scenes.find((s) => s.exe === exe).panelTag;
  const plan = await api.previewPanel(tag('common'), undefined, { targetTag: tag('desktop'), ids: [actionId], groupId });
  assert.deepEqual(plan.preview.entries, []);
  assert.deepEqual(plan.targetPreview.entries, [{ actionId, groupId, isPinned: true }]);
  assert.doesNotMatch(JSON.stringify(plan), /private-field/);
  assert.equal(site.writes.length, 0);
  const reply = await api.savePanel(plan.ticket, version);
  assert.deepEqual(site.writes.map((row) => row.ItemType), [14, 14]);
  const target = site.writes.map((row) => JSON.parse(row.ItemData)).find((p) => p.sceneExe === 'desktop');
  assert.equal(target.entries[0].extra, 'private-field');
  const updated = await api.panels(reply.catalog.scenesVersion);
  assert.deepEqual(updated.scenes.find((s) => s.exe === 'desktop').entries, plan.targetPreview.entries);
  assert.deepEqual(updated.scenes.find((s) => s.exe === 'common').entries, []);
  await assert.rejects(api.savePanel(plan.ticket, version), { status: 409 });
});

test('CLI 登录、列表、导出、预览、写回、发布、更新与退出均走网页接口', async (t) => {
  const site = await workspace(t);
  const home = await mkdtemp(join(tmpdir(), 'quicker-next-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  async function cli(args, input = '', code = 0) {
    const proc = spawn(process.execPath, [fileURLToPath(new URL('../cli.mjs', import.meta.url)), ...args], {
      cwd: home, windowsHide: true, env: { ...process.env, QUICKER_NEXT_HOME: home, QUICKER_NEXT_SERVER: site.origin,
        QUICKER_ACCOUNT_TOKEN: 'private-upstream-token' },
    });
    let stdout = '', stderr = '';
    proc.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
    proc.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
    proc.stdin.end(input);
    const status = await new Promise((resolve, reject) => {
      proc.once('error', reject);
      proc.once('close', resolve);
    });
    assert.doesNotMatch(stdout + stderr, /one-shot|private-upstream-token|quicker_session=/);
    assert.equal(status, code, stdout + stderr);
    return JSON.parse(status ? stderr : stdout);
  }
  assert.match((await cli(['whoami'], '', 1)).error, /login/);
  const patch = { actions: [{ actionId, presentation: { description: '脚本更新' } }] };
  assert.equal((await cli(['update', '-'], JSON.stringify(patch))).account, 'untouched');
  const update = JSON.stringify({ ...patch, mode: 'apply' });
  assert.match((await cli(['update', '-'], update, 1)).error, /confirm/);
  await cli(['login'], 'one-shot\n');
  assert.equal((await cli(['whoami'])).user.name, '模拟账号');
  const [item] = await cli(['list', '示例', '--type', 'action']);
  assert.equal(item.key, '1:' + actionId);
  await cli(['export', item.title, '--out', 'action.json']);
  await cli(['export', item.key, '--out', 'action.json'], '', 1);
  const source = await readFile(join(home, 'action.json'), 'utf8');
  assert.match(source, /9007199254740993/);
  const save = await cli(['save', '-'], source.replace('示例动作', '新的动作标题').replace('测试内容', '新的内容'));
  assert.deepEqual(save.preview.changes.sort(), ['operationPayload', 'presentation']);
  await cli(['apply', save.ticket], '', 1);
  assert.equal(site.writes.length, 0);
  const { entry } = await cli(['apply', save.ticket, '--confirm']);
  assert.equal(entry.revision, 8);
  assert.equal(entry.title, '新的动作标题');
  assert.equal(site.writes.length, 1);
  const write = site.writes[0];
  assert.equal(write.BaseRevision, 7);
  assert.equal(write.IsDeleted, false);
  assert.match(write.ItemMetadata, /"Unknown":9007199254740993/);
  assert.match(write.ItemData, /"number":9007199254740993/);
  assert.equal(write.ReferencedItems, '[]');
  assert.ok(JSON.parse(write.ItemData).metadata.lastEditTimeUtc);
  const web = await site.signIn();
  assert.match((await web.api.item(web.action)).content, /新的内容/);
  assert.equal((await cli(['apply', save.ticket, '--confirm'], '', 1)).status, 409);
  assert.equal((await cli(['save', '-'], source, 1)).status, 409);
  const draft = await cli(['publish', actionId]);
  assert.equal(draft.catalogRevision, 8);
  const machine = await cli(['first-share', '-'], JSON.stringify({ actionId, isPublic: false }));
  assert.equal(machine.sharedActionId, draft.id);
  assert.equal(machine.operation, 'publish');
  assert.equal(draft.isPublic, false);
  assert.ok(draft.bytes > 0 && draft.bytes < draft.maxBytes);
  await cli(['submit', '-'], JSON.stringify(draft), 1);
  assert.equal(site.seen.filter((x) => x.input?.artifacts).length, 0);
  site.options.loseReceipt = true;
  assert.equal((await cli(['submit', '-', '--confirm'], JSON.stringify(draft), 1)).status, 502);
  const recovery = await cli(['first-share', '-'], JSON.stringify({ actionId, isPublic: false }));
  assert.equal(recovery.operation, 'bind');
  assert.equal(recovery.sharedActionId, draft.id);
  const receipt = await cli(['submit', '-', '--confirm'], JSON.stringify(draft));
  assert.equal(receipt.revision, 1);
  assert.equal(receipt.binding, 'saved');
  assert.equal(receipt.catalogRevision, 9);
  const submissions = site.seen.filter((entry) => entry.input?.artifacts);
  assert.equal(submissions.length, 2);
  assert.equal(submissions[0].body, submissions[1].body);
  assert.equal(JSON.parse(site.rows.get(actionId).ItemData).sharedActionInfo.sharedActionId, receipt.id);
  await assert.rejects(web.api.previewRelease(web.action), { status: 409 });
  const refreshed = (await web.api.refresh()).items.find((item) => item.id === actionId);
  const next = await web.api.previewRelease(refreshed);
  assert.equal(next.id, receipt.id);
  await assert.rejects(web.api.release(next.draftId, next), { status: 400 });
  assert.equal((await web.api.release(next.draftId, { ...next, changeLog: '改进操作', isPublic: true })).revision, 2);
  await cli(['api', '/api/program/apply?x=/prepare', '--body', '-'], '{}', 1);
  assert.equal((await cli(['api', '/api/catalog'])).items.length, 2);
  await cli(['logout']);
  assert.equal((await cli(['update', '-', '--confirm'], update)).account, 'saved');
  await cli(['whoami'], '', 1);
  seedReleaseDemo(site);
  const templates = ['update-template', ...clip.actions.map((entry) => entry.actionId)];
  const expected = updatePreview(clip.actions.map((entry) => ({ ...entry,
    expectedRevision: 7, expectedShareRevision: 4, expectedMetadataVersion: 2 })));
  assert.equal(expected.actions[0].clipHost, undefined);
  assert.deepEqual(await cli(templates), expected);
  const explicit = clip.actions.map((a) => a.actionId + '=' + a.sharedActionId);
  assert.deepEqual(await cli(['update-template', ...explicit]), expected);
  await cli(['update-template', explicit[0] + '=extra'], '', 1);
  await cli(['update-template', clip.actions[0].actionId + '=' + clip.actions[1].sharedActionId], '', 1);
  await cli(['update-template', 'Clip'], '', 1);
  await cli([...templates, '--out', 'targets.json']);
  await cli([...templates, '--out', 'targets.json'], '', 1);
  assert.deepEqual(JSON.parse(await readFile(join(home, 'targets.json'), 'utf8')), expected);
  await cli([...templates, '--mode', 'publish'], '', 1);
  await cli([...templates, '--confirm'], '', 1);
  assert.equal((await cli(['update', 'targets.json'])).account, 'untouched');
  await cli(['whoami'], '', 1);
  const request = JSON.stringify(clip);
  const preview = await cli(['update', '-'], request);
  assert.equal(preview.actions[0].dependencies.length, 2);
  const publish = ['update', '-', '--mode', 'publish', '--confirm'];
  site.options.conflictId = clip.actions[1].sharedActionId;
  const failure = await cli([...publish, '--plan', preview.plan], request, 1);
  assert.equal(failure.progress.published.length, 1);
  assert.equal(failure.originalPlan, undefined);
  await writeFile(join(home, 'partial.json'), JSON.stringify(failure));
  site.options.conflictId = null;
  const resume = ['--resume', 'partial.json'];
  const review = await cli(['update', '-', ...resume], request);
  assert.equal(review.mode, 'preview');
  assert.deepEqual(review.actions.map((a) => a.actionId), [clip.actions[1].actionId]);
  const mismatch = JSON.stringify({ ...clip, actions: [clip.actions[0]] });
  assert.match((await cli([...publish, ...resume], mismatch, 1)).error, /不匹配/);
  assert.match((await cli([...publish, ...resume], request, 1)).error, /--plan/);
  const final = await cli([...publish, ...resume, '--plan', review.plan], request);
  assert.equal(final.account, 'unchanged');
  assert.deepEqual(final.published.map((v) => v.id), [clip.actions[1].sharedActionId]);

  // 不指定 --progress 时，保存 stderr 得到的错误 JSON 也可与原始模板一起恢复。
  const template = await cli(templates);
  template.mode = 'publish';
  template.changeLog = '模板续发测试';
  template.actions.forEach((row, i) => { row.clipHost = { ...clip.actions[i].clipHost, version: '1.2.0.0' }; });
  const raw = JSON.stringify(template);
  const initial = await cli(['update', '-', '--mode', 'preview'], raw);
  site.options.conflictId = template.actions[1].sharedActionId;
  const stopped = await cli(['update', '-', '--plan', initial.plan, '--confirm'], raw, 1);
  assert.equal(stopped.originalPlan, initial.plan);
  assert.match(stopped.progress.checkpoint, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(stopped), /模板续发测试|clipHost|changeLog/);
  await writeFile(join(home, 'stopped.json'), JSON.stringify(stopped));
  const pending = await cli(['update', '-', '--resume', 'stopped.json'], raw);
  assert.equal(pending.mode, 'preview');
  assert.deepEqual(pending.actions.map((a) => a.actionId), [template.actions[1].actionId]);
});

test('交互发布预览核对已有分享来源、正修订及元数据版本，兼容无原始 ID 的旧分享', async (t) => {
  const site = await workspace(t);
  seedReleaseDemo(site);
  const { api } = await site.signIn();
  const { actionId, sharedActionId } = clip.actions[0];
  const item = (await api.catalog()).items.find((v) => v.id === actionId);
  const remote = site.shares.get(sharedActionId);
  remote.originalActionId = clip.actions[1].actionId;
  await assert.rejects(api.previewRelease(item), { status: 409 });
  delete remote.originalActionId;
  remote.latestRevision = 0;
  await assert.rejects(api.previewRelease(item), { status: 409 });
  remote.latestRevision = 4;
  const draft = await api.previewRelease(item);
  assert.equal(draft.metadataVersion, 2);
  assert.equal(draft.revision, 4);
  assert.equal(site.writes.length, 0);
  assert.equal(site.seen.some((call) => call.input?.artifacts), false);
});

test('已有分享在预览后换绑、失去来源或版本变化时，不发出提交请求', async (t) => {
  const site = await workspace(t);
  seedReleaseDemo(site);
  const { api } = await site.signIn();
  const { actionId, sharedActionId } = clip.actions[0];
  const item = (await api.catalog()).items.find((v) => v.id === actionId);
  const remote = site.shares.get(sharedActionId);
  for (const mutation of [{ originalActionId: clip.actions[1].actionId }, { originalActionId: null },
    { metadataVersion: 3 }, { latestRevision: 5 }, null]) {
    site.shares.set(sharedActionId, remote);
    const draft = await api.previewRelease(item);
    if (mutation) site.shares.set(sharedActionId, { ...remote, ...mutation });
    else site.shares.delete(sharedActionId);
    const fields = { ...draft, changeLog: '更新参数', includeDependencies: true };
    await assert.rejects(api.release(draft.draftId, fields), { status: 409 });
    site.shares.set(sharedActionId, remote);
    await assert.rejects(api.release(draft.draftId, fields), { status: 409 });
  }
  assert.equal(site.seen.some((call) => call.input?.artifacts), false);
  assert.equal(site.writes.length, 0);
});

test('已有分享提交丢失回执后，重试仍按同一幂等键读取一次发布的结果', async (t) => {
  const site = await workspace(t);
  seedReleaseDemo(site);
  const { api } = await site.signIn();
  const { actionId, sharedActionId } = clip.actions[0];
  const item = (await api.catalog()).items.find((v) => v.id === actionId);
  const draft = await api.previewRelease(item);
  const input = { ...draft, changeLog: '改进粘贴', includeDependencies: true };
  site.options.loseReceipt = true;
  await assert.rejects(api.release(draft.draftId, input), { status: 502 });
  assert.equal(site.shares.get(sharedActionId).latestRevision, 5);
  await assert.rejects(api.release(draft.draftId, { ...input, changeLog: '替换文案' }), { status: 400 });
  assert.equal((await api.release(draft.draftId, input)).revision, 5);
  const sent = site.seen.filter((call) => call.input?.artifacts);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].body, sent[1].body);
  assert.equal(site.shares.get(sharedActionId).latestRevision, 5);
});

test('公共子程序只能写回同一会话确认的版本，未确认不会修改账号', async (t) => {
  const site = await workspace(t);
  const { api, program, cookie } = await site.signIn();
  const second = await site.signIn();
  const { content } = await api.item(program);
  const updated = content.replace('示例子程序', '文本处理');
  const res = await fetch(site.origin + '/api/program/prepare', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: site.origin },
    body: JSON.stringify({ ...program, content: updated }) });
  assert.equal(res.status, 403);
  const { ticket } = await api.previewSave(program, updated);
  await assert.rejects(second.api.save(ticket), { status: 409 });
  assert.equal(site.writes.length, 0);
  const saved = await api.save(ticket);
  assert.equal(saved.entry.title, '文本处理');
  assert.equal(saved.entry.id, programId);
  assert.equal(JSON.parse(saved.content).name, '文本处理');
  assert.equal(site.writes[0].ItemType, 2);
  assert.equal((await second.api.refresh()).items.find((i) => i.id === programId).title, '文本处理');
});

test('交互发布只嵌入已确认的公共子程序，版本变化需重新审阅，丢回执重试保留原快照', async (t) => {
  const site = await workspace(t);
  seedReleaseDemo(site);
  const { api } = await site.signIn();
  const items = (await api.catalog()).items;
  const action = items.find((item) => item.id === clip.actions[0].actionId);
  const host = items.find((item) => item.title === 'ClipHost');
  const draft = await api.previewRelease(action);
  assert.deepEqual(draft.dependencies.map((item) => item.name), ['CeaCore_Run', 'ClipHost']);
  assert.match(draft.artifactHash, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(draft), /rust_version|%%/);
  const fields = { ...draft, changeLog: '更新发布' };
  await assert.rejects(api.release(draft.draftId, fields), { status: 400 });
  fields.includeDependencies = true;
  const editor = (await site.signIn()).api;
  const source = (await editor.item(host)).content;
  const save = await editor.previewSave(host, source.replace('1.0.0.0', '1.1.0.0'));
  await editor.save(save.ticket);
  await assert.rejects(api.release(draft.draftId, fields), { status: 409 });
  assert.equal(site.seen.filter((v) => v.input?.artifacts).length, 0);
  const latest = await api.previewRelease(action);
  assert.notEqual(latest.artifactHash, draft.artifactHash);
  assert.equal(latest.dependencies[1].revision, 8);
  site.options.loseReceipt = true;
  await assert.rejects(api.release(latest.draftId, fields), { status: 502 });
  const receipt = await api.release(latest.draftId, fields);
  assert.equal(receipt.revision, 5);
  const writes = site.seen.filter((v) => v.input?.artifacts);
  assert.equal(writes[0].body, writes[1].body);
  const payload = writes[0].input.artifacts[0].payload;
  assert.doesNotMatch(payload, /%%/);
  assert.match(payload, /1\.1\.0\.0/);
  assert.match(site.rows.get(action.id).ItemData, /%%/);
});

test('发布预览拒绝带来源限制的公共子程序', async (t) => {
  const site = await workspace(t);
  seedReleaseDemo(site);
  const host = [...site.rows.values()].find((v) => v.ItemType === 2 && JSON.parse(v.ItemData).name === 'ClipHost');
  host.ItemData = JSON.stringify({ ...JSON.parse(host.ItemData), sourceReference: 'linked' });
  const { api } = await site.signIn();
  const action = (await api.catalog()).items.find((v) => v.id === clip.actions[0].actionId);
  await assert.rejects(api.previewRelease(action), { status: 422 });
});

test('拒绝身份、来源、结构及重复字段修改，不从客户端接收元数据和引用', async (t) => {
  const site = await workspace(t);
  const { api, action, program } = await site.signIn();
  const { content } = await api.item(action);
  await assert.rejects(api.previewSave({ ...action, etag: '' }, content), { status: 409 });
  for (const raw of [
    content, content.replace(actionId, programId), content.replace('Input.SendText', 'other'),
    content.replace('{', '{"ID":"x",'), content.replace('{', '{"id":"x",'),
    content.replace('{', '{"sharedActionInfo":{},'), content.replace('{', '{"unknown":1,'),
    content.replace('"operationPayload":{', '"operationPayload":{"steps":[1],'),
    content.replace('"operationPayload":{', '"operationPayload":{"subPrograms":[{}],'),
  ]) await assert.rejects(api.previewSave(action, raw), { status: 422 });
  await assert.rejects(api.previewSave(program, (await api.item(program)).content.replace('[]', '{}')), { status: 422 });
  assert.equal(site.writes.length, 0);
});

test('预览后另一会话先保存，旧写入和基于旧正文的发布均失效', async (t) => {
  const site = await workspace(t);
  const { api, action } = await site.signIn();
  const second = await site.signIn();
  const { content } = await api.item(action);
  const release = await api.previewRelease(action);
  const old = await api.previewSave(action, content.replace('测试内容', '旧'));
  const next = await second.api.previewSave(action, content.replace('测试内容', '新'));
  await second.api.save(next.ticket);
  await assert.rejects(api.save(old.ticket), { status: 409 });
  await assert.rejects(api.release(release.draftId, release), { status: 409 });
  assert.equal(site.writes.length, 1);
  assert.equal(site.seen.filter((x) => x.input?.artifacts).length, 0);
});

test('上游冲突和回读不一致不报告成功，票据均不能重复使用', async (t) => {
  const site = await workspace(t);
  const { api, action } = await site.signIn();
  const { content } = await api.item(action);
  for (const [mode, status] of [['saveConflict', 409], ['mismatch', 502]]) {
    const { ticket } = await api.previewSave(action, content.replace('测试内容', '新'));
    site.options[mode] = true;
    await assert.rejects(api.save(ticket), { status });
    await assert.rejects(api.save(ticket), { status: 409 });
    site.options[mode] = false;
  }
});

test('保存后撤销到上一次编辑，服务端保留元数据并推进编辑时间', async (t) => {
  const site = await workspace(t);
  const { api, action } = await site.signIn();
  const { content } = await api.item(action);
  const first = await api.previewSave(action, content.replace('测试内容', '另一个版本'));
  const saved = await api.save(first.ticket);
  const second = await api.previewSave(saved.entry, content);
  const reverted = await api.save(second.ticket);
  assert.equal(reverted.entry.revision, 9);
  assert.equal(JSON.parse(reverted.content).operationPayload.text, '测试内容');
  assert.ok(JSON.parse(reverted.content).metadata.lastEditTimeUtc > JSON.parse(saved.content).metadata.lastEditTimeUtc);
  assert.equal(site.writes[0].ItemMetadata, site.writes[1].ItemMetadata);
});

test('过期票据与被后一次预览替换的票据均无法执行', async (t) => {
  const site = await workspace(t);
  const { api, action } = await site.signIn();
  const { content } = await api.item(action);
  const old = await api.previewSave(action, content.replace('示例动作', '第一版'));
  const latest = await api.previewSave(action, content.replace('示例动作', '第二版'));
  await assert.rejects(api.save(old.ticket), { status: 409 });
  t.mock.method(Date, 'now', () => latest.expires + 1);
  await assert.rejects(api.save(latest.ticket), { status: 409 });
  assert.equal(site.writes.length, 0);
});
