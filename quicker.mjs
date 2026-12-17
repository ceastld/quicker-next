import { createHash, randomUUID } from 'node:crypto';
import { arch, platform, release } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { resourceInfo } from './public/model.js';

const api = 'https://api.getquicker.net';
const syncApi = 'https://sync.getquicker.net';
const emptyGuid = '00000000-0000-0000-0000-000000000000';
const supportedTypes = new Set([1, 2, 3, 11]);
const maxResponseBytes = 32 * 1024 * 1024;
const maxCatalogBytes = 32 * 1024 * 1024;
const panelErrors = {
  conflict: '云端面板版本已变化，请刷新目录后重新编辑。',
  unconfirmed: '无法确认面板是否已保存，请刷新目录核对后再操作。',
  missing: '面板同步信息不完整，请重新拉取云端目录。',
};
const syncErrors = {
  conflict: '云端条目版本已变化，请刷新目录后重新操作。',
  unconfirmed: '无法确认云端更改是否已保存，请刷新目录核对后再操作。',
  missing: '条目同步信息不完整，请重新拉取云端目录。',
};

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
    deviceName: 'Quicker Next',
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
          'User-Agent': 'quicker-next/0.1',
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
        // 同代整拉可能已不再返回过期的墓碑。即使基线失效、不能复用旧正文，也必须保留已知的 ID。
        const known = session.catalog;
        if (known && known.generation === catalog.generation) {
          for (const id of known.reservedIds ?? []) catalog.reservedIds.add(id);
          for (const [key, row] of known.items) if (!catalog.items.has(key)) catalog.reservedIds.add(row.id);
        }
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
      // 老快照必须在第一次增量删除前升级，否则既会移除原行，又无处记录已删除的 ID。
      if (full || !(current?.reservedIds instanceof Set) || !generation || !Number.isSafeInteger(baseline) || baseline <= 0) {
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

  // 各入口限定可写类型，正文、动作墓碑和位置变更分别提交。
  async function savePanel(session, item, raw) {
    const [receipt] = await upload(session, [{ item, raw }], 'panel');
    return receipt;
  }
  const savePlacements = (session, changes) => upload(session, changes, 'placements');
  const deleteActions = (session, items) => upload(session, items, 'delete');
  const savePrograms = (session, changes) => upload(session, changes, 'program');
  const saveProgram = (session, change) => savePrograms(session, [change]);
  async function createAction(session, { id, raw, metadata }) {
    const [receipt] = await upload(session, [{ item: { id, type: 1 }, raw, metadata }], 'createAction');
    return receipt;
  }

  async function upload(session, changes, mode) {
    if (!text(session.token)) throw new Problem(401, 'Quicker 会话已失效，请重新登录。');
    const errors = mode === 'panel' ? panelErrors : syncErrors;
    const { generation, baseline } = session.catalog ?? {};
    if (!guid(generation) || !Number.isSafeInteger(baseline) || baseline <= 0) {
      throw new Problem(409, errors.missing);
    }
    if (!Array.isArray(changes) || !changes.length) throw new Problem(409, errors.conflict);
    // 同桌面端 UploadBatchSize，不拆成无法一次确认的多个批次。
    if (changes.length > 200) throw new Problem(413, '一次最多同步 200 个条目，请减少本次选择。');
    const updates = [];
    const ids = new Set();
    for (const change of changes) {
      const item = mode === 'delete' ? change : change?.item;
      if (!item || ids.has(item.id)) throw new Problem(409, errors.conflict);
      ids.add(item.id);
      updates.push(mode === 'createAction'
        ? prepareCreation(session.catalog, item.id, change.raw, change.metadata)
        : prepareUpdate(session.catalog, item, change.raw, mode, errors, change.metadata));
    }

    try {
      const result = await sync('Sync', session, generation, {
        IsFirstSync: false, BaselineTimestamp: baseline, UpdatedItems: updates, LocalItemsSinceBaseline: [],
      });
      checkCatalogResponse(result, generation, baseline);
      // 此处不合并下行，也不推进基线。上层会从原基线重新核验，避免遗漏并发变更。
      return uploadReceipts(result, updates, baseline, errors);
    } catch (error) {
      if (error instanceof SyncStopped) throw error;
      if (error.status === 403) throw new SyncStopped(403, 'Quicker 拒绝同步，请检查账号和设备状态。');
      if (error.status === 409) throw new Problem(409, errors.conflict);
      if (error.status === 502) throw new Problem(502, errors.unconfirmed);
      throw error;
    }
  }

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
    savePanel,
    savePlacements,
    saveProgram,
    savePrograms,
    createAction,
    deleteActions,
    loadContents,
    readItem,
    capabilities: (session) => request(api, releasePath + '/capabilities', { method: 'GET', token: session.token }),
    publishingState: (session, id) => request(api, releasePath + '/' + id + '/publishing-state', {
      method: 'GET', token: session.token, missingShare: true,
    }),
    // 旧 shared-actions 接口不一定能下载统一发布的 NativeV2 制品。
    downloadRelease: (session, id, revision) => request(api,
      releasePath + '/' + id + '?clientVersion=' + encodeURIComponent(version) + '&revision=' + revision,
      { method: 'GET', token: session.token }),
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

function validRevision(value) {
  return Number.isInteger(value) && value > 0 && value <= 0x7fffffff;
}

// SyncItem 元数据和引用是原始字符串，不能从界面投影重建。信息不全的旧数据仍可浏览。
function syncFields(row, type, logicalId, parsed = parseObject(field(row, 'itemMetadata'))) {
  const metadata = field(row, 'itemMetadata');
  const references = field(row, 'referencedItems') ?? null;
  const template = field(row, 'templateId') ?? null;
  const device = field(row, 'lastUpdateDevice') ?? null;
  const time = field(row, 'serverTimestamp');
  if (!parsed || (type === 14 && (!/^panel:\S/i.test(logicalId) || field(parsed, 'logicalId') !== logicalId))
      || (references !== null && typeof references !== 'string')
      || (template !== null && template !== emptyGuid && !guid(template))
      || (device !== null && typeof device !== 'string')
      || !Number.isSafeInteger(time) || time <= 0) return null;
  return { ItemMetadata: metadata, ReferencedItems: references, TemplateId: template,
    LastUpdateDevice: device, ServerTimestamp: time };
}

function currentBody(catalog, item) {
  if (item.data) return item.data;
  const body = catalog.bodies?.get(itemKey(item.type, item.id));
  return item.path && item.etag && body?.etag === item.etag ? body.content : null;
}

// 旧动作页仅允许改变槽位与排列方式，别名、设备限制和未知数字字段原样保留。
function checkPage(before, after) {
  const original = parseObject(before, true);
  const next = parseObject(after, true);
  const slots = field(next, 'actionRecords');
  const invalid = () => new Problem(422, '动作页正文格式无效。');
  if (!original || !Array.isArray(slots)
      || slots.some((id) => id !== null && id !== '' && id !== emptyGuid && !guid(id))) throw invalid();
  for (const root of [original, next]) {
    const records = Object.keys(root).filter((key) => /^actionRecords$/i.test(key));
    const arrange = Object.keys(root).filter((key) => /^(action)?arrangeType$/i.test(key));
    if (records.length > 1 || arrange.length > 1) throw invalid();
    if (records.length) delete root[records[0]];
    if (arrange.length) {
      const mode = root[arrange[0]];
      const value = typeof mode === 'string' ? mode.toLowerCase() : mode?.rawJSON;
      if (mode != null && !['0', '1', 'positioned', 'followed'].includes(value)) throw invalid();
      delete root[arrange[0]];
    }
  }
  if (!isDeepStrictEqual(original, next)) throw invalid();
}

export function assertNewActionId(catalog, id) {
  if (!guid(id) || guid(id) !== id || id[14] !== '4' || !/[89ab]/.test(id[19])) {
    throw new Problem(422, '仅支持将新建的组合动作保存到账号。');
  }
  if (!catalog?.generation || !catalog.baseline || !(catalog.reservedIds instanceof Set)) throw new Problem(409, syncErrors.missing);
  if (catalog.reservedIds.has(id) || catalog.panels.has(id) || catalog.referenceIndex?.has(id)
      || [...supportedTypes].some((type) => catalog.items.has(itemKey(type, id)))) {
    throw new Problem(409, '该动作 ID 已在账号中使用，请刷新目录核对，不能重复创建。');
  }
}

// 只有新建组合动作可发送零基线条目，不允许通过普通保存或外部指定版本绕过已有条目校验。
function prepareCreation(catalog, id, raw, metadata) {
  assertNewActionId(catalog, id);
  const action = parseObject(raw);
  const title = text(action?.presentation?.title);
  if (action?.id !== id || action.operationType !== 'xAction' || action.operationPayload?.payloadType !== 'xAction'
      || !title || text(parseObject(metadata)?.title) !== title) {
    throw new Problem(422, '仅支持将新建的组合动作保存到账号。');
  }
  return {
    ItemId: id, ItemType: 1, BaseRevision: 0, ServerTimestamp: 0, IsDeleted: false,
    ItemMetadata: metadata, ItemData: raw, ItemDataPath: null, TemplateId: null, ReferencedItems: null,
    LastUpdateDevice: null, ChangeToken: randomUUID(), LastUpdateTimeUtc: new Date().toISOString(),
  };
}

function prepareUpdate(catalog, item, raw, mode, errors, metadata) {
  const { type, id, revision } = item;
  const deleting = mode === 'delete';
  const allowed = mode === 'program' ? type === 1 || type === 2
    : deleting ? type === 1 : type === 14 || (mode === 'placements' && type === 11);
  const current = type === 14 ? catalog.panels.get(id) : catalog.items.get(itemKey(type, id));
  if (!allowed || !guid(id) || current !== item) throw new Problem(409, errors.conflict);
  const original = syncFields(item.sync, type, item.logicalId);
  if (!validRevision(revision) || !original) throw new Problem(409, errors.missing);
  if (mode === 'program') {
    if (guid(field(parseObject(raw), 'id')) !== id || !parseObject(metadata)) throw new Problem(422, errors.missing);
    original.ItemMetadata = metadata;
  } else if (type === 14) {
    const sceneExe = text(field(parseObject(raw), 'sceneExe'));
    if (sceneExe.toLowerCase() !== item.logicalId.slice(6).toLowerCase()) {
      throw new Problem(422, '面板正文格式无效。');
    }
  } else if (type === 11) {
    checkPage(currentBody(catalog, item), raw);
  } else {
    // 仅删除存在的用户动作，未同步的内置动作可能只有入口而没有正文。
    const action = parseObject(currentBody(catalog, item));
    const operation = text(field(action, 'operationType'));
    if (guid(field(action, 'id')) !== id || !operation || /^(?:quicker\.)?builtin(?:[.:]|$)/i.test(operation)
        || field(action, 'isBuiltIn') || field(action, 'isSystemAction')
        || field(parseObject(original.ItemMetadata), 'isBuiltIn')) {
      throw new Problem(422, '无法确认动作正文或动作是内置项，不能删除。');
    }
  }
  return {
    ItemId: id, ItemType: type, BaseRevision: revision, ...original,
    ItemData: deleting ? null : raw, ItemDataPath: null, IsDeleted: deleting,
    ChangeToken: randomUUID(), LastUpdateTimeUtc: new Date().toISOString(),
  };
}

function uploadReceipts(result, updates, baseline, errors) {
  const hasConflicts = field(result, 'hasConflicts');
  const conflicts = field(result, 'conflictItems') ?? [];
  const receipts = field(result, 'pc2ServerResults');
  if (hasConflicts === true || (Array.isArray(conflicts) && conflicts.length)
      || (Array.isArray(receipts) && receipts.some((row) => [2, 'Conflict'].includes(field(row, 'syncResult'))))) {
    throw new Problem(409, errors.conflict);
  }
  const earliest = field(result, 'earliestSafeBaselineTimestamp');
  const serverTime = timestamp(result);
  if ((hasConflicts !== undefined && hasConflicts !== false) || !Array.isArray(conflicts)
      || (earliest != null && (!Number.isSafeInteger(earliest) || earliest < 0))
      || !serverTime || serverTime < baseline || field(result, 'continueToken')
      || !Array.isArray(receipts) || receipts.length !== updates.length) {
    throw new Problem(502, errors.unconfirmed);
  }
  const byId = new Map(receipts.map((row) => [guid(field(row, 'itemId')), row]));
  return updates.map((update) => {
    const receipt = byId.get(update.ItemId);
    const revision = field(receipt, 'revision');
    const itemTime = timestamp(receipt);
    if (![1, 'Success'].includes(field(receipt, 'syncResult'))
        || !validRevision(revision) || revision <= update.BaseRevision
        || !itemTime || itemTime < Math.max(update.ServerTimestamp, baseline)) {
      throw new Problem(502, errors.unconfirmed);
    }
    return { id: update.ItemId, revision };
  });
}

function newCatalog(generation, source) {
  return {
    generation, baseline: null, syncedAt: null, rebuilt: false,
    items: new Map(source?.items), panels: new Map(source?.panels),
    reservedIds: new Set(source?.reservedIds),
    sceneNames: new Map(source?.sceneNames), sceneNameKeys: new Map(source?.sceneNameKeys),
    // 旧快照的增量无法补齐未变化的设置，须保留缺失标志，直到一次完整拉取。
    referenceIndex: source && !(source.referenceIndex instanceof Map) ? undefined : new Map(source?.referenceIndex),
  };
}

// 扫描设置中的触发器、快捷键等引用。
export function referenceIds(raw) {
  const ids = new Set();
  if (typeof raw === 'string') {
    const pattern = /[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|(?<![a-f\d])[a-f\d]{32}(?![a-f\d])/gi;
    for (const [match] of raw.matchAll(pattern)) {
      const value = match.length === 32
        ? match.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : match;
      if (value !== emptyGuid) ids.add(value.toLowerCase());
    }
  }
  return [...ids];
}

// 索引只保留匹配用的摘要，避免把设置正文和动作名称写入缓存。
export function actionNameKey(value) {
  const name = text(value);
  return name && createHash('sha256').update(name.normalize('NFC')).digest('base64url');
}

// 链接、Quicker.RunAction 和 sys:runAction 的嵌套输入可以使用动作名称。
// 仅检查动作引用字段，普通说明、标题和备注不按名称匹配。
export function actionNameReferences(root, raw) {
  const names = new Set();
  let invalidTarget = false;
  function inspect(value, required = false) {
    if (value && typeof value === 'object') {
      // 变量在运行时才有值，不代表它引用了任意一个待删动作。仍检查一同保存的具体值。
      if (text(field(value, 'varKey'))) required = false;
      value = field(value, 'value');
    }
    if (value == null || value === '') {
      if (required) invalidTarget = true;
      return;
    }
    if (typeof value !== 'string') { invalidTarget = true; return; }
    const key = value.split(/[\r\n]/, 1)[0].trim();
    if (!key && required) invalidTarget = true;
    // 表达式不是动作名称。正文内的具体 GUID 由 referenceIds 独立检查。
    if (/^\$[={$]|^\{[^}]+\}/.test(key)) return;
    for (const candidate of [key, key.split('?', 1)[0], key.split(' ', 1)[0]]) {
      const name = candidate.trim();
      if (name && !guid(name)) names.add(name);
    }
  }
  const pending = /actionId|linkAction|legacyActionType|\\u/i.test(raw) ? [root] : [];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== 'object') continue;
    if (!Array.isArray(node)) {
      const kind = text(field(node, 'payloadType') || field(node, 'operationType')).toLowerCase();
      const legacy = field(node, 'legacyActionType');
      if (kind === 'quicker.linkaction' || legacy === 8 || legacy === 'LinkAction') {
        const payload = field(node, 'operationPayload') ?? node;
        const link = field(payload, 'data') ?? field(payload, 'actionId') ?? payload;
        inspect(link, true);
      }
      inspect(field(node, 'actionId'));
    }
    for (const child of Object.values(node)) if (child && typeof child === 'object') pending.push(child);
  }
  return { nameHashes: [...names].map(actionNameKey), invalidTarget };
}

// 公共设置既有对象也有列表。内联和外置正文必须应用相同的检查。
export function settingReferenceData(raw, extra = []) {
  if (typeof raw !== 'string') return null;
  try {
    const root = JSON.parse(raw);
    if (root == null) return null;
    const normalized = JSON.stringify(root);
    const references = [...new Set([...referenceIds(normalized), ...extra])];
    return { references, ...actionNameReferences(root, normalized) };
  } catch {
    return null;
  }
}

function settingReferences(row, id, type) {
  const value = field(row, 'baseRevision');
  const revision = validRevision(value) ? value : 0;
  const path = revision ? text(field(row, 'itemDataPath')) : '';
  const data = field(row, 'itemData');
  const extra = field(row, 'referencedItems');
  const entry = { id, type, revision, path, references: null };
  if (extra != null && typeof extra !== 'string') return { ...entry, path: '' };
  const extraReferences = referenceIds(extra);
  const index = settingReferenceData(data, extraReferences);
  if (index) return { ...entry, ...index };
  if (extraReferences.length) entry.extraReferences = extraReferences;
  return entry;
}

function itemBytes(item) {
  return item ? Buffer.byteLength(item.data ?? '') + Buffer.byteLength(item.description ?? '')
    + Buffer.byteLength(item.icon ?? '') : 0;
}

function syncBytes(item) {
  return item ? Buffer.byteLength(item.sync?.ItemMetadata ?? '') + Buffer.byteLength(item.sync?.ReferencedItems ?? '')
    + Buffer.byteLength(item.sync?.LastUpdateDevice ?? '') + 36 * (item.references?.length ?? 0)
    + 36 * (item.extraReferences?.length ?? 0) + 43 * (item.nameHashes?.length ?? 0)
    + (item.type === 12 || item.type === 13 ? Buffer.byteLength(item.path ?? '') : 0) : 0;
}

// 只写新快照的 Map。旧快照中的同版本对象可共享，正文、元数据都不能原地改写。
function catalogWriter(catalog, previous) {
  const { items, panels, sceneNames, sceneNameKeys, referenceIndex } = catalog;
  let bytes = 0;
  let panelBytes = 0;
  let metadataBytes = 0;
  for (const item of items.values()) {
    bytes += itemBytes(item);
    metadataBytes += syncBytes(item);
  }
  for (const panel of panels.values()) {
    panelBytes += itemBytes(panel);
    metadataBytes += syncBytes(panel);
  }
  for (const row of referenceIndex?.values() ?? []) metadataBytes += syncBytes(row);

  function remove(type, id) {
    if (type === 12 || type === 13) {
      metadataBytes -= syncBytes(referenceIndex?.get(id));
      referenceIndex?.delete(id);
      const exe = sceneNameKeys.get(id);
      if (exe) sceneNames.delete(exe);
      sceneNameKeys.delete(id);
    } else if (type === 14) {
      panelBytes -= itemBytes(panels.get(id));
      metadataBytes -= syncBytes(panels.get(id));
      panels.delete(id);
    } else {
      const key = itemKey(type, id);
      bytes -= itemBytes(items.get(key));
      metadataBytes -= syncBytes(items.get(key));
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
      catalog.reservedIds?.add(id);
      // 仅带 ItemId 的墓碑也必须生效。
      if (type == null || type === 0) {
        for (const kind of [...supportedTypes, 12, 14]) remove(kind, id);
      } else remove(type, id);
      return;
    }
    if (!Number.isSafeInteger(type)) throw new Problem(502, 'Quicker 返回了无效的条目类型。');
    if (!supportedTypes.has(type) && type !== 12 && type !== 13 && type !== 14) {
      if (id) catalog.reservedIds?.add(id);
      return;
    }
    if (!id) throw new Problem(502, 'Quicker 返回了无效的条目标识。');
    if (type === 12 || type === 13) {
      if (referenceIndex?.get(id)?.revision > field(row, 'baseRevision')) return;
      remove(type, id);
      if (referenceIndex) {
        const entry = settingReferences(row, id, type);
        if (metadataBytes + syncBytes(entry) > maxCatalogBytes) {
          referenceIndex.set(id, { id, type, references: null });
        } else {
          referenceIndex.set(id, entry);
          metadataBytes += syncBytes(entry);
        }
      }
      if (type === 13) return;
      const metadata = parseObject(field(row, 'itemMetadata'));
      const logicalId = text(field(metadata, 'logicalId'), 1024);
      const name = text(field(metadata, 'title'), 400);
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
    const writable = panel || type === 1 || type === 2 || type === 11;
    const collection = panel ? panels : items;
    const key = panel ? id : itemKey(type, id);
    const old = collection.get(key);
    const candidate = old ?? (catalog.generation && previous?.generation === catalog.generation
      ? (panel ? previous.panels?.get(id) : previous.items.get(key)) : null);
    if (old && old.revision > revision) return;
    let item = candidate;
    if (!candidate || candidate.type !== type || candidate.revision !== revision || candidate.path !== path
        || !Object.hasOwn(candidate, writable ? 'sync' : 'references')) {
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
      if (writable) item.sync = syncFields(row, type, logicalId, metadata);
      const references = field(row, 'referencedItems');
      if (type === 2 || !writable || (!item.sync && references != null)) {
        item.references = references == null || typeof references === 'string' ? referenceIds(references) : null;
      }
    }
    if (old === item) return;
    metadataBytes -= syncBytes(old);
    if (metadataBytes + syncBytes(item) > maxCatalogBytes) {
      item = { ...item, references: null };
      if (writable) item.sync = null;
    }
    metadataBytes += syncBytes(item);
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
