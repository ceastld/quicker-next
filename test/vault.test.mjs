import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, truncate, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { openVault } from '../vault.mjs';

const origin = 'https://vault.example.test';
const cookie = () => randomBytes(32).toString('base64url');
const account = { accountId: 'example', token: 'synthetic-bearer-for-tests-only' };
const catalog = { items: new Map([['1:a', { revision: 1, data: 'example-data'.repeat(1_000) }]]) };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'quicker-vault-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const vault = await openVault(dir, origin);
  const id = cookie();
  const expiry = Date.now() + 600_000;
  await vault.save(id, 'auth', account, expiry);
  await vault.save(id, 'cache', catalog, expiry);
  const files = await readdir(dir);
  const auth = join(dir, files.find((name) => name.endsWith('.auth')));
  const cache = join(dir, files.find((name) => name.endsWith('.cache')));
  return { dir, vault, id, expiry, auth, cache };
}

test('仅落盘加密记录，重启后原 Cookie 恢复账号和 Map 缓存', async (t) => {
  const { dir, vault, id, auth, cache } = await fixture(t);
  assert.equal(vault.size, 1);
  assert.equal(vault.has(id), true);
  assert.equal(vault.has(cookie()), false);
  assert.equal(await vault.load(cookie(), 'auth'), null);
  const files = await readdir(dir);
  assert.equal(files.length, 2);
  for (const name of files) assert.match(name, /^[0-9a-f]{64}\.(auth|cache)$/);
  for (const file of [auth, cache]) {
    const bytes = await readFile(file);
    for (const secret of [id, Buffer.from(id, 'base64url'), account.token, 'example-data']) {
      assert.equal(bytes.includes(secret), false);
    }
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  }
  if (process.platform !== 'win32') assert.equal((await stat(dir)).mode & 0o777, 0o700);
  assert.ok((await stat(cache)).size < 1_024);
  const reopened = await openVault(pathToFileURL(dir), origin);
  assert.equal(reopened.size, 1);
  assert.deepEqual(await reopened.load(id, 'auth'), account);
  assert.deepEqual(await reopened.load(id, 'cache'), catalog);
  await reopened.remove(id);
  assert.equal(reopened.has(id), false);
  assert.equal(reopened.size, 0);
  assert.deepEqual(await readdir(dir), []);
  assert.equal((await openVault(dir, origin)).size, 0);
});

test('缓存损坏仅删除缓存，身份记录或到期时间被篡改时清除两份', async (t) => {
  const { dir, vault, id, expiry, auth, cache } = await fixture(t);
  const saved = await readFile(cache);
  saved[saved.length - 1] ^= 1;
  await writeFile(cache, saved);
  assert.equal(await vault.load(id, 'cache'), null);
  assert.deepEqual(await vault.load(id, 'auth'), account);
  assert.equal((await readdir(dir)).length, 1);
  await vault.save(id, 'cache', catalog, expiry);
  const bytes = await readFile(auth);
  bytes.writeBigUInt64BE(BigInt(expiry + 10_000), 16);
  await writeFile(auth, bytes);
  const reopened = await openVault(dir, origin);
  assert.equal(await reopened.load(id, 'cache'), null);
  assert.equal(reopened.has(id), false);
  assert.deepEqual(await readdir(dir), []);
});

test('同一账号的不同 Cookie、用途与站点无法互换会话文件', async (t) => {
  const { dir, vault, id, expiry, auth, cache } = await fixture(t);
  const other = cookie();
  const before = await readdir(dir);
  await vault.save(other, 'auth', account, expiry);
  assert.equal(vault.size, 2);
  const second = (await readdir(dir)).find((name) => !before.includes(name));
  await writeFile(cache, await readFile(auth));
  assert.equal(await vault.load(id, 'cache'), null);
  await writeFile(auth, await readFile(join(dir, second)));
  assert.equal(await vault.load(id, 'auth'), null);
  assert.deepEqual(await vault.load(other, 'auth'), account);
  const differentSite = await openVault(dir, 'https://another.example.test');
  assert.equal(differentSite.has(other), false);
  assert.equal(await differentSite.load(other, 'auth'), null);
});

test('重启清理孤立缓存及遗留临时文件，定期清理分别遵循缓存、登录到期时间', async (t) => {
  const { dir, auth, id, expiry } = await fixture(t);
  await unlink(auth);
  await writeFile(auth + '.0123456789abcdef01234567.tmp', 'partial');
  await writeFile(join(dir, 'unrelated.txt'), 'keep');
  const reopened = await openVault(dir, origin);
  assert.equal(reopened.size, 0);
  assert.deepEqual(await readdir(dir), ['unrelated.txt']);
  await reopened.save(id, 'auth', account, expiry);
  await reopened.save(id, 'cache', catalog, expiry - 1);
  await reopened.prune(expiry - 1);
  assert.equal(await reopened.load(id, 'cache'), null);
  assert.equal(reopened.has(id), true);
  await reopened.save(id, 'cache', catalog, expiry + 1);
  await reopened.prune(expiry);
  assert.equal(reopened.has(id), false);
  assert.deepEqual(await readdir(dir), ['unrelated.txt']);
});

test('替换写入使用独立 IV，失败保留原文件，过大记录不加载', async (t) => {
  const { vault, auth, cache, id, expiry } = await fixture(t);
  const original = await readFile(auth);
  await Promise.all([vault.save(id, 'auth', account, expiry), vault.prune()]);
  assert.notDeepEqual(await readFile(auth), original);
  await assert.rejects(vault.save(id, 'auth', { bad() {} }, expiry));
  assert.deepEqual(await vault.load(id, 'auth'), account);
  await truncate(cache, 194 * 1024 * 1024);
  assert.equal(await vault.load(id, 'cache'), null);
  assert.equal(vault.has(id), true);
  await vault.save(id, 'auth', account, Date.now() - 1);
  assert.equal(await vault.load(id, 'auth'), null);
  assert.equal(vault.size, 0);
});

test('拒绝无效 Cookie、未知用途、无到期时间和无对应登录的缓存', async (t) => {
  const { dir, vault, id, expiry } = await fixture(t);
  for (const bad of [undefined, '', '../test', 'a'.repeat(43), id + '=']) {
    assert.equal(vault.has(bad), false);
    assert.equal(await vault.load(bad, 'auth'), null);
    await assert.rejects(vault.save(bad, 'auth', account, expiry));
  }
  await assert.rejects(vault.save(id, 'auth', account, NaN));
  await assert.rejects(vault.load(id, '../test'));
  await vault.save(cookie(), 'cache', catalog, expiry);
  assert.deepEqual(await vault.load(id, 'auth'), account);
  assert.equal((await readdir(dir)).length, 2);
});
