import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { deserialize, serialize } from 'node:v8';
import { deflateRaw, inflateRaw } from 'node:zlib';

const compress = promisify(deflateRaw);
const decompress = promisify(inflateRaw);
const MiB = 1024 * 1024;
const limits = new Map([['auth', MiB], ['cache', 192 * MiB]]);
const headerSize = 16 + 8 + 12; // 版本、站点和用途的摘要前缀，UTC 毫秒，随机 IV
const tagSize = 16;
const recordName = /^([0-9a-f]{64})\.(auth|cache)$/;
const temporaryName = /^[0-9a-f]{64}\.(auth|cache)\.[0-9a-f]{24}\.tmp$/;

function maxBytes(kind) {
  if (!limits.has(kind)) throw new TypeError('未知的会话存储类型。');
  return limits.get(kind);
}

function digest(...parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest();
}

async function erase(file) {
  try {
    await unlink(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function replace(file, chunks) {
  const temp = file + '.' + randomBytes(12).toString('hex') + '.tmp';
  const handle = await open(temp, 'wx', 0o600);
  try {
    try {
      for (const chunk of chunks) await handle.writeFile(chunk);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, file);
  } finally {
    await erase(temp);
  }
}

export async function openVault(folder, origin) {
  const dir = resolve(folder instanceof URL ? fileURLToPath(folder) : folder);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) throw new Error('会话目录无效。');
  if (process.platform !== 'win32') await chmod(dir, 0o700);
  const auth = new Map();
  const path = (id, kind) => join(dir, id + '.' + kind);
  const domain = (kind) => digest('quicker-web-vault', 1, origin, kind);
  const key = (cookie, kind) => hkdfSync('sha256', Buffer.from(cookie, 'base64url'), domain(kind), 'aes-256-gcm', 32);

  function identify(cookie) {
    if (typeof cookie !== 'string' || !/^[\w-]{43}$/.test(cookie)
        || Buffer.from(cookie, 'base64url').toString('base64url') !== cookie) return null;
    return digest('quicker-web-session-id', origin, cookie).toString('hex');
  }

  // 只在取回浏览器 Cookie 后才有密钥。启动时仅利用文件头淘汰无效候选。
  async function read(id, kind, headerOnly) {
    const file = path(id, kind);
    try {
      if (!(await lstat(file)).isFile()) return null;
      const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const { size } = await handle.stat();
        if (size <= headerSize + tagSize || size > maxBytes(kind) + MiB) return null;
        const header = Buffer.alloc(headerSize);
        if ((await handle.read(header)).bytesRead !== headerSize
            || !header.subarray(0, 16).equals(domain(kind).subarray(0, 16))) return null;
        const expiresAt = Number(header.readBigUInt64BE(16));
        if (!Number.isSafeInteger(expiresAt)) return null;
        return { header, expiresAt, body: headerOnly ? null : await handle.readFile() };
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function discard(id, kind) {
    if (kind === 'auth') {
      auth.delete(id);
      await erase(path(id, 'auth'));
    }
    await erase(path(id, 'cache'));
    return null;
  }

  async function prune(now) {
    const active = new Map();
    const caches = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      if (temporaryName.test(entry.name)) {
        await erase(join(dir, entry.name));
        continue;
      }
      const match = recordName.exec(entry.name);
      if (!match) continue;
      const [, id, kind] = match;
      const record = await read(id, kind, true);
      if (!record || record.expiresAt <= now) await erase(path(id, kind));
      else if (kind === 'auth') active.set(id, record.expiresAt);
      else caches.push(id);
    }
    for (const id of caches) if (!active.has(id)) await erase(path(id, 'cache'));
    auth.clear();
    for (const [id, expiry] of active) auth.set(id, expiry);
  }

  async function save(cookie, kind, value, expiresAt) {
    const limit = maxBytes(kind);
    const id = identify(cookie);
    if (!id || !Number.isSafeInteger(expiresAt)) throw new TypeError('会话标识或过期时间无效。');
    if (expiresAt <= Date.now() || value === null) return discard(id, kind);
    if (!value || typeof value !== 'object') throw new TypeError('会话数据必须是对象。');
    if (kind === 'cache' && !(auth.get(id) > Date.now())) return discard(id, 'auth');
    const bytes = serialize(value);
    if (bytes.length > limit) throw new RangeError('会话数据超出存储上限。');
    const payload = await compress(bytes, { level: 3, maxOutputLength: limit + MiB - headerSize - tagSize });
    const header = Buffer.alloc(headerSize);
    domain(kind).copy(header, 0, 0, 16);
    header.writeBigUInt64BE(BigInt(expiresAt), 16);
    const iv = randomBytes(12);
    iv.copy(header, 24);
    const cipher = createCipheriv('aes-256-gcm', key(cookie, kind), iv);
    cipher.setAAD(header);
    const encrypted = cipher.update(payload);
    await replace(path(id, kind), [header, encrypted, cipher.final(), cipher.getAuthTag()]);
    if (kind === 'auth') auth.set(id, expiresAt);
  }

  async function load(cookie, kind) {
    const limit = maxBytes(kind);
    const id = identify(cookie);
    if (!id) return null;
    if (!(auth.get(id) > Date.now())) return discard(id, 'auth');
    if (kind === 'cache' && !(await load(cookie, 'auth'))) return null;
    const record = await read(id, kind, false);
    if (!record || record.expiresAt <= Date.now()) return discard(id, kind);
    const { header, body } = record;
    try {
      const decipher = createDecipheriv('aes-256-gcm', key(cookie, kind), header.subarray(24));
      decipher.setAAD(header);
      decipher.setAuthTag(body.subarray(-tagSize));
      const payload = decipher.update(body.subarray(0, -tagSize));
      decipher.final(); // 认证通过后才解压和反序列化。
      const value = deserialize(await decompress(payload, { maxOutputLength: limit }));
      if (value && typeof value === 'object' && record.expiresAt > Date.now()) {
        return auth.get(id) > Date.now() ? value : discard(id, 'auth');
      }
    } catch {
      // 损坏的缓存可以重新同步，身份记录无效时必须同时撤销缓存。
    }
    return discard(id, kind);
  }

  // 避免定时清理与临时文件的写入、替换交错。
  let pending = Promise.resolve();
  function run(task) {
    const next = pending.then(task);
    pending = next.then(() => {}, () => {}); // 队列只保留完成状态，避免长期引用解密后的整份目录。
    return next;
  }

  await prune(Date.now());
  return {
    get size() { return auth.size; },
    has: (cookie) => auth.get(identify(cookie)) > Date.now(),
    prune: (now = Date.now()) => run(() => prune(now)),
    remove: (cookie) => run(() => {
      const id = identify(cookie);
      if (id) return discard(id, 'auth');
    }),
    save: (...args) => run(() => save(...args)),
    load: (...args) => run(() => load(...args)),
  };
}
