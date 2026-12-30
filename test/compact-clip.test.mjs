import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patchAction } from '../action-patch.mjs';
import { compileSource } from '../action-source.mjs';
import { mockWorkspace } from '../fixtures/workspace.mjs';
import { seedReleaseDemo } from '../fixtures/release-demo.mjs';
import { sourceRequest } from '../public/workspace-api.js';

const version = '0.34.15.0';
const core = '00000000-0000-4000-8000-000000000301';
const host = '00000000-0000-4000-8000-000000000302';
const auto = '00000000-0000-4000-8000-000000000303';
const actionId = '00000000-0000-4000-8000-000000000102';
const spec = (shortcut) => ({ entry: 'compact', shortcut, version, upgradeOnly: true });
const source = { mode: 'compile', version: '1.1.0.0', changeLog: '精简启动步骤',
  actions: [{ actionId, clipHost: { entry: 'compact', shortcut: 'super-menu' } }] };
const step = (name, inputs, outputParams = {}) => ({
  stepRunnerKey: 'sys:' + name, outputParams, inputParams: Object.fromEntries(
    Object.entries(inputs).map(([k, v]) => [k, typeof v === 'string' ? { value: v } : v])),
});
const call = (cmd, handle = true) => step('subprogram', { subProgram: '%%' + core, 'var:cmd': cmd,
  'var:host_backend': 'rust', 'var:handleActionParam': String(handle), stopIfFail: '1' });

function fixture(steps) {
  const variables = () => [{ key: 'rust_version', defaultValue: '0.34.9.0' },
    { key: 'rust_launcher_version', defaultValue: '0.32.28.0' }];
  const globals = [
    { id: core, name: 'CeaCore_Run', steps: [step('subprogram', { subProgram: '%%' + host })], variables: variables() },
    { id: host, name: 'ClipHost', steps: [], variables: variables() },
    { id: auto, name: 'Quicker_是否自动运行', steps: [step('assign', { input: '$=_context.ActionTrigger.ToString() == "AutoRun";' })] },
  ];
  const load = async (key) => ({ value: globals.find((s) => '2:' + s.id === key) });
  const root = { steps, variables: [], subPrograms: [] };
  const action = { operationType: 'xAction', operationPayload: root, options: { contextMenuData: '保留菜单' } };
  return { action, root, globals, load };
}

test('七个固定命令的冷启动和缓存调用均只派发一次，保留参数语义和菜单，再次升级只改变量', async () => {
  for (const [key, cmd, handle] of [
    ['super-menu', 'menu', true], ['ceabox', 'search show_or_hide', true], ['bookmark-menu', 'menu bookmarks', true],
    ['window-menu', 'menu window', true], ['text-menu', 'menu text', true],
    ['collect-selection', 'collect clip', false], ['clipboard-paste-second', 'paste -n 2', false],
  ]) {
    const main = call(cmd, handle);
    const steps = key === 'text-menu' ? [{ ...main, disabled: true }, main] : [main];
    const { action, root, load, globals } = fixture(steps);
    const before = structuredClone(globals);
    const result = await patchAction(action, { clipHost: spec(key) }, load, true);
    assert.deepEqual(globals, before);
    assert.equal(result.globals, undefined);
    assert.equal(action.options.contextMenuData, '保留菜单');
    assert.ok(!JSON.stringify(root).includes('%%'));
    const [gate] = root.steps;
    assert.deepEqual(gate.elseSteps, []);
    assert.equal(gate.ifSteps[0].inputParams.packageVersion.value, '0.34.11');
    for (const code of [gate.inputParams.condition.value, gate.ifSteps[1].inputParams.input.value]) {
      assert.equal(code.match(/run\.Invoke\(/g).length, 1);
      assert.ok(code.includes('run.Invoke(_context,"' + cmd + '",' + handle + ',false,{rust_version});'));
    }
    const copy = structuredClone(root);
    await patchAction(action, { clipHost: { ...spec(key), version: '0.34.16.0' } }, assert.fail, true);
    copy.variables.find((v) => v.key === 'rust_version').defaultValue = '0.34.16.0';
    assert.deepEqual(root, copy);
    await assert.rejects(patchAction(action, { clipHost: spec(key) }, assert.fail, true), { status: 422 });
  }
});

test('文件菜单只在无参数时读取文件，重开保留原拼接表达式和 Ctrl 分支', async () => {
  const early = { ...step('simpleIf', { condition: '$={quicker_in_param}!=""' }), ifSteps: [
    call({ varKey: 'quicker_in_param' }, false), step('stop', { method: 'default' }),
  ] };
  const group = { ...step('group', {}), ifSteps: [step('getExplorerPath', {})] };
  const join = step('assign', { input: '$={s_files}.JoinToString(";")' }, { output: 'files' });
  const files = fixture([early, group, join, call('$$menu file -f "{files}"', false)]);
  files.root.variables.push({ key: 'files', type: 0 });
  await patchAction(files.action, { clipHost: spec('file-menu') }, files.load, true);
  assert.equal(files.root.steps[0].inputParams.condition.value, '$=string.IsNullOrEmpty({quicker_in_param})');
  assert.deepEqual(files.root.steps[0].ifSteps, [group, join]);
  assert.ok(files.root.steps[1].inputParams.condition.value.includes('"+{files}+"'));
  const ctrl = step('keyoperation', { type: 'get_key_state', key: 'LControlKey' }, { isDown: 'show_menu1' });
  const assign = step('assign', { input: '$=return "menu reopen";' }, { output: 'reopen_cmd' });
  const restart = fixture([step('subprogram', { subProgram: '%%' + auto }, { 'var:isAutoRun': 'isAutoRun' }),
    ctrl, assign, call({ varKey: 'reopen_cmd' }, false)]);
  restart.root.variables.push({ key: 'reopen_cmd', type: 0 }, { key: 'isAutoRun', type: 2 });
  await patchAction(restart.action, { clipHost: spec('restart') }, restart.load, true);
  assert.deepEqual(restart.root.steps.slice(1, 3), [ctrl, assign]);
  assert.match(restart.root.steps[0].inputParams.input.value, /ActionTrigger/);
  assert.match(restart.root.steps.at(-1).inputParams.condition.value, /\{reopen_cmd\},false,false/);
});

test('转换拒绝不匹配的命令、额外步骤、绑定输出、同名变量或依赖降级，原程序保持不变', async () => {
  for (const change of [
    ({ root }) => root.steps.push(call('menu')), ({ root }) => { root.steps[0] = call('menu text'); },
    ({ root }) => { root.steps[0].outputParams.isSuccess = 'ok'; },
    ({ root }) => root.variables.push({ key: 'rust_version', type: 2 }),
    ({ globals }) => { globals[0].variables[0].defaultValue = '0.35.0.0'; },
    ({ globals }) => { globals[1].variables[1].defaultValue = '0.34.13.0'; },
  ]) {
    const f = fixture([call('menu')]);
    change(f);
    const before = structuredClone(f.action);
    await assert.rejects(patchAction(f.action, { clipHost: spec('super-menu') }, f.load, true), { status: 422 });
    assert.deepEqual(f.action, before);
  }
  for (const config of [{ shortcut: 'custom' }, { updateGlobals: true }, { command: 'override' }]) {
    const input = structuredClone(source);
    Object.assign(input.actions[0].clipHost, config);
    assert.throws(() => compileSource(input));
  }
});

test('源码批量预览和发布不写公共子程序，发布制品无内嵌快照，重跑零改动', async (t) => {
  const site = await mockWorkspace();
  t.after(site.close);
  seedReleaseDemo(site);
  const item = site.rows.get(actionId);
  const original = JSON.parse(item.ItemData);
  original.operationPayload.steps[0] = call('menu');
  item.ItemData = JSON.stringify(original);
  async function post(body) {
    const res = await fetch(site.origin + '/api/v1/actions/update', { method: 'POST', body: JSON.stringify(body),
      headers: { Authorization: 'Bearer private-upstream-token', 'Content-Type': 'application/json' } });
    const data = await res.json();
    assert.equal(res.status, 200, data.error);
    return data;
  }
  const preview = await post(source);
  assert.deepEqual(preview.actions[0].dependencies, []);
  const request = sourceRequest(preview, source);
  const altered = structuredClone(preview);
  altered.request.actions[0].clipHost.shortcut = 'file-menu';
  assert.throws(() => sourceRequest(altered, source));
  assert.equal((await post({ ...request, mode: 'publish' })).published.length, 1);
  assert.deepEqual(site.writes.map((item) => item.ItemId), [actionId]);
  const payload = site.seen.find((r) => r.input?.artifacts).input.artifacts[0].payload;
  assert.deepEqual(JSON.parse(payload).operationPayload.subPrograms, []);
  assert.doesNotMatch(payload, /%%|CeaCore_Run|ClipHost/);
  const repeat = await post(source);
  assert.equal(repeat.items.length, 1);
  assert.deepEqual(repeat.items[0].changes, []);
});
