import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { patchAction, snapshot } from '../action-patch.mjs';
import { actionId, programId } from '../fixtures/quicker.mjs';
import { mockWorkspace } from '../fixtures/workspace.mjs';
import { sourceRequest } from '../public/workspace-api.js';

const standalone = { entry: 'standalone', version: '0.34.12.0', upgradeOnly: true };
const shortcut = { ...standalone, entry: 'shortcut', minimumLauncherVersion: '0.31.14.1', updateGlobals: true };
const hostId = randomUUID();
const action = (operationPayload) => ({ operationType: 'xAction', operationPayload });

function clipboard() {
  const gate = {
    stepRunnerKey: 'sys:if', outputParams: {}, elseSteps: [],
    inputParams: { condition: { value: `$=var e=AppDomain.CurrentDomain.GetData("EaClip.Clipboard.v1") as Tuple<Version,Action<object,string>>;
if(e==null || e.Item1<Version.Parse("0.34.11.0")) return true;
e.Item2.Invoke(_context,{rust_version});
return false;` } },
    ifSteps: [{
      stepRunnerKey: 'sys:dependencycheck', outputParams: { packagePath: 'packagePath' },
      inputParams: {
        packageName: { value: '$=Environment.Version.Major >= 10 ? "cea.clip.quicker.rust.net10" : "cea.clip.quicker.rust"' },
        packageVersion: { value: '0.34.11' }, stopIfFail: { value: '1' },
      },
    }, {
      stepRunnerKey: 'sys:assign', outputParams: { output: 'packagePath' },
      inputParams: {
        input: { value: `$=var file=Directory.GetFiles(Path.GetFullPath({packagePath}),"IntelliTools.Quicker.*.dll").Single();
var id=System.Reflection.AssemblyName.GetAssemblyName(file);
if(id.Name!="IntelliTools.Quicker."+id.Version || id.Name+".dll"!=Path.GetFileName(file) || id.Version<Version.Parse("0.34.11.0"))
    throw new InvalidOperationException("Invalid EaClip adapter");
System.Reflection.Assembly.LoadFrom(file).GetType("IntelliTools.Quicker.Bootstrap",true).GetMethod("Run").Invoke(null,new object[]{_context,{rust_version},"0.34.11.0"});
return file;` }, stopIfFail: { value: '1' },
      },
    }],
  };
  return action({ limitSingleInstance: true, subPrograms: [], steps: [gate], variables: [
    { key: 'rust_version', type: 0, defaultValue: '0.34.11.0', saveState: false, isInput: false, isOutput: false },
    { key: 'packagePath', type: 0 },
  ] });
}

function call(id, command) {
  const inputParams = { subProgram: { value: '%%' + id } };
  if (command) Object.assign(inputParams, { 'var:cmd': command, 'var:host_backend': { value: 'rust' } });
  return { stepRunnerKey: 'sys:subprogram', inputParams };
}

function programs() {
  const variables = () => [
    { key: 'rust_version', type: 0, defaultValue: '0.34.9.0' },
    { key: 'rust_launcher_version', type: 0, defaultValue: '0.32.28.0' },
  ];
  const core = { id: programId, name: 'CeaCore_Run', steps: [call(hostId)], variables: variables() };
  const host = { id: hostId, name: 'ClipHost', steps: [], variables: variables() };
  const load = (key) => ({ value: [core, host].find((p) => key === '2:' + p.id) });
  return { core, host, load };
}

function menu() {
  return action({ steps: [
    { stepRunnerKey: 'sys:simpleIf', ifSteps: [
      { ...call(programId), disabled: true },
      call(programId, { varKey: 'quicker_in_param' }),
    ] },
    call(programId, { value: '$$menu file -f "{files}"' }),
  ], variables: [{ key: 'files', type: 0 }] });
}

test('同批升级独立剪贴板和两个快捷入口，仅保存主动作和两份公共子程序，发布副本替换停用引用', async (t) => {
  const site = await mockWorkspace();
  t.after(site.close);
  const { core, host } = programs();
  for (const value of [core, host]) {
    site.rows.set(value.id, { ...site.rows.get(programId), ItemId: value.id, ItemData: JSON.stringify(value) });
  }
  const main = clipboard(), files = menu();
  const targets = [main, files, action({ steps: [call(programId, { value: 'paste -n 2' })] })];
  const actions = targets.map((body, i) => {
    const id = randomUUID(), sharedActionId = randomUUID();
    const item = { id, ...body, presentation: { title: '测试' + i }, sharedActionInfo: { sharedActionId } };
    site.rows.set(id, { ...site.rows.get(actionId), ItemId: id, ItemData: JSON.stringify(item) });
    site.shares.set(sharedActionId, { actionId: sharedActionId, originalActionId: id, asSubProgram: false,
      title: '测试' + i, description: '说明', isPublic: true, latestRevision: 3, metadataVersion: 1 });
    return { actionId: id, sharedActionId, ...(i ? {
      clipHost: { entry: 'shortcut', minimumLauncherVersion: '0.31.14.1', updateGlobals: true }, lastVersion: standalone.version,
    } : { clipHost: { entry: 'standalone' } }) };
  });
  async function request(body) {
    const response = await fetch(site.origin + '/api/v1/actions/update', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer private-upstream-token' },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  }
  const source = { actions, mode: 'compile', version: standalone.version, changeLog: '更新宿主至 {{version}}' };
  const preview = await request(source);
  assert.deepEqual(preview.actions.map((v) => v.launcherVersion), ['0.34.11.0', '0.32.28.0', '0.32.28.0']);
  assert.equal(site.writes.length, 0);
  assert.equal((await request({ ...sourceRequest(preview, source), mode: 'publish' })).published.length, 3);
  assert.deepEqual(site.writes.map((r) => r.ItemId).sort(), [actions[0].actionId, core.id, host.id].sort());
  main.operationPayload.variables[0].defaultValue = standalone.version;
  for (const [i, { operationPayload }] of targets.entries()) {
    assert.deepEqual(JSON.parse(site.rows.get(actions[i].actionId).ItemData).operationPayload, operationPayload);
  }
  const share = site.seen.find(({ input }) => input?.artifacts && input.actionId === actions[1].sharedActionId);
  const raw = share.input.artifacts[0].payload;
  assert.doesNotMatch(raw, /%%/);
  const { steps, subPrograms } = JSON.parse(raw).operationPayload;
  assert.equal(steps[0].ifSteps[0].disabled, true);
  assert.equal(steps[0].ifSteps[0].inputParams.subProgram.value, core.name);
  assert.equal(steps[0].ifSteps[1].inputParams['var:cmd'].varKey, 'quicker_in_param');
  assert.deepEqual(subPrograms.map((p) => p.variables.map((v) => v.defaultValue)), [
    [shortcut.version, '0.32.28.0'], [shortcut.version, '0.32.28.0'],
  ]);
  const next = await request({ ...source, version: '0.34.13.0' });
  assert.deepEqual(next.items.map((item) => item.key), ['1:' + actions[0].actionId]);
  assert.deepEqual(next.skipped.map((item) => item.actionId), actions.slice(1).map((a) => a.actionId));
});

test('独立入口拒绝无法核实的步骤、变量和降级，不修改其他字段', async () => {
  for (const mutate of [
    (p) => { p.limitSingleInstance = false; },
    (p) => { p.variables[0].type = 1; },
    (p) => { p.variables[0].saveState = true; },
    (p) => { p.variables[0].isInput = true; },
    (p) => { p.variables[0].defaultValue = '0.34.15.0'; },
    (p) => { p.steps[0].elseSteps = null; },
    (p) => { p.steps[0].inputParams.condition.value = 'false'; },
    (p) => { p.steps[0].ifSteps[0].inputParams.packageVersion.value = '0.35.1'; },
    (p) => { p.steps[0].ifSteps[1].disabled = true; },
    (p) => { p.steps[0].ifSteps[1].inputParams.input.value = '{rust_version}'; },
  ]) {
    const source = clipboard();
    mutate(source.operationPayload);
    const before = structuredClone(source);
    await assert.rejects(patchAction(source, { clipHost: standalone }), { status: 422 });
    assert.deepEqual(source, before);
  }
});

test('快捷入口核实所有启用的调用、公共更新授权、两份子程序的版本和启动器', async () => {
  for (const mutate of [
    (steps) => { steps[0].ifSteps[1].inputParams['var:host_backend'].value = 'legacy'; },
    (steps) => { steps[1].inputParams['var:cmd'].value = '  '; },
    (steps) => { steps[0].disabled = steps[1].disabled = true; },
    (_, host) => { host.variables[0].defaultValue = '0.34.13.0'; },
    (_, host) => { host.variables[1].defaultValue = '0.31.1.0'; },
    (_, host, spec) => { spec.minimumLauncherVersion = '0.33.0.0'; },
    (_, host, spec) => { spec.minimumLauncherVersion = '0.31.14.0'; },
    (_, host, spec) => { spec.updateGlobals = false; },
  ]) {
    const { load, host, core } = programs(), source = menu(), clipHost = { ...shortcut };
    mutate(source.operationPayload.steps, host, clipHost);
    await assert.rejects(patchAction(source, { clipHost }, load), { status: 422 });
    assert.equal(core.variables[0].defaultValue, '0.34.9.0');
  }
});

test('停用步骤不能引入无关依赖，两种入口都拒绝关闭升级保护或混入其他编辑', async () => {
  const { load } = programs(), source = menu();
  source.operationPayload.steps[0].ifSteps[0].inputParams.subProgram.value = '%%' + randomUUID();
  const { globals } = await patchAction(source, { clipHost: shortcut }, load);
  assert.equal(globals.size, 2);
  for (const record of globals.values()) record.raw = JSON.stringify(record.value);
  assert.throws(() => snapshot(JSON.stringify(source), globals), /引用不完整/);
  for (const [body, spec] of [[menu(), shortcut], [clipboard(), standalone]]) {
    for (const input of [{ clipHost: { ...spec, upgradeOnly: false } }, { clipHost: spec, steps: [] },
      { clipHost: spec, defaults: { rust_version: '0.0.0.1' } }, { clipHost: { ...spec, command: 'menu' } }]) {
      await assert.rejects(patchAction(body, input, load), { status: 422 });
    }
  }
});
