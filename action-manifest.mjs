import { guid, Problem } from './quicker.mjs';
import { reviewFile } from './public/workspace-api.js';

const invalid = (message) => new Problem(400, message);
const conditions = ['expectedRevision', 'expectedShareRevision', 'expectedMetadataVersion'];
const launchers = new Map([['cea.cliphost.rust', '0.31.7.0'], ['cea.cliphost.rust.arm64', '0.31.14.1']]);

// 请求和目标只接受列出的字段。依赖清单可携带文件列表等发行信息，仅读取版本识别所需的字段。
function pick(value, keys, manifest = false) {
  if (!value || typeof value !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) {
    throw invalid('请提供 JSON 对象。');
  }
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    const prop = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !prop.enumerable || !Object.hasOwn(prop, 'value')) {
      throw invalid('请使用普通 JSON 字段。');
    }
    if (keys.includes(key)) result[key] = prop.value;
    else if (!manifest || keys.some((name) => name.toLowerCase() === key.toLowerCase())) {
      throw invalid('请求包含不支持的字段或清单字段大小写不匹配。');
    }
  }
  return result;
}

function list(value, max, message) {
  if (!Array.isArray(value) || !value.length || value.length > max
      || Reflect.ownKeys(value).length !== value.length + 1) throw invalid(message);
  return Array.from({ length: value.length }, (_, i) => {
    const field = Object.getOwnPropertyDescriptor(value, i);
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) throw invalid(message);
    return field.value;
  });
}

function parts(version, count) {
  const values = typeof version === 'string' && version.length <= count * 11 - 1 ? version.split('.') : [];
  if (values.length !== count || values.some((n) => !/^(0|[1-9]\d{0,9})$/.test(n) || Number(n) > 2147483647)) {
    throw invalid('请提供规范的 ' + count + ' 段版本号。');
  }
  return values.map(Number);
}

export function higherVersion(a, b, count = 4) {
  const left = parts(a, count), right = parts(b, count);
  const delta = left.map((n, i) => n - right[i]).find((n) => n !== 0);
  return delta < 0 ? b : a;
}

function clipHost(value) {
  const manifests = list(value, 2, '请选择一至两个 Clip 宿主依赖的 version.json。');
  const seen = new Set();
  // Clip 发布计划为共用的动作入口取兼容清单中所有架构的最高下限。保留启动器的第四段。
  let version, minimumLauncherVersion = launchers.get('cea.cliphost.rust.arm64');
  for (const manifest of manifests) {
    const m = pick(manifest, ['packageName', 'version', 'release', 'build', 'ClipHostRust', 'zipFileName',
      'launcherVersion', 'CeaQuicker'], true);
    const floor = launchers.get(m.packageName);
    if (!floor || seen.has(m.packageName)) throw invalid('Clip 需要不同架构的宿主依赖清单。');
    seen.add(m.packageName);
    const numbers = parts(m.version, 4);
    if (m.release !== numbers.slice(0, 3).join('.') || m.build !== numbers[3] || m.ClipHostRust !== m.version
        || m.zipFileName !== 'ClipHostRust.' + m.version + '.zip') {
      throw invalid('Clip 依赖版本与发行号、构建号或归档文件名不一致。');
    }
    if (version && version !== m.version) throw invalid('两个架构的 Clip 宿主版本必须一致。');
    if (m.launcherVersion !== m.CeaQuicker || higherVersion(m.launcherVersion, floor) !== m.launcherVersion) {
      throw invalid('Clip 启动器版本不一致或低于最低兼容版本。');
    }
    version = m.version;
    minimumLauncherVersion = higherVersion(minimumLauncherVersion, m.launcherVersion);
  }
  return { version, minimumLauncherVersion };
}

function raiVersion(value) {
  const m = pick(value, ['schema_version', 'package_name', 'package_version', 'product_version', 'architecture'], true);
  if (m.schema_version !== 1 || m.package_name !== 'cea.rustshot' || m.architecture !== 'windows-x64') {
    throw invalid('请选择 Windows x64 的 cea.rustshot 依赖 manifest.json。');
  }
  parts(m.package_version, 3);
  if (m.product_version !== m.package_version) throw invalid('RaiShot 依赖版本与产品版本不一致。');
  return m.package_version;
}

export function reviewedUpdate(input) {
  let request;
  try { ({ request } = reviewFile(input)); }
  catch (error) { throw invalid(error.message); }
  const host = request.actions.find((row) => row.clipHost)?.clipHost;
  if (host && higherVersion(host.minimumLauncherVersion, launchers.get('cea.cliphost.rust.arm64')) !== host.minimumLauncherVersion) {
    throw invalid('Clip 启动器版本不一致或低于最低兼容版本。');
  }
  return request;
}

function target(value) {
  const { role, ...action } = pick(value, ['actionId', 'sharedActionId', 'role', ...conditions]);
  if (!['clipboard', 'menu', 'raishot'].includes(role)) throw invalid('请为动作指定剪贴板、菜单或 RaiShot 入口。');
  if (!guid(action.actionId) || (Object.hasOwn(action, 'sharedActionId') && !guid(action.sharedActionId))) {
    throw invalid('请检查动作 ID 和分享 ID。');
  }
  for (const key of conditions) {
    if (Object.hasOwn(action, key) && (!Number.isSafeInteger(action[key])
        || action[key] < (key === 'expectedShareRevision' ? 1 : 0))) {
      throw invalid('请检查动作修订号、分享修订号和元数据版本。');
    }
  }
  return { role, action };
}

export function manifestPreview(input) {
  const request = pick(input, ['mode', 'actions', 'clip', 'rai', 'allowGlobals', 'raiseMinimum', 'changeLog']);
  const { mode, changeLog, allowGlobals, raiseMinimum } = request;
  if (mode !== 'manifest') throw invalid('请使用清单预览模式。');
  if (typeof changeLog !== 'string' || !changeLog.trim() || changeLog.length > 2000) {
    throw invalid('请填写 1 至 2000 字的更新日志。');
  }
  const targets = list(request.actions, 20, '请指定 1 至 20 个动作。').map(target);
  const clip = targets.some((t) => t.role !== 'raishot');
  const rai = targets.some((t) => t.role === 'raishot');
  if ((!clip && (Object.hasOwn(request, 'clip') || allowGlobals === true))
      || (!rai && (Object.hasOwn(request, 'rai') || raiseMinimum === true))) {
    throw invalid('请移除没有对应动作的依赖清单或更新选项。');
  }
  if ((clip || Object.hasOwn(request, 'allowGlobals')) && typeof allowGlobals !== 'boolean') {
    throw invalid('请明确是否允许修改 Clip 公共子程序。');
  }
  if ((rai && raiseMinimum !== true) || (Object.hasOwn(request, 'raiseMinimum') && typeof raiseMinimum !== 'boolean')) {
    throw invalid('请确认将 RaiShot 动作的最低依赖版本设为所选包版本。');
  }
  const host = clip && clipHost(request.clip);
  const packageVersion = rai && raiVersion(request.rai);
  const actions = targets.map(({ role, action }) => role === 'raishot'
    ? { ...action, requireVariables: { package_name: 'cea.rustshot' }, defaults: { package_version: packageVersion } }
    : { ...action, clipHost: { ...host, command: role === 'clipboard' ? 'clip toggle' : 'menu', updateGlobals: allowGlobals } });
  return { mode: 'preview', actions, changeLog };
}
