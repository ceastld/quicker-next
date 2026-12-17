import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runCli } from '../cli.mjs';
import { seedReleaseDemo } from '../fixtures/release-demo.mjs';
import { mockWorkspace } from '../fixtures/workspace.mjs';
import { createWorkspaceApi, manifestProgress, manifestRequest } from '../public/workspace-api.js';
import config from '../examples/updates/manifest.json' with { type: 'json' };
import clip from '../examples/updates/clip-version.json' with { type: 'json' };
import rai from '../examples/updates/raishot-manifest.json' with { type: 'json' };

const input = { ...config, clip: [clip], rai, changeLog: '跨会话升级\r\n核对三份分享' };
const shares = (items) => items.map((row) => row.sharedActionId);
const published = (result) => result.published.map((row) => row.id);

function checkReport(report) {
  assert.deepEqual(Object.keys(report), ['progress']);
  const { progress } = report;
  assert.match(progress.checkpoint, /^[a-f0-9]{64}$/);
  assert.deepEqual(progress, JSON.parse(JSON.stringify(manifestProgress(progress))));
  assert.doesNotMatch(JSON.stringify(report),
    /one-shot|private-upstream-token|quicker_session|跨会话升级|"(?:ticket|token|changeLog|request|error|operationPayload|steps|clipHost|defaults|title|description)"/i);
  return progress;
}

async function setup(t) {
  const site = await mockWorkspace();
  t.after(site.close);
  seedReleaseDemo(site);
  const dir = await mkdtemp(join(tmpdir(), 'next-manifest-restore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  async function browser() {
    const headers = { Origin: site.origin, 'Content-Type': 'application/json' };
    const post = async (path, body) => {
      const response = await fetch(site.origin + path, {
        method: 'POST', redirect: 'error', headers, body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status, progress: data.progress });
      if (path === '/api/login') {
        headers.Cookie = response.headers.get('set-cookie').split(';')[0];
        headers['X-Quicker-Session'] = response.headers.get('x-quicker-session');
      }
      return data;
    };
    const api = createWorkspaceApi(post);
    await api.login({ token: 'one-shot' });
    return { ...api, post };
  }
  const first = await browser();
  const preview = await first.previewManifest(input);
  const request = manifestRequest(preview, input);
  const ids = shares(request.actions);
  const file = join(dir, 'update.json');
  await writeFile(file, JSON.stringify(request));
  const env = { QUICKER_NEXT_SERVER: site.origin, QUICKER_ACCOUNT_TOKEN: 'private-upstream-token' };
  return {
    first, preview, request, ids, site, browser, dir, file,
    template: () => runCli(['update-template', ...request.actions.map((a) => a.actionId)], env),
    cli: (...args) => runCli(['update', file, ...args], env),
    sent: () => site.seen.filter((row) => row.input?.artifacts).map((row) => row.input.actionId),
    revisions: () => ids.map((id) => site.shares.get(id).latestRevision),
  };
}

test('CLI 模板用 --plan 保存，续发再次中断后仍用原模板和初始计划核对', async (t) => {
  const { first, template, request, file, ids, site, dir, cli, sent, revisions } = await setup(t);
  await first.logout();
  const source = await template();
  assert.equal(source.expectedPlan, undefined);
  source.changeLog = request.changeLog;
  source.actions = source.actions.map((row, i) => ({ ...request.actions[i], ...row }));
  const raw = JSON.stringify(source);
  await writeFile(file, raw);
  const initial = await cli();
  const saved = join(dir, 'saved.json'), stopped = join(dir, 'partial.json'), done = join(dir, 'done.json');
  const read = async (name) => JSON.parse(await readFile(name, 'utf8'));
  function checkTemplateReport({ originalPlan, ...rest }) {
    assert.equal(originalPlan, initial.plan);
    return checkReport(rest);
  }
  await cli('--mode', 'apply', '--plan', initial.plan, '--confirm', '--progress', saved);
  const report = await read(saved);
  assert.deepEqual(shares(checkTemplateReport(report).recovery.actions), ids);
  const altered = join(dir, 'altered.json');
  await writeFile(altered, JSON.stringify({ ...report, progress: { ...report.progress, checkpoint: undefined } }));
  await assert.rejects(cli('--resume', altered), /不匹配/);
  await writeFile(altered, JSON.stringify({ ...report, originalPlan: '0'.repeat(64) }));
  await assert.rejects(cli('--resume', altered), { status: 409 });
  await writeFile(file, JSON.stringify({ ...source, changeLog: source.changeLog.trim() + '已修改' }));
  await assert.rejects(cli('--resume', saved), { status: 409 });
  const edited = structuredClone(source);
  edited.actions.at(-1).defaults.package_version = '8.9.10';
  await writeFile(file, JSON.stringify(edited));
  await assert.rejects(cli('--resume', saved), { status: 409 });
  await writeFile(file, raw);
  const review = await cli('--resume', saved);
  assert.notEqual(review.plan, initial.plan);
  const args = ['--resume', saved, '--mode', 'publish', '--confirm'];
  await assert.rejects(cli(...args), /--plan/);
  await assert.rejects(cli(...args, '--plan', initial.plan), { status: 409 });
  assert.deepEqual(sent(), []);
  site.options.conflictId = ids[1];
  await assert.rejects(cli(...args, '--plan', review.plan, '--progress', stopped),
    { status: 409, originalPlan: initial.plan });
  const partial = checkTemplateReport(await read(stopped));
  assert.deepEqual(published(partial), ids.slice(0, 1));
  assert.deepEqual(shares(partial.recovery.actions), ids.slice(1));
  // 即使丢了外层计划和 checkpoint，带已发项核对信息的记录也不能被当作普通续发。
  await writeFile(altered, JSON.stringify({ progress: { ...partial, checkpoint: undefined } }));
  await assert.rejects(cli('--resume', altered), /不匹配|计划/);
  site.options.conflictId = null;
  const remaining = await cli('--resume', stopped);
  assert.deepEqual(shares(remaining.actions), ids.slice(1));
  const result = await cli('--resume', stopped, '--mode', 'publish', '--plan', remaining.plan, '--confirm', '--progress', done);
  assert.deepEqual(published(result), ids);
  assert.deepEqual(Object.keys(await read(done)), ['progress']);
  assert.deepEqual(sent(), [ids[0], ids[1], ids[1], ids[2]]);
  assert.deepEqual(revisions(), [5, 5, 5]);
  assert.equal(site.writes.length, 3);
  assert.equal(await readFile(file, 'utf8'), raw);
});

test('CLI 发布时覆盖模板模式，恢复默认只读并拒绝额外字段', async (t) => {
  const { request, file, ids, site, dir, cli, sent } = await setup(t);
  const { expectedPlan, ...source } = request;
  source.mode = 'apply';
  await writeFile(file, JSON.stringify(source));
  const report = join(dir, 'partial.json');
  site.options.conflictId = ids[1];
  await assert.rejects(cli('--mode', 'publish', '--plan', expectedPlan, '--confirm', '--progress', report),
    { status: 409, originalPlan: expectedPlan });
  const review = await cli('--resume', report);
  assert.equal(review.mode, 'preview');
  assert.deepEqual(shares(review.actions), ids.slice(1));
  await writeFile(file, JSON.stringify({ ...source, extra: true }));
  await assert.rejects(cli('--resume', report), /完整版本和计划/);
  await writeFile(file, JSON.stringify(request));
  await assert.rejects(cli('--resume', report), /不匹配/);
  assert.deepEqual(sent(), ids.slice(0, 2));
});

test('CLI 文件内嵌计划允许预览试用其他计划，首次写入须与原文件一致，恢复时模式归一为预览', async (t) => {
  const { request, file, ids, site, dir, cli, sent } = await setup(t);
  const report = join(dir, 'partial.json');
  const pinned = { ...request, mode: 'publish' };
  await writeFile(file, JSON.stringify({ ...pinned, expectedPlan: '0'.repeat(64) }));
  const plan = ['--plan', request.expectedPlan];
  assert.equal((await cli('--mode', 'preview', ...plan)).plan, request.expectedPlan);
  const before = site.seen.length;
  await assert.rejects(cli(...plan, '--confirm'), /--plan.*不一致/);
  await assert.rejects(cli(...plan, '--mode', 'apply', '--confirm'), /--plan.*不一致/);
  assert.equal(site.seen.length, before);
  await writeFile(file, JSON.stringify(pinned));
  site.options.conflictId = ids[1];
  await assert.rejects(cli(...plan, '--confirm', '--progress', report), { status: 409 });
  const progress = checkReport(JSON.parse(await readFile(report, 'utf8')));
  assert.deepEqual(published(progress), ids.slice(0, 1));
  const stripped = join(dir, 'stripped.json');
  await writeFile(stripped, JSON.stringify({ progress: { ...progress, checkpoint: undefined } }));
  await assert.rejects(cli('--resume', stripped), /不匹配/);
  for (const mode of ['publish', 'apply', undefined]) {
    await writeFile(file, JSON.stringify({ ...pinned, mode }));
    const review = await cli('--resume', report);
    assert.equal(review.mode, 'preview');
    assert.deepEqual(shares(review.actions), ids.slice(1));
  }
  assert.deepEqual(sent(), ids.slice(0, 2));
});

for (const embedded of [true, false]) {
  test(`使用${embedded ? '文件内嵌计划' : ' --plan '}的 Clip 普通更新在旧启动器下限下可续发`, async (t) => {
    const { request, file, ids, site, dir, cli, sent, revisions } = await setup(t);
    const source = { mode: 'preview', changeLog: request.changeLog, actions: request.actions };
    // 普通更新可指定原 x64 下限，跨架构清单要求更高的启动器版本。
    for (const row of source.actions) if (row.clipHost) row.clipHost.minimumLauncherVersion = '0.31.7.0';
    await writeFile(file, JSON.stringify(source));
    const { plan } = await cli();
    if (embedded) await writeFile(file, JSON.stringify({ ...source, expectedPlan: plan }));
    const partial = join(dir, 'partial.json');
    const publish = ['--mode', 'publish', '--confirm'];
    site.options.conflictId = ids[1];
    await assert.rejects(cli(...publish, '--progress', partial, ...(embedded ? [] : ['--plan', plan])), { status: 409 });
    const report = JSON.parse(await readFile(partial, 'utf8'));
    assert.deepEqual(Object.keys(report), ['progress']);
    assert.equal(report.progress.checkpoint, undefined);
    assert.deepEqual(published(report.progress), [ids[0]]);
    site.options.conflictId = null;
    const review = await cli('--resume', partial);
    assert.deepEqual(shares(review.actions), ids.slice(1));
    await assert.rejects(cli(...publish, '--resume', partial), /--plan/);
    const result = await cli(...publish, '--resume', partial, '--plan', review.plan);
    assert.deepEqual(published(result), ids.slice(1));
    assert.deepEqual(sent(), [ids[0], ids[1], ids[1], ids[2]]);
    assert.deepEqual(revisions(), [5, 5, 5]);
    assert.equal(site.writes.length, 3);
  });
}

test('旧普通请求拒绝跳项及重排，二次中断可用原文件核对完整的剩余队列', async (t) => {
  const { request, file, ids, site, dir, cli, sent, revisions } = await setup(t);
  const actions = request.actions.map(({ actionId, sharedActionId }) => ({ actionId, sharedActionId }));
  await writeFile(file, JSON.stringify({ actions, changeLog: input.changeLog }));
  const one = join(dir, 'one.json'), two = join(dir, 'two.json'), bad = join(dir, 'bad.json');
  const publish = ['--mode', 'publish', '--confirm'];
  site.options.conflictId = ids[1];
  await assert.rejects(cli(...publish, '--progress', one), { status: 409 });
  const { progress } = JSON.parse(await readFile(one, 'utf8'));
  assert.equal(progress.checkpoint, undefined);
  const queue = progress.recovery.actions;
  for (const change of [
    { published: [] }, { published: [{ id: ids[0] }] }, { pendingShare: ids[2] },
    { pendingShare: undefined, recovery: { mode: 'preview', actions: queue.slice(1) } },
    { pendingShare: undefined, recovery: { mode: 'preview', actions: [...queue].reverse() } },
  ]) {
    await writeFile(bad, JSON.stringify({ progress: { ...progress, ...change } }));
    await assert.rejects(cli('--resume', bad), /不匹配/);
  }
  assert.deepEqual(sent(), ids.slice(0, 2));
  site.options.conflictId = ids[2];
  const review = await cli('--resume', one);
  await assert.rejects(cli(...publish, '--resume', one, '--plan', review.plan, '--progress', two), { status: 409 });
  site.options.conflictId = null;
  const remaining = await cli('--resume', two);
  assert.deepEqual(shares(remaining.actions), ids.slice(2));
  const result = await cli(...publish, '--resume', two, '--plan', remaining.plan);
  assert.deepEqual(published(result), ids.slice(2));
  assert.deepEqual(sent(), [ids[0], ids[1], ids[1], ids[2], ids[2]]);
  assert.deepEqual(revisions(), [5, 5, 5]);
});

test('网页和 CLI 各中断一次，新会话只发布最后一项并保留前两次回执', async (t) => {
  const { first, preview, request, ids, site, browser, dir, cli, sent, revisions } = await setup(t);
  const ready = await first.saveManifest(preview.ticket);
  site.options.conflictId = ids[1];
  await assert.rejects(first.publishManifest(ready.ticket), { status: 409 });
  const stopped = await first.manifestStatus(ready.ticket);
  const web = checkReport(JSON.parse(JSON.stringify({ progress: manifestProgress(stopped) })));
  assert.deepEqual(published(web), ids.slice(0, 1));
  assert.equal(web.publishedChecks.length, 1);
  assert.equal(web.pendingShare, ids[1]);
  const file = join(dir, 'web.json');
  await writeFile(file, JSON.stringify({ progress: web }));
  await first.logout();

  const review = await cli('--resume', file);
  assert.deepEqual(shares(review.actions), ids.slice(1));
  assert.deepEqual(published(review), ids.slice(0, 1));
  assert.ok(review.items.every((item) => !item.changes.length));
  assert.match(review.plan, /^[a-f0-9]{64}$/);
  assert.notEqual(review.plan, request.expectedPlan);
  assert.deepEqual(sent(), ids.slice(0, 2));
  site.options.conflictId = ids[2];
  const args = ['--resume', file, '--mode', 'publish', '--confirm'];
  await assert.rejects(cli(...args));
  await assert.rejects(cli(...args, '--plan', request.expectedPlan), { status: 409 });
  assert.deepEqual(sent(), ids.slice(0, 2));
  const next = join(dir, 'cli.json');
  await assert.rejects(cli(...args, '--plan', review.plan, '--progress', next), { status: 409 });
  const partial = checkReport(JSON.parse(await readFile(next, 'utf8')));
  assert.notEqual(partial.checkpoint, web.checkpoint);
  assert.deepEqual(published(partial), ids.slice(0, 2));
  assert.deepEqual(partial.published[0], web.published[0]);
  assert.equal(partial.publishedChecks.length, 2);
  assert.deepEqual(partial.publishedChecks[0], web.publishedChecks[0]);
  assert.equal(partial.pendingShare, ids[2]);
  assert.deepEqual(shares(partial.recovery.actions), ids.slice(2));
  assert.deepEqual(revisions(), [5, 5, 4]);

  site.options.conflictId = null;
  const other = await browser();
  await assert.rejects(other.resumeManifest(request, web), { status: 409 });
  const resumed = await other.resumeManifest(request, partial);
  assert.equal(resumed.phase, 'ready');
  assert.deepEqual(shares(resumed.actions), ids.slice(2));
  assert.deepEqual(resumed.published, partial.published);
  assert.deepEqual(sent(), [ids[0], ids[1], ids[1], ids[2]]);
  const done = await other.publishManifest(resumed.ticket);
  assert.equal(done.phase, 'done');
  assert.deepEqual(published(done), ids);
  assert.deepEqual(done.published.slice(0, 2), partial.published);
  assert.equal(done.publishedChecks, undefined);
  assert.equal(done.checkpoint, undefined);
  assert.equal(done.recovery, undefined);
  assert.equal(done.pendingShare, undefined);
  assert.deepEqual(await other.manifestStatus(resumed.ticket), done);
  assert.deepEqual(sent(), [ids[0], ids[1], ids[1], ids[2], ids[2]]);
  assert.deepEqual(revisions(), [5, 5, 5]);
  assert.equal(site.writes.length, 3);
});

test('CLI 仅保存后两个新会话核对同一记录，第二张票据不能重发已发布的批次', async (t) => {
  const { first, request, ids, site, browser, dir, cli, sent, revisions } = await setup(t);
  await first.logout();
  const file = join(dir, 'saved.json');
  const saved = await cli('--mode', 'apply', '--confirm', '--progress', file);
  const progress = checkReport(JSON.parse(await readFile(file, 'utf8')));
  assert.equal(progress.account, 'saved');
  assert.equal(progress.checkpoint, saved.checkpoint);
  assert.deepEqual(published(progress), []);
  assert.deepEqual(shares(progress.recovery.actions), ids);
  const a = await browser(), b = await browser();
  const one = await a.resumeManifest(request, progress);
  const two = await b.resumeManifest(request, progress);
  assert.notEqual(one.ticket, two.ticket);
  assert.equal(one.plan, two.plan);
  assert.equal(site.writes.length, 3);
  assert.deepEqual(sent(), []);
  await assert.rejects(b.publishManifest(one.ticket), { status: 409 });
  const done = await a.publishManifest(one.ticket);
  assert.deepEqual(published(done), ids);
  await assert.rejects(b.publishManifest(two.ticket), { status: 409 });
  await assert.rejects(b.resumeManifest(request, progress), { status: 409 });
  assert.deepEqual(sent(), ids);
  assert.deepEqual(revisions(), [5, 5, 5]);
  assert.equal(site.writes.length, 3);
});

test('不能混用另一份更新日志的处理记录，篡改进度不会挤掉已复核的新会话票据', async (t) => {
  const { first, preview, request, ids, site, browser, sent } = await setup(t);
  const progress = manifestProgress(await first.saveManifest(preview.ticket));
  const other = await browser();
  const ready = await other.resumeManifest(request, progress);
  const resume = (file, report) => other.post('/api/publish/manifest/resume', { request: file, progress: report });
  await assert.rejects(resume({ ...request, changeLog: input.changeLog.replace('\r\n', '\n') }, progress), { status: 409 });
  await assert.rejects(resume(request, { ...progress, checkpoint: '0'.repeat(64) }), { status: 409 });
  const reversed = { ...progress.recovery, actions: [...progress.recovery.actions].reverse() };
  await assert.rejects(resume(request, { ...progress, recovery: reversed }), { status: 400 });
  await assert.rejects(resume(request, { ...progress, ticket: preview.ticket }), { status: 400 });
  assert.deepEqual(sent(), []);
  const done = await other.publishManifest(ready.ticket);
  assert.deepEqual(published(done), ids);
  assert.deepEqual(sent(), ids);
  assert.equal(site.writes.length, 3);
});

test('CLI 未收到响应时保留未确认标记，拒绝当成处理记录重发', async (t) => {
  const { cli, dir, site } = await setup(t);
  const file = join(dir, 'offline.json');
  const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('网络中断'); });
  await assert.rejects(cli('--mode', 'publish', '--confirm', '--progress', file), /网络中断/);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { status: 'unconfirmed' });
  await assert.rejects(cli('--resume', file), /不匹配/);
  assert.equal(network.mock.callCount(), 1);
  assert.equal(site.writes.length, 0);
});

test('CLI 不覆盖既有进度，首项已生效但丢失回执时两端均拒绝重发', async (t) => {
  const { request, ids, site, browser, dir, cli, sent, revisions } = await setup(t);
  const reserved = join(dir, 'previous.json');
  await writeFile(reserved, '保留旧记录');
  const args = ['--mode', 'publish', '--confirm', '--progress'];
  const calls = site.seen.length;
  await assert.rejects(cli(...args, reserved), { code: 'EEXIST' });
  assert.equal(await readFile(reserved, 'utf8'), '保留旧记录');
  assert.equal(site.seen.length, calls);
  assert.equal(site.writes.length, 0);

  const file = join(dir, 'missing-receipt.json');
  site.options.loseReceipt = true;
  await assert.rejects(cli(...args, file), { status: 502 });
  const progress = checkReport(JSON.parse(await readFile(file, 'utf8')));
  assert.equal(progress.pendingShare, ids[0]);
  assert.deepEqual(progress.published, []);
  assert.deepEqual(shares(progress.recovery.actions), ids);
  assert.deepEqual(revisions(), [5, 4, 4]);
  await assert.rejects(cli('--resume', file), { status: 409 });
  const other = await browser();
  await assert.rejects(other.resumeManifest(request, progress), { status: 409 });
  assert.deepEqual(sent(), ids.slice(0, 1));
  assert.deepEqual(revisions(), [5, 4, 4]);
  assert.equal(site.writes.length, 3);
});
