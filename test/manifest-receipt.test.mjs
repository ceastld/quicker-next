import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runCli } from '../cli.mjs';
import { seedReleaseDemo } from '../fixtures/release-demo.mjs';
import { mockWorkspace } from '../fixtures/workspace.mjs';
import { createWorkspaceApi, manifestRequest } from '../public/workspace-api.js';
import config from '../examples/updates/manifest.json' with { type: 'json' };
import clip from '../examples/updates/clip-version.json' with { type: 'json' };
import rai from '../examples/updates/raishot-manifest.json' with { type: 'json' };

test('网页因旧回执停止后，CLI 依原计划续发也不能把旧修订当成功或继续下一项', async (t) => {
  const site = await mockWorkspace();
  t.after(site.close);
  seedReleaseDemo(site);
  const headers = { Origin: site.origin, 'Content-Type': 'application/json' };
  const api = createWorkspaceApi(async (path, body) => {
    const response = await fetch(site.origin + path, { method: 'POST', headers, body: JSON.stringify(body) });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status, progress: data.progress });
    if (path === '/api/login') {
      headers.Cookie = response.headers.get('set-cookie').split(';')[0];
      headers['X-Quicker-Session'] = response.headers.get('x-quicker-session');
    }
    return data;
  });
  await api.login({ token: 'one-shot' });

  // 第一项先后有 r5 和 r6 两份回执。用 r5 的正文与日志更新三项会再次收到 r5。
  for (const changeLog of [config.changeLog, '后续修订']) {
    const preview = await api.previewManifest({ mode: 'manifest', actions: [config.actions[0]],
      clip: [clip], allowGlobals: true, changeLog });
    const ready = await api.saveManifest(preview.ticket);
    await api.publishManifest(ready.ticket);
  }
  const input = { ...config, clip: [clip], rai };
  const preview = await api.previewManifest(input);
  const request = manifestRequest(preview, input);
  const ready = await api.saveManifest(preview.ticket);
  const ids = request.actions.map((a) => a.sharedActionId);
  const revisions = () => ids.map((id) => site.shares.get(id).latestRevision);
  const submitted = () => site.seen.filter((call) => call.input?.artifacts).map((call) => call.input.actionId);
  const stopped = (error) => {
    assert.equal(error.status, 409);
    assert.deepEqual(error.progress.published, []);
    assert.equal(error.progress.pendingShare, ids[0]);
    assert.deepEqual(error.progress.recovery.actions.map((a) => a.sharedActionId), ids);
    return true;
  };
  assert.deepEqual(revisions(), [6, 4, 4]);
  await assert.rejects(api.publishManifest(ready.ticket), stopped);
  const { phase, error, ...progress } = await api.manifestStatus(ready.ticket);
  assert.equal(phase, 'stopped');
  assert.ok(error);
  assert.deepEqual(submitted(), [ids[0], ids[0], ids[0]]);

  const dir = await mkdtemp(join(tmpdir(), 'next-receipt-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'update.json'), report = join(dir, 'progress.json');
  await writeFile(file, JSON.stringify(request));
  await writeFile(report, JSON.stringify({ progress }));
  const env = { QUICKER_NEXT_SERVER: site.origin, QUICKER_ACCOUNT_TOKEN: 'private-upstream-token' };
  const args = ['update', file, '--resume', report];
  const { plan } = await runCli(args, env);
  assert.match(plan, /^[0-9a-f]{64}$/);
  await assert.rejects(runCli([...args, '--mode', 'publish', '--confirm', '--plan', plan], env), stopped);
  assert.deepEqual(submitted(), [ids[0], ids[0], ids[0], ids[0]]);
  assert.deepEqual(revisions(), [6, 4, 4]);
  assert.equal(site.writes.length, 3);
});
