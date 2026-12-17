import { createHash, randomUUID } from 'node:crypto';
import { itemKey, itemSummary, Problem } from './quicker.mjs';

const maxBodyBytes = 24 * 1024 * 1024;
const cacheFormat = 1;
const checkInterval = 20_000;
const deviceInterval = 10 * 60_000;

// 强制核验前后都要与浏览器打开的同一版正文一致，包括同版本号下的代际变更。
function stamp(generation, row) {
  const hash = createHash('sha256').update(JSON.stringify([generation, row.type, row.id, row.revision, row.path]));
  if (row.data) hash.update(row.data);
  return hash.digest('base64url');
}

function summary(row) {
  return { ...itemSummary(row), etag: row.etag };
}

function sameMap(a, b) {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}

export function outdated() {
  const problem = new Problem(409, '云端数据已更新，请刷新目录后打开最新版本。');
  problem.refresh = true;
  return problem;
}

export function requireItem(session, key, etag) {
  const row = session.catalog?.items.get(key);
  if (etag && row?.etag !== etag) throw outdated();
  if (!row) throw new Problem(404, '请先刷新目录，然后选择条目。');
  return row;
}

function mergeSnapshot(previous, next) {
  const reset = !previous || next.rebuilt || next.generation !== previous.generation || !previous.baseline;
  const changed = [];
  const removed = [];
  let panelsChanged = reset || !sameMap(previous.sceneNames, next.sceneNames);
  const validBodies = new Map();
  function index(row, old) {
    if (row !== old || !row.etag) row.etag = stamp(next.generation, row);
    if (row.path) validBodies.set(itemKey(row.type, row.id), row.etag);
    return !old || row !== old && (row.etag !== old.etag || JSON.stringify(row) !== JSON.stringify(old));
  }
  for (const [key, row] of next.items) {
    if (index(row, reset ? null : previous.items.get(key))) {
      changed.push(key);
      if (row.type === 11) panelsChanged = true;
    }
  }
  if (!reset) {
    for (const [key, row] of previous.items) {
      if (next.items.has(key)) continue;
      removed.push(key);
      if (row.type === 11) panelsChanged = true;
    }
    if (previous.panels.size !== next.panels.size) panelsChanged = true;
  }
  for (const [id, row] of next.panels) {
    if (index(row, reset ? null : previous.panels.get(id))) panelsChanged = true;
  }
  const modified = panelsChanged || changed.length || removed.length;
  next.version = modified ? randomUUID() : previous.version;
  next.scenesVersion = panelsChanged ? randomUUID() : previous.scenesVersion;
  next.scenes = panelsChanged ? null : previous.scenes;
  next.delta = reset ? null : modified ? { from: previous.version, changed, removed } : previous.delta;
  next.bodies = new Map();
  next.bodyBytes = 0;
  if (!reset) {
    for (const [key, body] of previous.bodies) {
      if (validBodies.get(key) !== body.etag) continue;
      next.bodies.set(key, body);
      next.bodyBytes += body.size;
    }
  }
}

// 单会话保留最近一版差量。跨多版的标签页只需要重新取得摘要，不触发上游全拉。
export function catalogResponse(catalog, version) {
  if (!catalog) return { items: [], syncedAt: null };
  const result = {
    version: catalog.version, scenesVersion: catalog.scenesVersion,
    syncedAt: new Date(catalog.checkedAt).toISOString(),
  };
  if (version === catalog.version) return { ...result, unchanged: true };
  if (catalog.delta && version === catalog.delta.from) {
    return { ...result, changes: catalog.delta.changed.map((key) => summary(catalog.items.get(key))),
      removed: catalog.delta.removed };
  }
  return { ...result, items: Array.from(catalog.items.values(), summary) };
}

export async function refresh(client, session, { auto = false, reconnect = false, full = false } = {}) {
  const previous = session.catalog;
  const now = Date.now();
  const force = !auto || session.restored || !previous || now - previous.verifiedAt >= deviceInterval;
  if (!force && !reconnect) {
    // 极旧的目录响应无基线时只能完整拉取，避免每分钟退化为一次全量下载。
    const interval = previous.baseline && previous.generation ? checkInterval : deviceInterval;
    if (now - previous.checkedAt < interval) return;
  }
  const next = full ? await client.pullCatalog(session) : await client.refreshCatalog(session, { force });
  // 轻量检查只更新本机检查时间，不推进服务器的增量基线。
  if (previous && next.referenceIndex === previous.referenceIndex && next.items === previous.items && next.panels === previous.panels
      && next.baseline === previous.baseline && next.sceneNames === previous.sceneNames && !next.rebuilt) {
    previous.checkedAt = Date.now();
    if (force) previous.verifiedAt = previous.checkedAt;
  } else {
    mergeSnapshot(previous, next);
    next.checkedAt = Date.now();
    next.verifiedAt = force || next.baseline !== previous?.baseline ? next.checkedAt : previous.verifiedAt;
    session.catalog = next;
    if (!previous || next.version !== previous.version || next.baseline !== previous.baseline) session.cacheDirty = true;
  }
  session.restored = false;
}

function putBody(session, row, content) {
  if (!row.etag || !content) return;
  const size = Buffer.byteLength(content);
  if (size > maxBodyBytes) return;
  const catalog = session.catalog;
  const key = itemKey(row.type, row.id);
  const { bodies } = catalog;
  if (bodies.has(key)) catalog.bodyBytes -= bodies.get(key).size;
  bodies.delete(key);
  while (catalog.bodyBytes + size > maxBodyBytes && bodies.size) {
    const first = bodies.keys().next().value;
    catalog.bodyBytes -= bodies.get(first).size;
    bodies.delete(first);
  }
  bodies.set(key, { etag: row.etag, content, size });
  catalog.bodyBytes += size;
  session.cacheDirty = true;
}

// 动作预览、原文下载、场景批量组装及发布读取共用同一份按版本隔离的正文缓存。
export function cacheClient(source) {
  async function loadContents(session, rows) {
    const { bodies } = session.catalog;
    const missing = [];
    const results = rows.map((row, i) => {
      const key = itemKey(row.type, row.id);
      const body = bodies.get(key);
      if (!body || body.etag !== row.etag) {
        missing.push(i);
        return null;
      }
      bodies.delete(key);
      bodies.set(key, body);
      return body.content;
    });
    if (missing.length) {
      const values = await source.loadContents(session, missing.map((i) => rows[i]));
      missing.forEach((i, n) => {
        results[i] = values[n];
        putBody(session, rows[i], values[n]);
      });
    }
    return results;
  }
  return {
    ...source, loadContents,
    // 账号设置只在清理引用时临时解析，不进入可下载的正文缓存。
    loadReferences: (session, rows) => source.loadContents(session, rows),
    async readItem(session, item) {
      if (item.data || !item.path) return source.readItem(session, item);
      const [data] = await loadContents(session, [item]);
      if (!data) throw outdated();
      return data;
    },
  };
}

// 落盘仅含服务端目录、基线与受限正文，不保存发布预览、请求体和前端草稿。
export function snapshot(session) {
  if (!session.catalog) return null;
  const { generation, baseline, syncedAt, checkedAt, verifiedAt, version, scenesVersion, items, panels,
    sceneNames, sceneNameKeys, bodies, bodyBytes } = session.catalog;
  return {
    format: cacheFormat, accountId: session.accountId,
    catalog: { generation, baseline, syncedAt, checkedAt, verifiedAt, version, scenesVersion, items,
      panels, sceneNames, sceneNameKeys, bodies, bodyBytes, referenceIndex: session.catalog.referenceIndex,
      reservedIds: session.catalog.reservedIds },
  };
}

export function restoredCatalog(session, value) {
  if (value?.format !== cacheFormat || value.accountId !== session.accountId) return null;
  const catalog = value.catalog;
  if (catalog?.reservedIds !== undefined && !(catalog.reservedIds instanceof Set)) return null;
  if (!catalog?.version || !catalog.scenesVersion || !Number.isFinite(catalog.checkedAt)
      || !Number.isFinite(catalog.verifiedAt) || !Number.isSafeInteger(catalog.bodyBytes)
      || catalog.bodyBytes < 0 || catalog.bodyBytes > maxBodyBytes
      || !['items', 'panels', 'sceneNames', 'sceneNameKeys', 'bodies'].every((key) => catalog[key] instanceof Map)) return null;
  // 旧索引可能只有 GUID，或把动态变量和无法解析的链接混在一起。首次删除前再完整拉取。
  if (catalog.referenceIndex instanceof Map) {
    for (const row of catalog.referenceIndex.values()) {
      if (row?.references !== null && (!Array.isArray(row?.nameHashes) || row.dynamic === true)) {
        return { ...catalog, referenceIndex: undefined };
      }
    }
  }
  return catalog;
}
