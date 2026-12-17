import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../deploy/package.mjs', import.meta.url));
const commit = '0123456789abcdef0123456789abcdef01234567';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'quicker-package-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = 'site.tar.gz';
  execFileSync(process.execPath, [script, commit, archive], { cwd: dir });
  execFileSync('tar', ['-xzf', archive], { cwd: dir });
  return dir;
}

test('发布包可独立启动，版本、首屏、懒加载资源、模型 Worker 与账号授权回调均可访问', async t => {
  const dir = fixture(t);
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: dir, env: { PORT: String(port) }, windowsHide: true, timeout: 30000,
  });
  const exited = once(child, 'exit');
  let stderr = '';
  child.stderr.on('data', data => { stderr += data; });
  try {
    await Promise.race([once(child.stdout, 'data'), exited.then(() => assert.fail(stderr))]);
    const request = async path => {
      const reply = await fetch('http://127.0.0.1:' + port + path);
      assert.equal(reply.status, 200, path);
      return reply;
    };
    assert.deepEqual(await (await request('/version.json')).json(), { commit });
    assert.equal((await request('/api/session')).headers.get('cache-control'), 'no-store');
    const html = await (await request('/')).text();
    const entry = html.match(/src="(\/dist\/app-[\w-]+\.js)"/)?.[1];
    assert.ok(entry);
    const js = await (await request(entry)).text();
    for (const name of ['editor', 'AgentSettings', 'mcp', 'Explorer']) {
      const chunk = js.match(new RegExp('\\./(' + name + '-[\\w-]+\\.js)'))?.[1];
      assert.ok(chunk, name);
      await (await request('/dist/' + chunk)).arrayBuffer();
    }
    for (const path of ['/agent-worker.js', '/api/agent/alinko/callback', '/alinko-callback.js',
      '/i18n.js', '/assets.js', '/assets/locale-en.json', '/assets/step-catalog.json']) {
      await (await request(path)).arrayBuffer();
    }
  } finally {
    child.kill();
    await exited;
  }
});

test('重新打包不会夹带账号数据、开发文件、凭据或旧版资源，遇到缺失资源保留上一包', t => {
  const dir = fixture(t);
  const names = archive => execFileSync('tar', ['-tzf', archive], { cwd: dir, encoding: 'utf8' }).trim().split(/\r?\n/).sort();
  const initial = names('site.tar.gz');
  assert.ok(initial.includes('LICENSE') && initial.includes('agent/module-search.mjs'));
  assert.equal(initial.some(name => /^(?:node_modules|test|examples|deploy|\.data)\/|\.jsx$/.test(name)), false);
  mkdirSync(join(dir, 'deploy'));
  copyFileSync(script, join(dir, 'deploy/package.mjs'));
  mkdirSync(join(dir, '.data'));
  for (const path of ['.data/device-id', '.env', 'local.mjs', 'public/private.js', 'public/assets/config.json',
    'public/dist/app-deadbeef.js', 'public/dist/old-deadbeef.css', 'public/dist/credentials.json']) {
    writeFileSync(join(dir, path), '不要发布');
  }
  const args = ['deploy/package.mjs', commit, 'upload.tar.gz'];
  execFileSync(process.execPath, args, { cwd: dir });
  assert.deepEqual(names('upload.tar.gz'), initial);
  const previous = readFileSync(join(dir, 'upload.tar.gz'));
  const editor = initial.find(path => /^public\/dist\/editor-.*\.js$/.test(path));
  assert.ok(editor);
  rmSync(join(dir, editor));
  assert.notEqual(spawnSync(process.execPath, args, { cwd: dir }).status, 0);
  assert.deepEqual(readFileSync(join(dir, 'upload.tar.gz')), previous);
});

test('打包只接受完整提交号', () => {
  const result = spawnSync(process.execPath, [script, 'main', 'site.tar.gz'], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /40 位提交 SHA/);
});
