import { createHash, randomBytes } from 'node:crypto';
import { snapshot, restoredCatalog } from './cache.mjs';
import { Problem } from './quicker.mjs';

const shortTtl = 8 * 60 * 60_000;
const rememberTtl = 90 * 24 * 60 * 60_000;
const maximumSessions = 4;
const tag = (cookie) => createHash('sha256').update('quicker-tab-v1:' + cookie).digest('base64url').slice(0, 22);

export function sessionStore(vault) {
  const sessions = new Map();
  const queues = new Map();
  let logins = 0;

  function full() {
    let count = (vault?.size ?? 0) + logins;
    for (const session of sessions.values()) if (!session.persistent) count++;
    return count >= maximumSessions;
  }

  async function revoke(id) {
    const session = sessions.get(id);
    sessions.delete(id);
    if (session?.persistent || vault?.has(id)) await vault.remove(id);
  }

  async function login(account, remember) {
    if (full()) throw new Problem(429, '登录会话已满，请先退出一个旧会话。');
    logins++;
    try {
      const id = randomBytes(32).toString('base64url');
      const persistent = Boolean(remember && vault);
      const { accountId, profile, token, expiry, isPro } = account;
      const ttl = persistent && Number.isFinite(expiry) ? rememberTtl : shortTtl;
      const expiresAt = Math.min(Date.now() + ttl, expiry || Infinity);
      if (expiresAt <= Date.now()) throw new Problem(401, '登录会话已过期。');
      const auth = { format: 1, accountId, profile, token, expiry, isPro, expiresAt };
      if (persistent) {
        try {
          await vault.save(id, 'auth', auth, expiresAt);
        } catch {
          throw new Problem(503, '暂时无法保存登录状态，请取消勾选保持登录后重试。');
        }
      }
      const session = { ...auth, persistent, tag: tag(id) };
      sessions.set(id, session);
      return { id, session };
    } finally {
      logins--;
    }
  }

  async function get(id) {
    if (!id) return null;
    let session = sessions.get(id);
    if (!session && vault?.has(id)) {
      const auth = await vault.load(id, 'auth');
      if (!auth || auth.format !== 1 || !auth.accountId || !auth.profile || !auth.token
          || !(auth.expiresAt > Date.now()) || (auth.expiry && auth.expiry <= Date.now())) {
        await vault.remove(id);
        return null;
      }
      const cache = await vault.load(id, 'cache');
      if (!vault.has(id)) return null;
      session = { ...auth, persistent: true, tag: tag(id), restored: true, catalog: restoredCatalog(auth, cache) };
      sessions.set(id, session);
    }
    if (session && session.expiresAt <= Date.now()) {
      await revoke(id);
      return null;
    }
    return session;
  }

  async function persist(id, session) {
    if (!session?.persistent || !session.cacheDirty || sessions.get(id) !== session) return;
    try {
      await vault.save(id, 'cache', snapshot(session), session.catalog ? session.expiresAt : 0);
      session.cacheDirty = false;
    } catch {
      // 新快照未能完整写入时不可在下次恢复时复活旧基线。保留当前内存缓存，稍后重试。
      await vault.save(id, 'cache', null, 0);
      console.error('同步缓存持久化失败，已清理旧快照。');
    }
  }

  // 不同账号互不等待，同一个浏览器的多标签页共享串行的目录和正文读取。
  async function serial(id, task) {
    let queue = queues.get(id);
    if (!queue) {
      queue = { pending: Promise.resolve(), count: 0 };
      queues.set(id, queue);
    }
    if (queue.count >= 16) throw new Problem(429, '正在处理较多请求，请稍后重试。');
    const next = queue.pending.then(task);
    queue.pending = next.catch(() => {});
    queue.count++;
    try {
      return await next;
    } finally {
      if (!--queue.count) queues.delete(id);
    }
  }

  async function run(id, task) {
    if (!id || (!sessions.has(id) && !vault?.has(id))) return task(null);
    return serial(id, async () => {
      const session = await get(id);
      try {
        return await task(session);
      } finally {
        await persist(id, session);
      }
    });
  }

  async function prune() {
    const now = Date.now();
    for (const [id, session] of sessions) {
      if (session.expiresAt <= now && !queues.has(id)) sessions.delete(id);
    }
    await vault?.prune(now);
  }
  return { full, login, revoke, run, serial, prune };
}
