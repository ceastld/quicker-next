import { createProgramApi } from './program-api.js';

// 导出的请求永远从预览开始，只带目标和版本，不复制发布文案以外的账号内容。
export function updatePreview(actions, changeLog = '') {
  return { mode: 'preview', actions: actions.map(({
    actionId, sharedActionId, expectedRevision, expectedShareRevision, expectedMetadataVersion,
  }) => ({ actionId, sharedActionId, expectedRevision, expectedShareRevision,
    ...(expectedMetadataVersion === undefined ? {} : { expectedMetadataVersion }) })), changeLog };
}

// 两端选文件时只发送依赖声明。安装明细、文件路径和其他包内信息留在本地。
export function manifestInput(input) {
  const keys = (obj, names) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)
        || Object.keys(obj).some((k) => !names.includes(k))) throw new Error('请求包含不支持的字段或格式。');
  };
  keys(input, ['mode', 'actions', 'changeLog', 'allowGlobals', 'raiseMinimum', 'clip', 'rai']);
  if (!Array.isArray(input.actions)) throw new Error('请指定 1 至 20 个动作。');
  for (const action of input.actions) {
    keys(action, ['actionId', 'sharedActionId', 'expectedRevision', 'expectedShareRevision', 'expectedMetadataVersion', 'role']);
  }
  const pick = (data, names) => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('请提供 JSON 对象。');
    const result = {};
    for (const [key, value] of Object.entries(data)) {
      if (names.includes(key) && ['number', 'string'].includes(typeof value)) result[key] = value;
      else if (names.some((name) => name.toLowerCase() === key.toLowerCase())) {
        throw new Error('请求包含不支持的字段或清单字段大小写不匹配。');
      }
    }
    return result;
  };
  const out = { ...input };
  if (out.clip !== undefined) {
    if (!Array.isArray(out.clip)) throw new Error('请选择一至两个 Clip 宿主依赖的 version.json。');
    out.clip = out.clip.map((file) => pick(file, ['packageName', 'version', 'release', 'build', 'ClipHostRust',
      'zipFileName', 'launcherVersion', 'CeaQuicker']));
  }
  if (out.rai !== undefined) {
    out.rai = pick(out.rai, ['schema_version', 'package_name', 'package_version', 'product_version', 'architecture']);
  }
  return out;
}

// 既可选原始清单，也可用两个发行项目导出的单项目 JSON。输入文件不能改写配置或授权选项。
export function manifestFiles(config, files) {
  if (config.mode !== undefined && config.mode !== 'manifest') throw new Error('请使用清单预览模式。');
  const input = { ...config, mode: 'manifest' };
  for (const { kind, value } of files) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请提供 JSON 对象。');
    const wrapped = kind === 'package' || Object.hasOwn(value, 'clip') || Object.hasOwn(value, 'rai');
    const project = wrapped ? Object.keys(value)[0] : kind;
    if (!['clip', 'rai'].includes(project) || (wrapped && Object.keys(value).length !== 1)
        || (kind !== 'package' && kind !== project)) {
      throw new Error('请选择对应项目的依赖清单或导出的单项目 JSON。');
    }
    const body = wrapped ? value[project] : project === 'clip' ? [value] : value;
    if (project === 'clip' && !Object.hasOwn(config, project) && Array.isArray(body) && body.length) {
      input.clip = [...(input.clip ?? []), ...body];
      if (input.clip.length > 2) throw new Error('请选择一至两个 Clip 宿主依赖的 version.json。');
    } else if (project === 'rai' && !Object.hasOwn(input, project)) {
      input.rai = body;
    } else throw new Error('请检查依赖清单格式，不能覆盖已有配置。');
  }
  return manifestInput(input);
}

// 跨版本只复用已核对的目标身份和入口。清单、修订、计划与更新说明都属于当次发行。
export function manifestConfig(input, request) {
  const actions = request.actions.map(({ actionId, sharedActionId }, i) => ({
    actionId, sharedActionId, role: input.actions[i].role,
  }));
  const config = { mode: 'manifest', actions };
  if (actions.some((a) => a.role !== 'raishot')) config.allowGlobals = input.allowGlobals;
  if (actions.some((a) => a.role === 'raishot')) config.raiseMinimum = input.raiseMinimum;
  return config;
}

const manifestId = (s) => typeof s === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);

// JSON.parse 会保留最后一个同名键。比对解析前后的字段数，连转义拼写的重复键也拒绝。
export function parseManifestText(source) {
  const text = source.replace(/^\uFEFF/, '');
  let fields = -1; // reviver 还会对整个文档执行一次。
  const result = JSON.parse(text, function (_key, value) {
    if (!Array.isArray(this)) fields++;
    return value;
  });
  for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g)) if (match[1]) fields--;
  if (fields !== 0) throw new Error('文件中存在重复字段，请检查原始 JSON。');
  return result;
}

// expectedPlan 只能证明输入和云端版本未变，普通动作编辑也能生成计划。
// 浏览器读取文件、发起请求和服务端接收时均只接受清单预览能生成的两种精确修改。
export function reviewFile(file) {
  const check = (valid) => {
    if (!valid) throw new Error('请选择带完整版本和计划的依赖更新文件，仅支持 Clip 和 RaiShot 版本更新。');
  };
  function exact(value, keys) {
    check(value && typeof value === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(value))
      && Reflect.ownKeys(value).length === keys.length && keys.every((key) => {
        const field = Object.getOwnPropertyDescriptor(value, key);
        return field?.enumerable && Object.hasOwn(field, 'value');
      }));
  }
  function version(value, count) {
    check(typeof value === 'string' && value.length <= count * 11 - 1);
    const parts = value.split('.');
    check(parts.length === count && parts.every((n) => /^(0|[1-9]\d{0,9})$/.test(n) && Number(n) <= 2147483647));
  }
  exact(file, ['mode', 'actions', 'expectedPlan', 'changeLog']);
  const { actions, expectedPlan, changeLog } = file;
  check(file.mode === 'preview' && typeof expectedPlan === 'string' && /^[a-f0-9]{64}$/.test(expectedPlan)
    && typeof changeLog === 'string' && changeLog.trim() && changeLog.length <= 2000
    && Array.isArray(actions) && actions.length > 0 && actions.length <= 20 && Reflect.ownKeys(actions).length === actions.length + 1);
  const ids = new Set(), shares = new Set(), roles = [];
  const pins = ['expectedRevision', 'expectedShareRevision', 'expectedMetadataVersion'];
  const base = ['actionId', 'sharedActionId', ...pins];
  const request = { mode: 'preview', actions: [], changeLog, expectedPlan };
  let host, shot;
  for (let i = 0; i < actions.length; ++i) {
    const entry = Object.getOwnPropertyDescriptor(actions, i);
    check(entry?.enumerable && Object.hasOwn(entry, 'value'));
    const row = entry.value;
    const clip = row && Object.hasOwn(row, 'clipHost');
    exact(row, clip ? [...base, 'clipHost'] : [...base, 'requireVariables', 'defaults']);
    check(manifestId(row.actionId) && !ids.has(row.actionId) && manifestId(row.sharedActionId) && !shares.has(row.sharedActionId)
      && pins.every((key) => Number.isSafeInteger(row[key]) && row[key] >= (key === 'expectedShareRevision' ? 1 : 0)));
    ids.add(row.actionId);
    shares.add(row.sharedActionId);
    const action = Object.fromEntries(base.map((key) => [key, row[key]]));
    if (clip) {
      exact(row.clipHost, ['version', 'minimumLauncherVersion', 'command', 'updateGlobals']);
      const { version: next, minimumLauncherVersion, command, updateGlobals } = row.clipHost;
      version(next, 4);
      version(minimumLauncherVersion, 4);
      check(['clip toggle', 'menu'].includes(command) && typeof updateGlobals === 'boolean'
        && (!host || (host.version === next && host.minimumLauncherVersion === minimumLauncherVersion
          && host.updateGlobals === updateGlobals)));
      host = action.clipHost = { version: next, minimumLauncherVersion, command, updateGlobals };
      roles.push({ role: command === 'menu' ? 'menu' : 'clipboard' });
    } else {
      exact(row.requireVariables, ['package_name']);
      exact(row.defaults, ['package_version']);
      const next = row.defaults.package_version;
      version(next, 3);
      check(row.requireVariables.package_name === 'cea.rustshot' && (!shot || shot === next));
      shot = next;
      action.requireVariables = { package_name: 'cea.rustshot' };
      action.defaults = { package_version: next };
      roles.push({ role: 'raishot' });
    }
    request.actions.push(action);
  }
  const config = manifestConfig({ actions: roles, allowGlobals: host?.updateGlobals, raiseMinimum: !!shot }, request);
  return { request, config };
}

// 每次下载都只带可复核的进度。排除服务端票据、错误详情、动作正文和日志。
const progressKeys = ['account', 'published', 'publishedChecks', 'pendingShare', 'recovery', 'revisions', 'checkpoint'];
export function manifestProgress(data) {
  return Object.fromEntries(progressKeys.filter((key) => data[key] !== undefined).map((key) => [key, data[key]]));
}

// 源码生成的是普通更新文件，跨会话按 CLI 的普通更新协议续发。完整清单凭据仅用于当前窗口的复核。
export function sourceProgress(data) {
  const { account, revisions, published, pendingShare, recovery } = data;
  return manifestProgress({ account, revisions, published, pendingShare, recovery });
}

// 只承认原批次的连续回执和完整剩余队列，禁止从文件中插入、跳过或调整待发布目标。
export function manifestResume(request, progress) {
  const check = (ok) => {
    if (!ok) throw new Error('处理记录与更新文件不匹配，或没有可续发的分享。');
  };
  const object = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const exact = (v, keys) => object(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
  const digest = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  const { request: file } = reviewFile(request);
  check(object(progress) && Object.keys(progress).every((k) => progressKeys.includes(k)));
  const { account, published, pendingShare, recovery, revisions, checkpoint } = progress;
  check(['saved', 'unchanged'].includes(account) && digest(checkpoint) && object(revisions)
    && Object.keys(revisions).length <= 100 && Object.entries(revisions).every(([key, n]) =>
      /^[12]:/.test(key) && manifestId(key.slice(2)) && Number.isSafeInteger(n) && n >= 0));
  check(Array.isArray(published) && exact(recovery, ['mode', 'actions']) && recovery.mode === 'preview'
    && Array.isArray(recovery.actions) && recovery.actions.length > 0
    && published.length + recovery.actions.length === file.actions.length);
  if (Object.hasOwn(progress, 'publishedChecks')) {
    const checks = progress.publishedChecks;
    check(Array.isArray(checks) && published.length > 0 && checks.length === published.length
      && published.every((_, i) => exact(checks[i], ['artifactHash', 'isPublic', 'sourceRequired'])
        && digest(checks[i].artifactHash) && typeof checks[i].isPublic === 'boolean'
        && typeof checks[i].sourceRequired === 'boolean'));
  }
  for (const [i, row] of file.actions.entries()) {
    const revision = revisions['1:' + row.actionId];
    check(revision >= row.expectedRevision);
    if (i < published.length) {
      const receipt = published[i];
      check(exact(receipt, ['id', 'revision', 'url']) && receipt.id === row.sharedActionId
        && receipt.url === 'https://getquicker.net/Sharedaction?code=' + receipt.id
        && Number.isSafeInteger(receipt.revision) && receipt.revision > row.expectedShareRevision);
    } else {
      const action = recovery.actions[i - published.length];
      check(exact(action, ['actionId', 'sharedActionId', 'expectedRevision', 'expectedShareRevision',
        'expectedMetadataVersion', 'expectedArtifactHash']) && action.actionId === row.actionId
        && action.sharedActionId === row.sharedActionId && action.expectedRevision === revision
        && action.expectedShareRevision === row.expectedShareRevision
        && action.expectedMetadataVersion === row.expectedMetadataVersion && digest(action.expectedArtifactHash));
    }
  }
  check(pendingShare === undefined || pendingShare === recovery.actions[0].sharedActionId);
  return { request: file, progress: manifestProgress(progress) };
}

export function manifestTargets(config, choices, draft) {
  const invalid = () => new Error('请使用已导出的动作配置，并核对当前账号、动作和分享绑定。');
  const seen = new Set(), shares = new Set();
  if (config?.mode !== 'manifest' || !Array.isArray(config.actions) || !config.actions.length || config.actions.length > 20
      || ['allowGlobals', 'raiseMinimum'].some((k) => k in config && typeof config[k] !== 'boolean')
      || Object.keys(config).some((k) => !['mode', 'actions', 'allowGlobals', 'raiseMinimum'].includes(k))) throw invalid();
  for (const row of config.actions) {
    if (!manifestId(row?.actionId) || !manifestId(row.sharedActionId) || Object.keys(row).length !== 3
        || !['clipboard', 'menu', 'raishot'].includes(row.role) || !choices.some((item) => item.id === row.actionId)
        || seen.has(row.actionId) || shares.has(row.sharedActionId)) throw invalid();
    seen.add(row.actionId);
    shares.add(row.sharedActionId);
  }
  if (draft) {
    const current = config.actions.find((a) => '1:' + a.actionId === draft.sourceKey);
    if (!current || current.sharedActionId !== draft.id) throw invalid();
  }
  return config.actions;
}

// 截止版本含当次。先选定目标，跳过的动作不需要仍在账号中，也不参与依赖解析。
export function sourceSelection(input) {
  const fail = () => { throw new Error('请核对动作源码的版本、更新日志和 1 至 20 个目标动作。'); };
  const version = (s) => {
    if (typeof s !== 'string' || !/^(0|[1-9]\d{0,9})(\.(0|[1-9]\d{0,9})){2,3}$/.test(s)
        || s.split('.').some((n) => Number(n) > 2147483647)) fail();
    return s.split('.').map(Number);
  };
  if (input?.mode !== 'compile' || Object.keys(input).some((k) => !['mode', 'version', 'changeLog', 'templates', 'actions'].includes(k))
      || typeof input.changeLog !== 'string' || !input.changeLog.trim() || input.changeLog.length > 2000
      || !Array.isArray(input.actions) || !input.actions.length || input.actions.length > 20) fail();
  const current = version(input.version);
  const actions = [], skipped = [], ids = new Set(), shares = new Set();
  for (const row of input.actions) {
    const id = row?.actionId, share = row?.sharedActionId;
    if (!manifestId(id) || ids.has(id) || (share !== undefined && (!manifestId(share) || shares.has(share)))) fail();
    ids.add(id);
    if (share) shares.add(share);
    if (row.lastVersion !== undefined) {
      const last = version(row.lastVersion);
      if (current.length !== last.length) fail();
      if (current.map((v, i) => v - last[i]).find((d) => d !== 0) > 0) {
        skipped.push({ actionId: id, lastVersion: row.lastVersion });
        continue;
      }
    }
    actions.push(row);
  }
  if (!actions.length) throw new Error('所有动作均已超过最后更新版本。');
  return { actions, skipped, changeLog: input.changeLog.replaceAll('{{version}}', input.version) };
}

export function sourceInput(input, choices, draft) {
  const { actions } = sourceSelection(input);
  if (!choices) return input;
  const mismatch = () => { throw new Error('请核对源码中的目标与当前账号、动作和分享版本。'); };
  if (draft && !actions.some((row) => '1:' + row.actionId === draft.sourceKey)) mismatch();
  return { ...input, actions: input.actions.map((row) => {
    if (!actions.includes(row)) return row;
    const item = choices.find((v) => v.id === row.actionId);
    if (!item) mismatch();
    const pins = { expectedRevision: item.revision };
    if (draft && '1:' + row.actionId === draft.sourceKey) {
      if (item.revision !== draft.catalogRevision) mismatch();
      Object.assign(pins, { sharedActionId: draft.id, expectedShareRevision: draft.revision, expectedMetadataVersion: draft.metadataVersion });
    }
    for (const [key, value] of Object.entries(pins)) if (row[key] !== undefined && row[key] !== value) mismatch();
    return { ...row, ...pins };
  }) };
}

// 下载文件始终从只读预览开始，按原顺序核对目标、修订和允许的修改，避免混入其他写入指令。
function batchPreview(result, input, mode, check) {
  const request = result?.request;
  check(result?.mode === mode && result.account === 'untouched' && Array.isArray(result.published) && !result.published.length
    && request?.mode === 'preview' && request.changeLog === input.changeLog
    && typeof result.plan === 'string' && /^[a-f0-9]{64}$/.test(result.plan) && request.expectedPlan === result.plan
    && Array.isArray(request.actions) && request.actions.length === input.actions?.length && request.actions.length > 0
    && Array.isArray(result.items) && Array.isArray(result.actions) && result.actions.length === request.actions.length);
  const seen = new Set();
  const preview = updatePreview(request.actions, input.changeLog);
  for (const [i, action] of preview.actions.entries()) {
    const src = input.actions[i], shown = result.actions[i];
    check(shown?.actionId === action.actionId && shown.sharedActionId === action.sharedActionId
      && shown.shareRevision === action.expectedShareRevision && shown.metadataVersion === action.expectedMetadataVersion
      && result.items.find((item) => item.key === '1:' + action.actionId)?.revision === action.expectedRevision);
    check(action.actionId === src.actionId.toLowerCase() && typeof action.sharedActionId === 'string'
      && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(action.sharedActionId)
      && (!src.sharedActionId || action.sharedActionId === src.sharedActionId.toLowerCase()) && !seen.has(action.sharedActionId));
    seen.add(action.sharedActionId);
    for (const key of ['expectedRevision', 'expectedShareRevision', 'expectedMetadataVersion']) {
      check(Number.isSafeInteger(action[key]) && action[key] >= (key === 'expectedShareRevision' ? 1 : 0)
        && (src[key] === undefined || action[key] === src[key]));
    }
  }
  return { ...preview, expectedPlan: result.plan };
}

export function sourceRequest(result, input) {
  const check = (ok) => { if (!ok) throw new Error('编译结果与动作源码不一致，请重新核对。'); };
  const selected = sourceSelection(input);
  const preview = batchPreview(result, selected, 'compile', check);
  check(Array.isArray(result.warnings) && result.warnings.every((v) => typeof v === 'string')
    && JSON.stringify(result.skipped) === JSON.stringify(selected.skipped));
  for (const [i, action] of preview.actions.entries()) {
    const row = result.request.actions[i], src = selected.actions[i];
    const allowed = src.clipHost ? ['clipHost'] : src.defaults ? ['defaults'] : ['steps', 'variables'];
    check(Object.keys(row).every((k) => Object.hasOwn(action, k) || allowed.includes(k)));
    if (src.clipHost) {
      check(row.clipHost?.version === input.version && row.clipHost.upgradeOnly === true
        && row.clipHost.entry === src.clipHost.entry && row.clipHost.shortcut === src.clipHost.shortcut
        && row.clipHost.updateGlobals === src.clipHost.updateGlobals
        && row.clipHost.minimumLauncherVersion === src.clipHost.minimumLauncherVersion);
    } else if (src.defaults) check(row.defaults && typeof row.defaults === 'object');
    else check(Array.isArray(row.steps) && row.steps.length && Array.isArray(row.variables));
    for (const k of allowed) action[k] = row[k];
  }
  return preview;
}

export function manifestRequest(result, input) {
  const check = (ok) => { if (!ok) throw new Error('依赖预览与请求不一致，请重新核对。'); };
  const request = result?.request;
  const pinned = input.mode === 'preview' ? reviewFile(input) : null;
  if (pinned) {
    check(input.expectedPlan === result?.plan
      && JSON.stringify(pinned.request) === JSON.stringify(reviewFile(request).request));
  }
  const preview = batchPreview(result, input, 'manifest', check);
  for (const [i, action] of preview.actions.entries()) {
    const src = input.actions[i], row = request.actions[i], shown = result.actions[i];
    const role = pinned?.config.actions[i].role ?? src.role;
    if (role === 'raishot') {
      check(row.requireVariables?.package_name === 'cea.rustshot' && (pinned || input.raiseMinimum === true)
        && row.defaults?.package_version === (pinned ? src.defaults.package_version : input.rai?.package_version)
        && typeof row.defaults?.package_version === 'string');
      action.requireVariables = { package_name: 'cea.rustshot' };
      action.defaults = { package_version: row.defaults.package_version };
    } else {
      const { version, command, minimumLauncherVersion, updateGlobals } = row.clipHost ?? {};
      check(version === (pinned ? src.clipHost.version : input.clip?.[0]?.version) && typeof version === 'string' && version === shown.hostVersion
        && minimumLauncherVersion === shown.minimumLauncherVersion
        && command === ({ clipboard: 'clip toggle', menu: 'menu' })[role]
        && typeof minimumLauncherVersion === 'string' && /^\d+(\.\d+){3}$/.test(minimumLauncherVersion)
        && typeof updateGlobals === 'boolean' && updateGlobals === (pinned ? src.clipHost.updateGlobals : input.allowGlobals));
      action.clipHost = { version, command, minimumLauncherVersion, updateGlobals };
    }
  }
  return preview;
}

// 浏览器和 CLI 只需各自实现会话传输。所有资源都使用服务端发回的 key + etag。
export function createWorkspaceApi(request) {
  return {
    session: () => request('/api/session'),
    login: (credentials) => request('/api/login', credentials),
    logout: () => request('/api/logout', {}),
    catalog: () => request('/api/catalog'),
    refresh: (options = {}) => request('/api/catalog/refresh', options),
    panels: (version) => request('/api/scenes?manage=1&version=' + encodeURIComponent(version)),
    previewPanel: (tag, changes, transfer) => request('/api/panel/prepare', { tag, changes, transfer }),
    savePanel: (ticket, version) => request('/api/panel/apply', { ticket, confirmed: true, version }),
    item: ({ key, etag }) => request('/api/item?' + new URLSearchParams({ key, etag: etag ?? '', view: 'designer' })),
    ...createProgramApi(request),
    previewRelease: ({ key, etag }) => request('/api/publish/prepare', { key, etag }),
    previewManifest: (input) => request('/api/publish/manifest/prepare', manifestInput(input)),
    previewSource: (input) => request('/api/publish/manifest/compile', sourceInput(input)),
    reviewManifest: (file) => request('/api/publish/manifest/review', reviewFile(file).request),
    resumeManifest: (file, progress) => request('/api/publish/manifest/resume', manifestResume(file, progress)),
    saveManifest: (ticket) => request('/api/publish/manifest/apply', { ticket, confirmed: true }),
    publishManifest: (ticket) => request('/api/publish/manifest/publish', { ticket, confirmed: true }),
    manifestStatus: (ticket) => request('/api/publish/manifest/status', { ticket }),
    recheckManifest: (ticket) => request('/api/publish/manifest/recheck', { ticket }),
    release: (draftId, { title, description, changeLog, isPublic, includeDependencies }) =>
      request('/api/publish/submit', { draftId, title, description, changeLog, isPublic, includeDependencies, bindFirstShare: true }),
  };
}
