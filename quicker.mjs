import { arch, platform, release } from 'node:os';
import { resourceInfo } from './public/model.js';

const api = 'https://api.getquicker.net';
const syncApi = 'https://sync.getquicker.net';
const emptyGuid = '00000000-0000-0000-0000-000000000000';
const supportedTypes = new Set([1, 2, 3, 11]);
const maxResponseBytes = 32 * 1024 * 1024;
const maxCatalogBytes = 32 * 1024 * 1024;

export class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export class SyncStopped extends Problem {}

export function field(object, name) {
  if (!object || typeof object !== 'object') return undefined;
  const key = Object.keys(object).find((key) => key.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : object[key];
}

export function text(value, maxLength = Infinity) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

export function guid(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    && value !== emptyGuid ? value.toLowerCase() : null;
}

export function parseObject(value, preserveNumbers = false) {
  if (typeof value !== 'string') return null;
  try {
    const parsed = preserveNumbers
      ? JSON.parse(value, (key, value, context) =>
        typeof value === 'number' ? JSON.rawJSON(context.source) : value)
      : JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function readEnvelope(response) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.byteLength;
    if (bytes > maxResponseBytes) throw new Problem(502, 'Quicker 返回的数据超过本工具的单次读取上限。');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

export function createQuickerClient({ fetcher = fetch, version = '2.2.1', deviceId }) {
  const deviceInfo = {
    deviceId,
    deviceName: 'Quicker Web Sync',
    platform: { win32: 1, darwin: 2, linux: 3 }[platform()] ?? 0,
    osVersion: release(),
    osBuild: release(),
    osArch: arch() === 'x64' ? 'x64' : arch(),
    utcOffsetMinutes: -new Date().getTimezoneOffset(),
    softVersion: version,
  };

  async function request(base, path, { method = 'POST', body, token, missingShare = false, login = false } = {}) {
    let response;
    let envelope;
    try {
      response = await fetcher(base + path, {
        method,
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
        headers: {
          Accept: 'application/json',
          'User-Agent': 'quicker-web-sync/0.1',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
      });
      envelope = await readEnvelope(response);
    } catch (error) {
      if (error instanceof Problem) throw error;
      throw new Problem(502, '暂时无法联系 Quicker 服务，请稍后重试。');
    }

    const success = field(envelope, 'isSuccess') ?? field(envelope, 'success');
    const errorCode = Number(field(envelope, 'errorCode'));
    if (missingShare && response.status === 404 && success === false && errorCode === 1003) return null;
    if (response.status === 429) throw new Problem(429, 'Quicker 请求过于频繁，请稍后重试。');
    if (response.status === 401 || (login && (response.status === 400 || response.status === 403))) {
      throw new Problem(401, login ? '登录失败，请检查 Quicker 账号和密码或临时登录令牌。' : 'Quicker 会话已失效，请重新登录。');
    }
    if (response.status === 403) throw new Problem(403, 'Quicker 拒绝访问。请检查账号权限以及分享归属。');
    if (response.status === 409 || errorCode === 1004) {
      throw new Problem(409, '分享版本已变化，请重新准备发布。');
    }
    const data = field(envelope, 'data');
    if (response.ok && success === true && data && typeof data === 'object') return data;
    if (response.ok && success === false) {
      const message = login
        ? '登录失败，请检查 Quicker 账号和密码或临时登录令牌。'
        : text(field(envelope, 'message'), 300) || 'Quicker 拒绝了本次操作。';
      throw new Problem(login ? 401 : 422, message);
    }
    throw new Problem(502, 'Quicker 服务返回异常（HTTP ' + response.status + '）。');
  }

  async function authenticate({ username, password, token }) {
    const result = await request(api, '/api/account/authenticate2', {
      login: true,
      body: JSON.stringify({
        ...(token ? { Token: token } : { UserName: username, Password: password }),
        SoftVersion: version,
        MachineName: deviceInfo.deviceName,
        OsVersion: deviceInfo.osVersion,
        Is64Bit: arch().endsWith('64'),
        Channel: '',
      }),
    });
    if (field(result, 'mastUpdate') === true) throw new Problem(422, 'Quicker 要求客户端升级。');

    const user = field(result, 'userInfo');
    const name = text(field(user, 'userName'), 256) || text(field(user, 'email'), 256);
    const accountId = text(field(user, 'userId'), 128);
    const bearer = text(field(user, 'token'));
    if (!accountId || !bearer) throw new Problem(502, 'Quicker 未返回完整的账号会话。');
    const tokenExpiry = field(user, 'tokenExpireTimeUtc');
    const expiry = typeof tokenExpiry === 'string'
      ? Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(tokenExpiry) ? tokenExpiry : tokenExpiry + 'Z')
      : NaN;
    if (Number.isFinite(expiry) && expiry <= Date.now()) throw new Problem(401, 'Quicker 返回的登录会话已过期。');
    return {
      accountId,
      profile: { name: text(field(user, 'nickName'), 180) || name || 'Quicker 用户', username: name },
      token: bearer,
      expiry,
      isPro: [3, '3', 'Pro'].includes(field(user, 'memberLevel')),
    };
  }

  function sync(path, session, generation, extra) {
    return request(syncApi, '/api/Sync/' + path, {
      token: session.token,
      body: JSON.stringify({
        DeviceInfo: deviceInfo,
        IsProNow: session.isPro,
        LocalTimeUtc: new Date().toISOString(),
        ClientStoreGenerationId: generation,
        ...extra,
      }),
    });
  }

  async function fullPull(session, generation, previous) {
    const catalog = newCatalog(generation);
    const writer = catalogWriter(catalog, previous);
    let cursor = null;
    for (let pageNumber = 0; pageNumber < 500; pageNumber++) {
      const page = await sync('Pull', session, catalog.generation, { PageSize: 100, ContinueToken: cursor });
      const pageGeneration = checkCatalogResponse(page, catalog.generation);
      if (cursor === null) {
        catalog.generation = pageGeneration;
        // 以首个有效页的服务端开始时间为基线，补齐翻页期间发生的变更。
        catalog.baseline = timestamp(page);
      } else if (pageGeneration !== catalog.generation) {
        throw new CatalogReset(pageGeneration);
      }
      writer(field(page, 'items') ?? []);
      const hasMore = field(page, 'hasMore');
      if (hasMore === false) {
        if (catalog.baseline && catalog.generation) return syncChanges(session, catalog);
        // 兼容未提供同步水位的旧服务，仅允许整份刷新。
        catalog.syncedAt = new Date().toISOString();
        return catalog;
      }
      const next = field(page, 'continueToken');
      if (hasMore !== true || !Number.isSafeInteger(next) || next <= (cursor ?? 0)) {
        throw new Problem(502, 'Quicker 返回的同步分页标记无效。');
      }
      cursor = next;
    }
    throw new Problem(413, '目录超出本工具单次同步范围。');
  }

  async function syncChanges(session, current) {
    // 只接收下行。不构造上传项或声称已知服务器版本，重复返回的版本在本地复用。
    const result = await sync('Sync', session, current.generation, {
      IsFirstSync: false, BaselineTimestamp: current.baseline, UpdatedItems: [], LocalItemsSinceBaseline: [],
    });
    checkCatalogResponse(result, current.generation, current.baseline);
    const conflicts = field(result, 'conflictItems') ?? [];
    if (field(result, 'hasConflicts') || !Array.isArray(conflicts) || conflicts.length) {
      throw new Problem(409, '云端同步返回冲突，本次未更新目录。');
    }
    const receipts = field(result, 'pc2ServerResults') ?? [];
    const baseline = timestamp(result);
    if (!baseline || baseline < current.baseline || field(result, 'continueToken')
        || !Array.isArray(receipts) || receipts.length) {
      throw new Problem(502, 'Quicker 未返回完整的只读同步结果。');
    }

    const rows = field(result, 'server2PcItems') ?? [];
    if (!Array.isArray(rows)) throw new Problem(502, 'Quicker 未返回有效的同步目录。');
    const catalog = newCatalog(current.generation, current);
    if (rows.length) catalogWriter(catalog)(rows);
    catalog.baseline = baseline;
    catalog.syncedAt = new Date().toISOString();
    return catalog;
  }

  async function updateCatalog(session, { full = false, force = false } = {}) {
    const current = session.catalog;
    const generation = guid(current?.generation);
    const baseline = current?.baseline;
    try {
      if (full || !generation || !Number.isSafeInteger(baseline) || baseline <= 0) {
        const catalog = await fullPull(session, generation, current);
        catalog.rebuilt = Boolean(current && (baseline || current.generation !== catalog.generation));
        return catalog;
      }
      if (!force) {
        const result = await request(syncApi, '/api/Sync/CheckForUpdates', {
          token: session.token,
          body: JSON.stringify({ BaselineTimestamp: baseline, ClientStoreGenerationId: generation }),
        });
        checkCatalogResponse(result, generation, baseline, { polling: true });
        const hasUpdates = field(result, 'hasUpdates');
        // 轮询的 ServerTimestamp 只是检查时间，绝不能作为下次增量基线。
        if (hasUpdates === false) return { ...current, rebuilt: false };
        if (hasUpdates !== true) throw new Problem(502, 'Quicker 未返回有效的更新状态。');
      }
      return await syncChanges(session, current);
    } catch (error) {
      if (!(error instanceof CatalogReset)) {
        if (error.status === 403 && !(error instanceof SyncStopped)) {
          throw new SyncStopped(403, 'Quicker 拒绝同步，请检查账号和设备状态。');
        }
        throw error;
      }
      // 初始空库也可能需协商第一代标识。仅重试一次，不把旧数据拼接到新代际。
      try {
        const catalog = await fullPull(session, error.generation);
        catalog.rebuilt = Boolean(current);
        return catalog;
      } catch (failure) {
        if (failure.status === 401 || failure instanceof SyncStopped) throw failure;
        throw new SyncStopped(failure.status || 409, '云端数据需要重建，但本次拉取未完成，请重新刷新目录。');
      }
    }
  }

  const pullCatalog = (session) => updateCatalog(session, { full: true });
  const refreshCatalog = (session, { force = false } = {}) => updateCatalog(session, { force });

  async function loadContents(session, requested) {
    const generation = session.catalog.generation;
    const result = await sync('LoadItemContents', session, generation, {
      Items: requested.map(({ id, revision, path }) => ({ ItemId: id, Revision: revision, ItemDataPath: path })),
    });
    checkStop(field(result, 'stop'));
    if (generation && guid(field(result, 'storeGenerationId')) !== generation) {
      throw new SyncStopped(409, '云端数据代际已变化，请重新刷新目录。');
    }
    const items = field(result, 'items');
    if (!Array.isArray(items)) throw new Problem(502, 'Quicker 未返回有效的正文列表。');
    const byId = new Map(items.map((entry) => [guid(field(entry, 'itemId')), entry]));
    return requested.map((item) => {
      const match = byId.get(item.id);
      if (field(match, 'revision') !== item.revision || field(match, 'itemDataPath') !== item.path) return null;
      const data = field(match, 'itemData');
      return typeof data === 'string' ? data : null;
    });
  }

  async function readItem(session, item) {
    if (typeof item.data === 'string' && item.data) return item.data;
    if (!item.path) throw new Problem(404, '这个条目没有可下载的正文。');
    const [data] = await loadContents(session, [item]);
    if (!data) throw new Problem(409, '该正文版本已不可用，请刷新目录。');
    return data;
  }

  const releasePath = '/api/v2/shared-action-releases';
  return {
    version,
    authenticate,
    pullCatalog,
    refreshCatalog,
    loadContents,
    readItem,
    capabilities: (session) => request(api, releasePath + '/capabilities', { method: 'GET', token: session.token }),
    publishingState: (session, id) => request(api, releasePath + '/' + id + '/publishing-state', {
      method: 'GET', token: session.token, missingShare: true,
    }),
    submitRelease: (session, body) => request(api, releasePath, { body, token: session.token }),
  };
}

class CatalogReset extends SyncStopped {
  constructor(generation) {
    super(409, '云端数据代际或基线已变化，请重新刷新目录。');
    this.generation = generation;
  }
}

function timestamp(response) {
  const value = field(response, 'serverTimestamp');
  if (value == null) return null;
  if (!Number.isSafeInteger(value) || value <= 0) throw new Problem(502, 'Quicker 返回了无效的服务端时间。');
  return value;
}

function checkCatalogResponse(result, generation, baseline, { polling = false } = {}) {
  const reported = field(result, 'storeGenerationId');
  const actual = guid(reported);
  checkStop(field(result, 'stop'), actual ?? generation);
  // 轻量检查可能未填充 BaseResponse 的代际字段。只允许该路径沿用本地代际，
  // 后续有变更时仍须由 Sync 确认，绝不将无代际的数据合入现有目录。
  if (!actual && ((reported && reported !== emptyGuid) || (generation && !polling))) {
    throw new Problem(502, 'Quicker 未返回有效的数据代际，请重新刷新目录。');
  }
  const earliest = field(result, 'earliestSafeBaselineTimestamp');
  if ((generation && actual && generation !== actual) || (baseline && Number.isSafeInteger(earliest) && baseline < earliest)) {
    throw new CatalogReset(actual ?? generation);
  }
  return actual;
}

function newCatalog(generation, source) {
  return {
    generation, baseline: null, syncedAt: null, rebuilt: false,
    items: new Map(source?.items), panels: new Map(source?.panels),
    sceneNames: new Map(source?.sceneNames), sceneNameKeys: new Map(source?.sceneNameKeys),
  };
}

function itemBytes(item) {
  return item ? Buffer.byteLength(item.data ?? '') + Buffer.byteLength(item.description ?? '')
    + Buffer.byteLength(item.icon ?? '') : 0;
}

// 只写新快照的 Map。旧快照中的同版本对象可共享，正文、元数据都不能原地改写。
function catalogWriter(catalog, previous) {
  const { items, panels, sceneNames, sceneNameKeys } = catalog;
  let bytes = 0;
  let panelBytes = 0;
  for (const item of items.values()) bytes += itemBytes(item);
  for (const panel of panels.values()) panelBytes += itemBytes(panel);

  function remove(type, id) {
    if (type === 12) {
      const exe = sceneNameKeys.get(id);
      if (exe) sceneNames.delete(exe);
      sceneNameKeys.delete(id);
    } else if (type === 14) {
      panelBytes -= itemBytes(panels.get(id));
      panels.delete(id);
    } else {
      const key = itemKey(type, id);
      bytes -= itemBytes(items.get(key));
      items.delete(key);
    }
  }

  function apply(row) {
    const type = field(row, 'itemType');
    const id = guid(field(row, 'itemId'));
    const deleted = field(row, 'isDeleted') ?? false;
    if (typeof deleted !== 'boolean') throw new Problem(502, 'Quicker 返回了无效的删除状态。');
    if (deleted) {
      if (!id) throw new Problem(502, 'Quicker 返回了无效的删除条目。');
      // 仅带 ItemId 的墓碑也必须生效。
      if (type == null || type === 0) {
        for (const kind of [...supportedTypes, 12, 14]) remove(kind, id);
      } else remove(type, id);
      return;
    }
    if (!Number.isSafeInteger(type)) throw new Problem(502, 'Quicker 返回了无效的条目类型。');
    if (!supportedTypes.has(type) && type !== 12 && type !== 14) return;
    if (!id) throw new Problem(502, 'Quicker 返回了无效的条目标识。');
    if (type === 12) {
      // 只保留应用名称与删除查找键，不缓存应用设置。
      const metadata = parseObject(field(row, 'itemMetadata'));
      const logicalId = text(field(metadata, 'logicalId'), 1024);
      const name = text(field(metadata, 'title'), 400);
      remove(type, id);
      if (/^exe:.+/i.test(logicalId) && name) {
        const exe = logicalId.slice(4);
        sceneNames.set(exe, name);
        sceneNameKeys.set(id, exe);
      }
      return;
    }
    const revision = field(row, 'baseRevision');
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Problem(502, 'Quicker 返回了无效的条目版本。');
    const path = text(field(row, 'itemDataPath'));
    const panel = type === 14;
    const collection = panel ? panels : items;
    const key = panel ? id : itemKey(type, id);
    const old = collection.get(key);
    const candidate = old ?? (catalog.generation && previous?.generation === catalog.generation
      ? (panel ? previous.panels?.get(id) : previous.items.get(key)) : null);
    if (old && old.revision > revision) return;
    let item = candidate;
    if (!candidate || candidate.type !== type || candidate.revision !== revision || candidate.path !== path) {
      const metadata = parseObject(field(row, 'itemMetadata'));
      const data = field(row, 'itemData');
      const logicalId = text(field(metadata, 'logicalId'), 1024);
      if (panel) {
        item = { id, type, revision, path, logicalId, data: typeof data === 'string' ? data : null };
      } else {
        if (data != null && typeof data !== 'string') throw new Problem(502, 'Quicker 返回了格式异常的条目正文。');
        item = {
          id, type, revision, path, data,
          title: text(field(metadata, 'title'), 400) || logicalId.slice(0, 400) || id,
          description: text(field(metadata, 'description'), 20_000),
          icon: text(field(metadata, 'icon'), 512_000),
          tags: Array.isArray(field(metadata, 'tags'))
            ? field(metadata, 'tags').slice(0, 40).map((tag) => text(tag, 120)).filter(Boolean) : [],
          updated: text(field(row, 'lastUpdateTimeUtc'), 50),
          templateId: guid(field(row, 'templateId')),
        };
      }
    }
    if (old === item) return;
    if (panel) {
      panelBytes -= itemBytes(old);
      if (panelBytes + itemBytes(item) > maxCatalogBytes) item = { ...item, data: null };
      panelBytes += itemBytes(item);
    } else {
      bytes += itemBytes(item) - itemBytes(old);
    }
    collection.set(key, item);
  }

  return (rows) => {
    if (!Array.isArray(rows)) throw new Problem(502, 'Quicker 未返回有效的同步目录。');
    for (const row of rows) apply(row);
    if (bytes > maxCatalogBytes) throw new Problem(413, '该账号的云端目录超过本工具的会话容量。');
  };
}

function checkStop(stop, generation) {
  if (!stop) return;
  const reason = text(field(stop, 'stopReason'), 300);
  if (field(stop, 'forceSignOut')) throw new Problem(401, reason || 'Quicker 要求退出登录。');
  if (field(stop, 'stopOnThisDevice')) throw new SyncStopped(403, reason || 'Quicker 暂停了当前设备的同步。');
  if (field(stop, 'stopCode') === 'STORE_GENERATION_CHANGED' || field(stop, 'stopCode') === 'BASELINE_EXPIRED') {
    throw new CatalogReset(generation);
  }
  throw new SyncStopped(403, reason || 'Quicker 暂停了当前账号或设备的同步。');
}

export function itemKey(type, id) {
  return type + ':' + id;
}

export function itemSummary(item) {
  const { id, type, revision, title, description, updated, icon, tags } = item;
  const info = (type === 11 || type === 3) && item.data ? resourceInfo(type, parseObject(item.data)) : {};
  return { key: itemKey(type, id), id, type, revision, title, description, updated, icon, tags, ...info };
}
