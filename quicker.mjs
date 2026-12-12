import { arch, platform, release } from 'node:os';

const api = 'https://api.getquicker.net';
const syncApi = 'https://sync.getquicker.net';
const emptyGuid = '00000000-0000-0000-0000-000000000000';
const supportedTypes = new Set([1, 2]);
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

  async function pullCatalog(session) {
    let generation = null;
    let cursor = null;
    let bytes = 0;
    const items = new Map();
    for (let pageNumber = 0; pageNumber < 500; pageNumber++) {
      const page = await sync('Pull', session, generation, { PageSize: 100, ContinueToken: cursor });
      const pageGeneration = guid(field(page, 'storeGenerationId'));
      const stop = field(page, 'stop');
      if (pageNumber === 0 && pageGeneration && field(stop, 'stopCode') === 'STORE_GENERATION_CHANGED'
          && !field(stop, 'stopOnThisDevice') && !field(stop, 'forceSignOut')) {
        generation = pageGeneration;
        continue;
      }
      checkStop(stop);
      if (generation && pageGeneration !== generation) {
        throw new SyncStopped(409, '同步期间云端数据代际已变化，请重新刷新目录。');
      }
      generation = pageGeneration;

      const pageItems = field(page, 'items');
      if (!Array.isArray(pageItems)) throw new Problem(502, 'Quicker 未返回有效的同步目录。');
      for (const row of pageItems) {
        const type = field(row, 'itemType');
        if (!supportedTypes.has(type) || field(row, 'isDeleted')) continue;
        const id = guid(field(row, 'itemId'));
        const revision = field(row, 'baseRevision');
        if (!id || !Number.isSafeInteger(revision)) throw new Problem(502, 'Quicker 返回了无效的条目版本。');
        const metadata = parseObject(field(row, 'itemMetadata'));
        const item = {
          id,
          type,
          revision,
          title: text(field(metadata, 'title'), 400) || id,
          description: text(field(metadata, 'description'), 20_000),
          updated: text(field(row, 'lastUpdateTimeUtc'), 50),
          path: text(field(row, 'itemDataPath')),
          data: field(row, 'itemData'),
          references: field(row, 'referencedItems'),
          templateId: guid(field(row, 'templateId')),
        };
        if (item.data != null && typeof item.data !== 'string') {
          throw new Problem(502, 'Quicker 返回了格式异常的条目正文。');
        }
        bytes += Buffer.byteLength(item.data ?? '') + Buffer.byteLength(item.description);
        if (bytes > maxCatalogBytes) throw new Problem(413, '该账号的动作和子程序目录超过本工具的会话容量。');
        items.set(itemKey(type, id), item);
      }
      const hasMore = field(page, 'hasMore');
      if (hasMore === false) return { generation, items, syncedAt: new Date().toISOString() };
      const next = field(page, 'continueToken');
      if (hasMore !== true || !Number.isSafeInteger(next) || next <= (cursor ?? 0)) {
        throw new Problem(502, 'Quicker 返回的同步分页标记无效。');
      }
      cursor = next;
    }
    throw new Problem(413, '目录超出本工具单次同步范围。');
  }

  async function readItem(session, item) {
    if (typeof item.data === 'string' && item.data) return item.data;
    if (!item.path) throw new Problem(404, '这个条目没有可下载的正文。');
    const generation = session.catalog.generation;
    const result = await sync('LoadItemContents', session, generation, {
      Items: [{ ItemId: item.id, Revision: item.revision, ItemDataPath: item.path }],
    });
    checkStop(field(result, 'stop'));
    if (generation && guid(field(result, 'storeGenerationId')) !== generation) {
      throw new SyncStopped(409, '云端数据代际已变化，请重新刷新目录。');
    }
    const items = field(result, 'items');
    const match = Array.isArray(items) && items.find((entry) =>
      guid(field(entry, 'itemId')) === item.id && field(entry, 'revision') === item.revision
      && field(entry, 'itemDataPath') === item.path);
    const data = field(match, 'itemData');
    if (typeof data !== 'string' || !data) throw new Problem(409, '该正文版本已不可用，请刷新目录。');
    return data;
  }

  const releasePath = '/api/v2/shared-action-releases';
  return {
    version,
    authenticate,
    pullCatalog,
    readItem,
    capabilities: (session) => request(api, releasePath + '/capabilities', { method: 'GET', token: session.token }),
    publishingState: (session, id) => request(api, releasePath + '/' + id + '/publishing-state', {
      method: 'GET', token: session.token, missingShare: true,
    }),
    submitRelease: (session, body) => request(api, releasePath, { body, token: session.token }),
  };
}

function checkStop(stop) {
  if (!stop) return;
  const reason = text(field(stop, 'stopReason'), 300);
  if (field(stop, 'forceSignOut')) throw new Problem(401, reason || 'Quicker 要求退出登录。');
  if (field(stop, 'stopCode') === 'STORE_GENERATION_CHANGED' || field(stop, 'stopCode') === 'BASELINE_EXPIRED') {
    throw new SyncStopped(409, '云端数据代际或基线已变化，请重新刷新目录。');
  }
  throw new SyncStopped(403, reason || 'Quicker 暂停了当前账号或设备的同步。');
}

export function itemKey(type, id) {
  return type + ':' + id;
}

export function itemSummary(item) {
  const { id, type, revision, title, description, updated } = item;
  return { key: itemKey(type, id), id, type, revision, title, description, updated };
}
