import { field, guid, parseObject, Problem, text } from './quicker.mjs';
import { requireItem } from './cache.mjs';
import { higherVersion } from './action-manifest.mjs';
import { rawVariableTypes } from './public/model.js';
import { compactClip, validateCompact } from './compact-clip.mjs';

const invalid = (message) => new Problem(422, message);
const object = (v) => v && typeof v === 'object' && !Array.isArray(v) && !JSON.isRawJSON(v);
export function fields(value, allowed) {
  if (!object(value) || Object.keys(value).some((k) => !allowed.includes(k))) throw invalid('请求包含不支持的字段或格式。');
}

function set(obj, name, value) {
  const match = Object.keys(obj).filter((k) => k.toLowerCase() === name.toLowerCase());
  if (match.length > 1) throw invalid('正文包含重复字段。');
  obj[match[0] ?? name] = value;
}

function variable(program, key, optional = false) {
  const list = field(program, 'variables') ?? [];
  if (!text(key) || !Array.isArray(list)) throw invalid('请检查变量列表。');
  const matches = list.filter((item) => field(item, 'key') === key);
  if (matches.length > 1 || (!optional && !matches.length)) throw invalid('目标变量缺失或重复。');
  return matches[0];
}

function patchVariables(program, input) {
  for (const prop of ['requireVariables', 'defaults']) {
    if (input[prop] === undefined) continue;
    if (!object(input[prop])) throw invalid('变量参数应为键值对象。');
    for (const [key, value] of Object.entries(input[prop])) {
      const target = variable(program, key);
      if (typeof value !== 'string') throw invalid('变量默认值应为字符串。');
      if (prop === 'defaults') set(target, 'defaultValue', value);
      else if (field(target, 'defaultValue') !== value) throw invalid('账号动作不满足变量校验条件。');
    }
  }
  if (input.variables === undefined) return;
  if (!Array.isArray(input.variables)) throw invalid('variables 应为变量数组。');
  const keys = new Set(Object.keys(input.defaults ?? {}));
  for (const v of input.variables) {
    fields(v, ['key', 'type', 'defaultValue', 'isLocked', 'desc', 'preserveDefault', 'keepHigherVersion']);
    if (keys.has(v.key) || typeof v.defaultValue !== 'string'
        || (v.preserveDefault !== undefined && typeof v.preserveDefault !== 'boolean')
        || (v.keepHigherVersion !== undefined && typeof v.keepHigherVersion !== 'boolean')
        || (v.keepHigherVersion && v.preserveDefault)
        || (v.isLocked !== undefined && typeof v.isLocked !== 'boolean')
        || (v.desc !== undefined && typeof v.desc !== 'string')) throw invalid('变量定义无效或重复。');
    keys.add(v.key);
    let target = variable(program, v.key, true);
    if (v.type !== undefined) {
      const current = field(target, 'type') ?? 0;
      if (!Number.isInteger(v.type) || !Object.hasOwn(rawVariableTypes, v.type) || v.type === 97
          || (target && Number(current.rawJSON ?? current) !== v.type)) {
        throw invalid('变量类型不支持或与账号中的同名变量不一致。');
      }
    }
    let next = v.defaultValue;
    if (v.keepHigherVersion) {
      // 账号上的依赖可能已从清单单独升级。同步源码时，只补足源码要求的最低版本。
      const count = next.split('.').length;
      if (count !== 3 && count !== 4) throw invalid('变量定义无效或重复。');
      next = higherVersion(target ? field(target, 'defaultValue') : next, next, count);
    }
    if (!target) {
      target = { key: v.key, type: v.type ?? 0, saveState: false, isInput: false, isOutput: false };
      if (!field(program, 'variables')) set(program, 'variables', []);
      field(program, 'variables').push(target);
    }
    if (!v.preserveDefault || field(target, 'defaultValue') === undefined) set(target, 'defaultValue', next);
    if (v.isLocked !== undefined) set(target, 'isLocked', v.isLocked);
    if (v.desc !== undefined) set(target, 'desc', v.desc);
  }
}

function* steps(program, depth = 0, enabledOnly = false) {
  if (depth > 40) throw invalid('步骤嵌套过深。');
  for (const key of depth ? ['ifSteps', 'elseSteps'] : ['steps']) {
    const list = field(program, key) ?? [];
    if (!Array.isArray(list)) throw invalid('步骤列表格式错误。');
    for (const step of list) {
      if (!text(field(step, 'stepRunnerKey'))) throw invalid('缺少步骤类型。');
      if (enabledOnly && field(step, 'disabled')) continue;
      yield step;
      yield* steps(step, depth + 1, enabledOnly);
    }
  }
}

function literal(inputs, name) {
  const cell = field(inputs, name);
  if (!object(cell) || field(cell, 'varKey')) throw invalid('无法核对动态子程序调用。');
  return field(cell, 'value');
}

function* calls(program, forSnapshot = false) {
  for (const step of steps(program, 0, !forSnapshot)) {
    if (field(step, 'stepRunnerKey') !== 'sys:subprogram') continue;
    const inputs = field(step, 'inputParams');
    // 分享副本也要替换停用分支中指向同一公共子程序的静态引用，不能为此再载入任何依赖。
    if (forSnapshot && !text(field(field(inputs, 'subProgram'), 'value')).startsWith('%%')) continue;
    const id = text(literal(inputs, 'subProgram'));
    if (!id) throw invalid('子程序引用为空。');
    yield { inputs, id };
  }
}

// 只读取从动作可达的子程序。记录全局项供合并保存，保留账号正文中的 %% 引用。
async function dependencies(root, load) {
  const named = new Map(), ids = new Map(), globals = new Map(), reachable = new Set();
  function register(program, depth = 0) {
    const name = text(field(program, 'name')).toLowerCase();
    const id = guid(field(program, 'id'));
    if (!name || !id || named.has(name) || ids.has(id) || depth > 32 || ids.size >= 100) {
      throw invalid('子程序 ID 或名称缺失、重复或超出支持范围。');
    }
    named.set(name, program);
    ids.set(id, program);
    children(program, depth);
  }
  function children(program, depth) {
    const list = field(program, 'subPrograms') ?? [];
    if (!Array.isArray(list)) throw invalid('子程序列表格式错误。');
    for (const child of list) register(child, depth + 1);
  }
  children(root, 0);
  const local = new Set(ids.values());
  const queue = [root], rootCalls = [];
  for (const program of queue) {
    for (const { id, inputs } of calls(program)) {
      let target;
      if (id.startsWith('%%')) {
        const key = guid(id.slice(2));
        if (!key) throw invalid('公共子程序必须通过 GUID 引用。');
        if (!globals.has(key)) {
          const record = await load('2:' + key);
          register(record.value);
          globals.set(key, record);
        }
        target = globals.get(key).value;
      } else {
        const byId = ids.get(guid(id)), byName = named.get(id.toLowerCase());
        if (byId && byName && byId !== byName) throw invalid('子程序调用目标不唯一。');
        target = byId ?? byName;
      }
      if (!target) throw invalid('动作引用的子程序不存在。');
      if (program === root) rootCalls.push({ target, inputs });
      if (!reachable.has(target)) {
        reachable.add(target);
        queue.push(target);
      }
    }
  }
  if (reachable.size !== ids.size) throw invalid('存在无法从动作入口核实的子程序。');
  return { named, globals, local, rootCalls };
}

function version(value) {
  if (typeof value !== 'string' || !/^\d+(\.\d+){3}$/.test(value)
      || value.split('.').some((part) => Number(part) > 2147483647)) throw invalid('需要四段式版本号。');
  return value.split('.').map(Number);
}

// 发布清单和声明只升级的请求共用版本检查。普通手动编辑仍允许回退。
function checkUpgrade(current, next) {
  const parts = next.split('.').map(Number);
  const before = typeof current === 'string' ? current.split('.') : [];
  if (before.length !== parts.length || before.some((n) => !/^\d+$/.test(n) || Number(n) > 2147483647)
      || before.map((n, i) => Number(n) - parts[i]).find((delta) => delta !== 0) > 0) {
    throw invalid('当前依赖版本无法核对或高于所选版本，请检查清单。');
  }
}

// 离线编译和提交已导出的更新文件使用同一组入口约束。
export function validateClipEntry(spec) {
  const keys = ['entry', 'version', 'upgradeOnly'];
  if (spec.entry === 'standalone') fields(spec, keys);
  else if (spec.entry === 'compact') {
    fields(spec, [...keys, 'shortcut']);
    validateCompact(spec);
  } else if (spec.entry === 'shortcut') {
    fields(spec, [...keys, 'minimumLauncherVersion', 'updateGlobals']);
    if (spec.updateGlobals !== true || higherVersion(spec.minimumLauncherVersion, '0.31.14.1') !== spec.minimumLauncherVersion) {
      throw invalid('请确认更新公共子程序并指定兼容的启动器最低版本。');
    }
  } else throw invalid('请指定 standalone、compact 或 shortcut 入口。');
  if (spec.upgradeOnly !== true) throw invalid('剪贴板入口只允许升级宿主版本。');
  version(spec.version);
}

// EaClip 第 305 版起，剪贴板独立入口在热启动和首次加载时使用同一变量。
// 核对两处实际调用，宿主和启动器即使版本号相同也只改宿主变量。
function patchStandalone(root, spec) {
  const mismatch = () => invalid('无法核实剪贴板独立入口，请检查步骤、启动器和宿主版本变量。');
  const list = (owner, key, count) => {
    const value = field(owner, key);
    if (!Array.isArray(value) || value.length !== count) throw mismatch();
    return value;
  };
  const params = (step, runner) => {
    if (field(step, 'stepRunnerKey') !== runner || field(step, 'disabled')) throw mismatch();
    return field(step, 'inputParams');
  };
  if (field(root, 'limitSingleInstance') !== true || ![undefined, 'xAction'].includes(field(root, 'payloadType'))) throw mismatch();
  list(root, 'subPrograms', 0);
  list(root, 'variables', 2);
  const host = variable(root, 'rust_version');
  for (const v of [host, variable(root, 'packagePath')]) {
    const type = field(v, 'type');
    if ((JSON.isRawJSON(type) ? type.rawJSON !== '0' : type !== 0)
        || ['saveState', 'isInput', 'isOutput'].some((k) => ![undefined, false].includes(field(v, k)))) throw mismatch();
  }
  const [gate] = list(root, 'steps', 1);
  const [dependency, load] = list(gate, 'ifSteps', 2);
  list(gate, 'elseSteps', 0);
  if ([dependency, load].some((step) => field(step, 'ifSteps') != null || field(step, 'elseSteps') != null)) throw mismatch();
  const hot = text(literal(params(gate, 'sys:if'), 'condition')).replaceAll('\r\n', '\n');
  const check = params(dependency, 'sys:dependencycheck');
  const assign = params(load, 'sys:assign');
  const cold = text(literal(assign, 'input')).replaceAll('\r\n', '\n');
  const launcher = hot.match(/Version\.Parse\("(\d+(?:\.\d+){3})"\)/)?.[1];
  if (!launcher || higherVersion(launcher, '0.34.11.0') !== launcher
      || literal(check, 'packageVersion') !== launcher.split('.').slice(0, 3).join('.')
      || literal(check, 'packageName') !== '$=Environment.Version.Major >= 10 ? "cea.clip.quicker.rust.net10" : "cea.clip.quicker.rust"'
      || literal(check, 'stopIfFail') !== '1' || literal(assign, 'stopIfFail') !== '1'
      || field(field(dependency, 'outputParams'), 'packagePath') !== 'packagePath'
      || field(field(load, 'outputParams'), 'output') !== 'packagePath'
      || hot !== `$=var e=AppDomain.CurrentDomain.GetData("EaClip.Clipboard.v1") as Tuple<Version,Action<object,string>>;
if(e==null || e.Item1<Version.Parse("${launcher}")) return true;
e.Item2.Invoke(_context,{rust_version});
return false;`
      || cold !== `$=var file=Directory.GetFiles(Path.GetFullPath({packagePath}),"IntelliTools.Quicker.*.dll").Single();
var id=System.Reflection.AssemblyName.GetAssemblyName(file);
if(id.Name!="IntelliTools.Quicker."+id.Version || id.Name+".dll"!=Path.GetFileName(file) || id.Version<Version.Parse("${launcher}"))
    throw new InvalidOperationException("Invalid EaClip adapter");
System.Reflection.Assembly.LoadFrom(file).GetType("IntelliTools.Quicker.Bootstrap",true).GetMethod("Run").Invoke(null,new object[]{_context,{rust_version},"${launcher}"});
return file;`) throw mismatch();
  checkUpgrade(field(host, 'defaultValue'), spec.version);
  set(host, 'defaultValue', spec.version);
  return launcher;
}

function patchClip({ named, rootCalls, local }, spec, upgrade) {
  const shortcut = spec?.entry === 'shortcut';
  if (!shortcut) {
    fields(spec, ['version', 'minimumLauncherVersion', 'command', 'updateGlobals', 'upgradeOnly']);
    if (spec.upgradeOnly !== undefined && typeof spec.upgradeOnly !== 'boolean') throw invalid('upgradeOnly 必须是布尔值。');
    version(spec.version);
  }
  const core = named.get('ceacore_run'), host = named.get('cliphost');
  const matches = rootCalls.filter(({ target }) => target === core);
  if (!core || !host || !matches.length || (!shortcut && matches.length !== 1)) {
    throw invalid('无法核实 Clip 的启动入口或宿主子程序。');
  }
  for (const { inputs } of matches) {
    if (literal(inputs, 'var:host_backend') !== 'rust') throw invalid('Clip 入口参数不匹配。');
    if (shortcut) {
      const command = field(inputs, 'var:cmd');
      if (!text(field(command, 'varKey')) && !text(field(command, 'value'))) throw invalid('Clip 快捷入口缺少命令。');
    } else if (!text(spec.command) || literal(inputs, 'var:cmd') !== spec.command
        || ![true, 'true'].includes(literal(inputs, 'var:handleActionParam'))) throw invalid('Clip 入口参数不匹配。');
  }
  const launcher = field(variable(core, 'rust_launcher_version'), 'defaultValue');
  const min = version(spec.minimumLauncherVersion);
  const difference = version(launcher).map((part, i) => part - min[i]).find((delta) => delta !== 0);
  const other = variable(host, 'rust_launcher_version', true);
  if (difference < 0 || (other && field(other, 'defaultValue') !== launcher)) throw invalid('启动器版本过低或不一致。');
  const targets = [core, host].map((program) => {
    const target = variable(program, 'rust_version');
    version(field(target, 'defaultValue'));
    if (upgrade || spec.upgradeOnly) checkUpgrade(field(target, 'defaultValue'), spec.version);
    if (!local.has(program) && spec.updateGlobals !== true) throw invalid('需要明确允许更新 Clip 公共子程序。');
    return target;
  });
  for (const target of targets) set(target, 'defaultValue', spec.version);
  return launcher;
}

export async function patchAction(action, input, load, sharing, { upgrade = false } = {}) {
  const root = field(action, 'operationPayload');
  if (input.clipHost?.entry !== undefined) {
    validateClipEntry(input.clipHost);
    if (['steps', 'variables', 'defaults', 'presentation', 'contextMenuData'].some((key) => Object.hasOwn(input, key))) {
      throw invalid('剪贴板独立入口和快捷入口只允许升级宿主版本，请单独处理其他修改。');
    }
  }
  if (input.presentation !== undefined) {
    fields(input.presentation, ['title', 'description', 'icon']);
    if (field(action, 'presentation') == null) set(action, 'presentation', {});
    if (!object(field(action, 'presentation'))) throw invalid('外观格式错误。');
    for (const [k, v] of Object.entries(input.presentation)) {
      if (typeof v !== 'string') throw invalid('外观字段应为字符串。');
      set(field(action, 'presentation'), k, v);
    }
  }
  if (input.contextMenuData !== undefined) {
    if (field(action, 'options') == null) set(action, 'options', {});
    if (!object(field(action, 'options')) || typeof input.contextMenuData !== 'string') throw invalid('菜单格式错误。');
    set(field(action, 'options'), 'contextMenuData', input.contextMenuData);
  }
  if (['variables', 'defaults', 'requireVariables', 'steps', 'clipHost'].some((k) => Object.hasOwn(input, k))) {
    if (field(action, 'operationType') !== 'xAction' || !object(root)) throw invalid('目标必须是 V2 复合动作。');
    if (upgrade && input.defaults?.package_version) {
      checkUpgrade(field(variable(root, 'package_version'), 'defaultValue'), input.defaults.package_version);
    }
    patchVariables(root, input);
    if (input.clipHost?.entry === 'standalone') return { launcher: patchStandalone(root, input.clipHost) };
    if (input.clipHost?.entry === 'compact') return compactClip(root, input.clipHost, () => dependencies(root, load));
    if (input.steps !== undefined) {
      if (!Array.isArray(input.steps) || !input.steps.length) throw invalid('不能清空步骤。');
      set(root, 'steps', input.steps);
      for (const step of steps(root)) fieldsForStep(step);
    }
  }
  const hasCalls = sharing && input.steps !== undefined && !calls(root).next().done;
  if (input.clipHost === undefined && !hasCalls && !(sharing && JSON.stringify(root)?.includes('%%'))) return {};
  const graph = await dependencies(root, load);
  const launcher = input.clipHost === undefined ? undefined : patchClip(graph, input.clipHost, upgrade);
  return { globals: graph.globals, launcher };
}

function fieldsForStep(step) {
  for (const key of ['inputParams', 'outputParams']) {
    if (field(step, key) != null && !object(field(step, key))) throw invalid('步骤参数格式错误。');
  }
}

// 只有发布副本嵌入依赖，随后仍要通过统一发布的脚本、来源绑定与大小检查。
export function snapshot(raw, globals) {
  if (!globals?.size) return raw;
  const action = parseObject(raw, true);
  const root = field(action, 'operationPayload');
  if (!field(root, 'subPrograms')) set(root, 'subPrograms', []);
  for (const record of globals.values()) field(root, 'subPrograms').push(parseObject(record.raw, true));
  const queue = [root];
  for (const program of queue) {
    queue.push(...(field(program, 'subPrograms') ?? []));
    for (const { id, inputs } of calls(program, true)) {
      const record = globals.get(guid(id.slice(2)));
      if (!record) throw invalid('公共子程序引用不完整。');
      set(field(inputs, 'subProgram'), 'value', field(record.value, 'name'));
    }
  }
  return JSON.stringify(action);
}

// 网页、CLI 和自动化共用同一份发布副本。只有版本标签留在服务端草稿里。
export function releaseSource(raw, globals) {
  const references = [];
  for (const { item, value } of globals?.values() ?? []) {
    const limitation = field(value, 'userLimitation');
    if (item.templateId || field(value, 'useSource') || field(value, 'sourceActionInfo')
        || field(value, 'sourceReference') || field(value, 'isBuiltIn')
        || ![undefined, null, 0, '0', 'None'].includes(limitation?.rawJSON ?? limitation)) {
      throw invalid('公共子程序包含来源绑定或分享限制，无法嵌入。');
    }
    references.push({ id: item.id, name: text(field(value, 'name'), 400), revision: item.revision, etag: item.etag });
  }
  return { snapshot: snapshot(raw, globals), references };
}

export async function interactiveSource(client, session, item) {
  const raw = await client.readItem(session, item);
  const root = field(parseObject(raw, true), 'operationPayload');
  if (!JSON.stringify(root)?.includes('%%')) return releaseSource(raw);
  let bytes = Buffer.byteLength(raw);
  const graph = await dependencies(root, async (key) => {
    const dependency = requireItem(session, key);
    const body = await client.readItem(session, dependency);
    bytes += Buffer.byteLength(body);
    if (bytes > 12 * 1024 * 1024) throw invalid('动作与依赖正文过大，无法准备分享。');
    const value = parseObject(body, true);
    if (guid(field(value, 'id')) !== dependency.id) throw invalid('公共子程序身份不匹配。');
    return { item: dependency, value, raw: body };
  });
  return releaseSource(raw, graph.globals);
}
