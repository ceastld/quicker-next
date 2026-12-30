import { Problem, field, guid } from './quicker.mjs';
import { higherVersion } from './action-manifest.mjs';

// Bootstrap.Run 固定启动 clip toggle。快捷动作直接绑定同一包的通用方法，缓存中只存委托。
const launcher = '0.34.11.0';
const commands = new Map([
  ['super-menu', 'menu'], ['clipboard-paste-second', 'paste -n 2'], ['collect-selection', 'collect clip'],
  ['ceabox', 'search show_or_hide'], ['bookmark-menu', 'menu bookmarks'], ['window-menu', 'menu window'],
  ['text-menu', 'menu text'], ['restart', '@reopen_cmd'], ['file-menu', '$$menu file -f "{files}"'],
]);
const acceptsParameter = (key) => !['clipboard-paste-second', 'collect-selection', 'restart'].includes(key);
const check = (ok) => {
  if (!ok) throw new Problem(422, '快捷动作的启动步骤、参数或版本与预期不符，未执行转换。');
};
const number = (n) => Number(n?.rawJSON ?? n);
const input = (step, key) => field(field(step, 'inputParams'), key);
const output = (step, key) => field(field(step, 'outputParams'), key);
const runner = (step, type) => field(step, 'stepRunnerKey') === 'sys:' + type && !field(step, 'disabled');
function literal(step, key) {
  const cell = input(step, key);
  check(!field(cell, 'varKey'));
  return field(cell, 'value');
}
function step(key, inputs, outputs = {}) {
  return { stepRunnerKey: 'sys:' + key,
    inputParams: Object.fromEntries(Object.entries(inputs).map(([name, value]) => [name, { value }])),
    outputParams: outputs };
}
function gate(condition, ifSteps) {
  return { ...step('if', { condition }), ifSteps, elseSteps: [] };
}

export function validateCompact(spec) {
  check(commands.has(spec.shortcut));
}

function launch(key) {
  // 只插入已知的命令常量或变量引用。文件名和调用参数在运行时传值。
  const command = key === 'restart' ? '{reopen_cmd}' : key === 'file-menu'
    ? '"menu file -f \\""+{files}+"\\""' : JSON.stringify(commands.get(key));
  const invoke = 'run.Invoke(_context,' + command + ',' + acceptsParameter(key) + ',false,{rust_version});';
  const type = 'Action<IActionContext,string,bool,bool,string>';
  const cache = '"EaClip.Run.' + launcher + '"';
  const hot = [
    '$=var run=AppDomain.CurrentDomain.GetData(' + cache + ') as ' + type + ';',
    'if(run==null) return true;', invoke, 'return false;',
  ].join('\n');
  const cold = [
    '$=var dir=Path.GetFullPath({packagePath});',
    'var adapter=Directory.GetFiles(dir,"IntelliTools.Quicker.*.dll").Single();',
    'var v=System.Reflection.AssemblyName.GetAssemblyName(adapter).Version;',
    'var main=Path.Combine(dir,"IntelliTools."+v+".dll");',
    'if(v<Version.Parse("' + launcher + '") || Path.GetFileName(adapter)!="IntelliTools.Quicker."+v+".dll")',
    '    throw new InvalidOperationException("Invalid EaClip adapter");',
    'foreach(var path in new string[]{adapter,main}){',
    '    var id=System.Reflection.AssemblyName.GetAssemblyName(path);',
    '    if(id.Name+".dll"!=Path.GetFileName(path) || id.Version!=v) throw new InvalidOperationException("Invalid EaClip DLL");',
    '}',
    'System.Reflection.Assembly.LoadFrom(adapter);',
    'var dll=System.Reflection.Assembly.LoadFrom(main);',
    'System.Runtime.CompilerServices.RuntimeHelpers.RunModuleConstructor(dll.ManifestModule.ModuleHandle);',
    'var method=dll.GetType("IntelliTools.Launcher",true).GetMethod("RunRustWithInstallFromAction");',
    'var run=(' + type + ')method.CreateDelegate(typeof(' + type + '));',
    invoke, 'AppDomain.CurrentDomain.SetData(' + cache + ',run);', 'return dir;',
  ].join('\n');
  return gate(hot, [
    step('dependencycheck', {
      packageName: '$=Environment.Version.Major >= 10 ? "cea.clip.quicker.rust.net10" : "cea.clip.quicker.rust"',
      packageVersion: launcher.split('.').slice(0, 3).join('.'), stopIfFail: '1',
    }, { packagePath: 'packagePath' }),
    step('assign', { input: cold, stopIfFail: '1' }, { output: 'packagePath' }),
  ]);
}

function verifyCall(call, core, command, useParam) {
  check(runner(call, 'subprogram') && number(field(call, 'delayMs') ?? 0) === 0
    && literal(call, 'subProgram') === '%%' + guid(field(core, 'id'))
    && literal(call, 'var:host_backend') === 'rust'
    && ['1', 'true', true].includes(literal(call, 'stopIfFail'))
    && !Object.values(field(call, 'outputParams') ?? {}).some(Boolean)
    && !field(call, 'ifSteps')?.length && !field(call, 'elseSteps')?.length);
  const flag = literal(call, 'var:handleActionParam');
  check((useParam ? ['true', '1', true] : [undefined, 'false', '0', false]).includes(flag));
  const cmd = input(call, 'var:cmd');
  check(command.startsWith('@') ? field(cmd, 'varKey') === command.slice(1) : literal(call, 'var:cmd') === command);
  for (const k of Object.keys(field(call, 'inputParams'))) {
    check(['subProgram', 'stopIfFail', 'skipDebugOutput', 'summary', 'var:cmd', 'var:host_backend', 'var:handleActionParam'].includes(k));
  }
}

const autoRun = '$=_context.ActionTrigger.ToString() == "AutoRun";';
const noParam = '$=string.IsNullOrEmpty({quicker_in_param})';

function prelude(key, steps, graph) {
  const core = graph.named.get('ceacore_run');
  check(core && graph.rootCalls.filter((x) => x.target === core).length === (key === 'file-menu' ? 2 : 1));
  verifyCall(steps.at(-1), core, commands.get(key), acceptsParameter(key) && key !== 'file-menu');
  if (key === 'restart') {
    const [auto, ctrl, assign] = steps;
    const sub = graph.named.get('quicker_是否自动运行');
    const body = field(sub, 'steps');
    check(steps.length === 4 && runner(auto, 'subprogram') && sub && body?.length === 1
      && literal(auto, 'subProgram') === '%%' + guid(field(sub, 'id')) && output(auto, 'var:isAutoRun') === 'isAutoRun'
      && runner(body[0], 'assign') && literal(body[0], 'input') === autoRun
      && runner(ctrl, 'keyoperation') && literal(ctrl, 'type') === 'get_key_state'
      && literal(ctrl, 'key') === 'LControlKey' && output(ctrl, 'isDown') === 'show_menu1'
      && runner(assign, 'assign') && output(assign, 'output') === 'reopen_cmd'
      && literal(assign, 'input')?.includes('menu reopen'));
    return [step('assign', { input: autoRun, stopIfFail: '1' }, { output: 'isAutoRun' }), ctrl, assign];
  }
  if (key === 'file-menu') {
    const [early, group, join] = steps;
    check(steps.length === 4 && runner(early, 'simpleIf') && literal(early, 'condition') === '$={quicker_in_param}!=""'
      && !field(early, 'elseSteps')?.length && runner(group, 'group')
      && runner(join, 'assign') && output(join, 'output') === 'files');
    const branch = field(early, 'ifSteps');
    check(Array.isArray(branch) && branch.every((s) => !field(s, 'disabled')
      || (literal(s, 'subProgram') === literal(steps.at(-1), 'subProgram')
      && field(input(s, 'var:cmd'), 'varKey') === 'quicker_in_param')));
    const active = branch.filter((s) => !field(s, 'disabled'));
    check(active.length === 2 && runner(active[1], 'stop') && literal(active[1], 'method') === 'default');
    verifyCall(active[0], core, '@quicker_in_param', false);
    // 有显式参数时不读取选区。Launcher 按原规则优先使用 quicker_in_param。
    return [gate(noParam, [group, join])];
  }
  check(steps.length === 1 || (key === 'text-menu' && steps.length === 2 && field(steps[0], 'disabled')
    && literal(steps[0], 'subProgram') === literal(steps[1], 'subProgram') && literal(steps[0], 'var:cmd') === 'menu text'));
  return [];
}

// 首次转换读取旧依赖做校验，不修改或打包它们。已有精简动作只升级宿主变量。
export async function compactClip(root, spec, dependencies) {
  check(Array.isArray(root.steps) && root.steps.length && !root.subPrograms?.length && Array.isArray(root.variables));
  const key = spec.shortcut;
  const desired = launch(key);
  const getVar = (program, name) => {
    const matches = (field(program, 'variables') ?? []).filter((v) => field(v, 'key') === name);
    check(matches.length <= 1);
    return matches[0];
  };
  const host = getVar(root, 'rust_version');
  const path = getVar(root, 'packagePath');
  if (key === 'restart') check(number(getVar(root, 'reopen_cmd')?.type) === 0 && number(getVar(root, 'isAutoRun')?.type) === 2);
  if (key === 'file-menu') check(number(getVar(root, 'files')?.type) === 0);
  if (host || path) {
    check([host, path].every((v) => v && number(v.type) === 0 && !v.saveState && !v.isInput && !v.isOutput));
    const last = root.steps.at(-1);
    check(root.steps.length === (key === 'file-menu' ? 2 : key === 'restart' ? 4 : 1));
    if (key === 'file-menu') check(runner(root.steps[0], 'if') && literal(root.steps[0], 'condition') === noParam
      && !root.steps[0].elseSteps?.length && output(root.steps[0].ifSteps?.[1], 'output') === 'files');
    if (key === 'restart') check(literal(root.steps[0], 'input') === autoRun && output(root.steps[2], 'output') === 'reopen_cmd');
    check(runner(last, 'if') && Array.isArray(last.elseSteps) && !last.elseSteps.length
      && Array.isArray(last.ifSteps) && last.ifSteps.length === 2 && !JSON.stringify(root).includes('%%'));
    for (const [s, expected] of [[last, desired], [last.ifSteps[0], desired.ifSteps[0]], [last.ifSteps[1], desired.ifSteps[1]]]) {
      check(field(s, 'stepRunnerKey') === expected.stepRunnerKey && !field(s, 'disabled'));
      for (const [name, cell] of Object.entries(expected.inputParams)) check(literal(s, name) === cell.value);
      for (const [name, value] of Object.entries(expected.outputParams)) check(output(s, name) === value);
    }
    check(higherVersion(host.defaultValue, spec.version) === spec.version);
    host.defaultValue = spec.version;
  } else {
    const graph = await dependencies();
    for (const name of ['ceacore_run', 'cliphost']) {
      const sub = graph.named.get(name);
      check(sub && !graph.local.has(sub));
      const floor = (k) => field(getVar(sub, k), 'defaultValue');
      check(higherVersion(floor('rust_version'), spec.version) === spec.version);
      if (name === 'ceacore_run' || floor('rust_launcher_version') !== undefined) {
        check(higherVersion(floor('rust_launcher_version'), launcher) === launcher);
      }
    }
    const next = [...prelude(key, root.steps, graph), desired];
    check(!JSON.stringify(next).includes('%%'));
    root.variables.push({ key: 'rust_version', type: 0, defaultValue: spec.version },
      { key: 'packagePath', type: 0 });
    root.steps = next;
  }
  return { launcher };
}
