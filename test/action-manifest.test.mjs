import assert from 'node:assert/strict';
import { test } from 'node:test';
import { manifestPreview } from '../action-manifest.mjs';
import { Problem } from '../quicker.mjs';

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const changeLog = '剪贴板与截图更新\n保留原有快捷键。';
const clipboard = { role: 'clipboard', actionId: id(1), sharedActionId: id(11),
  expectedRevision: 0, expectedShareRevision: 7, expectedMetadataVersion: 0 };
const menu = { role: 'menu', actionId: id(2) };
const raishot = { role: 'raishot', actionId: id(3), expectedRevision: 12 };

// 与 Clip Publish-Dependency.ps1 的 New-PackageManifest 保持一致。
function host(arm = false, version = '0.32.12.0', launcher = arm ? '0.31.14.1' : '0.31.7.0') {
  const parts = version.split('.');
  return {
    release: parts.slice(0, 3).join('.'), build: Number(parts[3]),
    packageName: arm ? 'cea.cliphost.rust.arm64' : 'cea.cliphost.rust',
    version, launcherVersion: launcher, CeaQuicker: launcher,
    zipFileName: 'ClipHostRust.' + version + '.zip', ClipHostRust: version,
  };
}

function clipRequest(clip = [host()]) {
  return { mode: 'manifest', actions: [clipboard], clip, allowGlobals: false, changeLog };
}

function raiRequest() {
  return { mode: 'manifest', actions: [raishot], raiseMinimum: true, changeLog,
    rai: { schema_version: 1, package_name: 'cea.rustshot', package_version: '0.4.20',
      product_version: '0.4.20', architecture: 'windows-x64' } };
}

function rejected(input) {
  assert.throws(() => manifestPreview(input), (error) => {
    assert.ok(error instanceof Problem);
    assert.equal(error.status, 400);
    assert.doesNotMatch(error.message, /private-value/);
    return true;
  });
}

test('清单模式按原顺序生成统一预览，保留可选的版本约束和待解析的分享绑定', () => {
  const input = { ...clipRequest([host(true), host()]), ...raiRequest(),
    actions: [menu, raishot, clipboard], allowGlobals: true };
  const before = structuredClone(input);
  const result = manifestPreview(input);
  const shared = { version: '0.32.12.0', minimumLauncherVersion: '0.31.14.1', updateGlobals: true };
  assert.deepEqual(result, { mode: 'preview', changeLog, actions: [
    { actionId: id(2), clipHost: { ...shared, command: 'menu' } },
    { actionId: id(3), expectedRevision: 12, requireVariables: { package_name: 'cea.rustshot' },
      defaults: { package_version: '0.4.20' } },
    { actionId: id(1), sharedActionId: id(11), expectedRevision: 0, expectedShareRevision: 7,
      expectedMetadataVersion: 0, clipHost: { ...shared, command: 'clip toggle' } },
  ] });
  assert.deepEqual(input, before);
  assert.notEqual(result.actions[0].clipHost, result.actions[2].clipHost);
});

test('Clip 取所有架构最低兼容版本的数值最大值，保留四段号和显式的本地限制', () => {
  for (const clip of [[host()], [host(true)], [host(), host(true)]]) {
    assert.deepEqual(manifestPreview(clipRequest(clip)).actions[0].clipHost, {
      command: 'clip toggle', version: '0.32.12.0', minimumLauncherVersion: '0.31.14.1', updateGlobals: false,
    });
  }
  const version = '1.0.3.27';
  const a = host(false, version, '0.31.14.10'), b = host(true, version, '0.31.14.9');
  for (const clip of [[a, b], [b, a]]) {
    const result = manifestPreview(clipRequest(clip)).actions[0].clipHost;
    assert.equal(result.version, version);
    assert.equal(result.minimumLauncherVersion, '0.31.14.10');
  }
});

test('Clip 拒绝启动器包、便携包、重复架构、宿主错版和低于基线的启动器', () => {
  for (const manifests of [
    null, [], host(), [null], [host(), host()], [host(true), host(true)], [host(), host(true), host()],
    [host(), host(true, '0.32.12.1')], [host(false, undefined, '0.31.6.999')],
    [host(true, undefined, '0.31.14.0')], [host(), host(true, undefined, '0.31.14.0')],
  ]) rejected(clipRequest(manifests));
  for (const patch of [
    { packageName: 'cea.clip.quicker.rust.net10' }, { packageName: 'cliphost-app.exe' },
    { packageName: 'constructor' }, { packageName: ['cea.cliphost.rust'] }, { release: '0.32.11' },
    { version: '0.32.12.1' }, { build: '0' }, { build: false }, { build: 1 }, { ClipHostRust: '0.32.11.0' },
    { zipFileName: 'eaclip-0.32.12-windows-x64.zip' }, { zipFileName: '../ClipHostRust.0.32.12.0.zip' },
    { CeaQuicker: '0.31.14.1' }, { Version: 'private-value' },
  ]) rejected(clipRequest([{ ...host(), ...patch }]));
  for (const key of Object.keys(host())) {
    const m = host();
    delete m[key];
    rejected(clipRequest([m]));
  }
});

test('版本段限非负十进制整数，拒绝前导零、浮点记法、越界和空白', () => {
  for (const raw of ['01.2.3', '1.02.3', '1.2.03', '1.2', '1.2.3.4', '1.2.-3', '1.2.3 ',
    '1.2.3\n', '1e2.3.4', '1.2.2147483648', '1.2.99999999999999', '1.2.3-beta', 'private-value']) {
    const request = raiRequest();
    request.rai.package_version = request.rai.product_version = raw;
    rejected(request);
    rejected(clipRequest([host(false, raw + '.0')]));
    rejected(clipRequest([host(false, undefined, raw + '.0')]));
  }
  rejected(clipRequest([host(false, '0.32.12.01')]));
  const edge = host(false, '1.2.3.2147483647');
  assert.equal(manifestPreview(clipRequest([edge])).actions[0].clipHost.version, edge.version);
});

test('RaiShot 仅接受依赖版 x64 清单，拒绝动作默认值与产品版本错位', () => {
  const input = raiRequest();
  for (const patch of [
    { schema_version: '1' }, { schema_version: 2 }, { package_name: 'rustshot' },
    { package_name: 'cea.RustShot' }, { architecture: 'x64' }, { architecture: 'windows-arm64' },
    { package_version: '0.4.18' }, { product_version: '0.4.21' }, { package_version: ['0.4.20'] },
    { package_version: '0.4.20.0', product_version: '0.4.20.0' },
    { PRODUCT_VERSION: 'private-value' },
  ]) rejected({ ...input, rai: { ...input.rai, ...patch } });
  for (const key of Object.keys(input.rai)) {
    const rai = { ...input.rai };
    delete rai[key];
    rejected({ ...input, rai });
  }
});

test('额外发行信息、文件清单和凭据不会流入预览请求或异常', () => {
  const all = { ...clipRequest(), ...raiRequest(), actions: [clipboard, raishot] };
  const expected = manifestPreview(all);
  const extra = { token: 'private-value', files: [{ path: 'raishot-cli.exe', sha256: 'private-value' }],
    runtime: { files: ['vcruntime140.dll'], authenticode_status: 'Valid' },
    ocr_runtime: { source: 'ONNX Runtime', files: ['onnxruntime.dll'] },
    mode: 'publish', defaults: { privateValue: 'private-value' } };
  const mixed = { ...all, clip: [{ ...all.clip[0], ...extra }], rai: { ...all.rai, ...extra } };
  assert.deepEqual(manifestPreview(mixed), expected);
  rejected({ ...mixed, token: 'private-value' });
  rejected({ ...mixed, actions: [{ ...clipboard, token: 'private-value' }] });
  rejected({ ...mixed, clip: [{ ...host(), version: 'private-value' }] });
});

test('目标、清单与范围必须匹配，不默认修改公共子程序或提高最低版本', () => {
  const c = clipRequest(), r = raiRequest();
  for (const value of [undefined, null, 1, 'true', [], {}]) {
    rejected({ ...c, allowGlobals: value });
    rejected({ ...r, raiseMinimum: value });
  }
  const { allowGlobals, ...implicitClip } = c;
  const { raiseMinimum, ...implicitRai } = r;
  for (const input of [implicitClip, implicitRai, { ...r, raiseMinimum: false },
    { ...c, clip: undefined }, { ...r, rai: undefined }, { ...c, rai: r.rai }, { ...r, clip: c.clip },
    { ...c, rai: null }, { ...r, clip: [] }, { ...c, raiseMinimum: true }, { ...r, allowGlobals: true },
    { ...c, actions: [clipboard, raishot] }, { ...r, actions: [clipboard, raishot] }]) rejected(input);
  assert.deepEqual(manifestPreview({ ...c, raiseMinimum: false }), manifestPreview(c));
  assert.deepEqual(manifestPreview({ ...r, allowGlobals: false }), manifestPreview(r));
});

test('只接受 manifest 正文、明确入口与非空更新日志，禁止附带写入参数', () => {
  const input = clipRequest();
  for (const value of [null, [], {}, ...['apply', 'publish', 'preview', 'template'].map((mode) => ({ ...input, mode })),
    { ...input, expectedPlan: 'private-value' }, { ...input, roles: {} }, { ...input, actions: [] },
    { ...input, actions: Array(21).fill(clipboard) }, { ...input, actions: Array(1) },
    { ...input, actions: [null] }, { ...input, actions: ['clipboard'] }]) rejected(value);
  for (const changeLog of [null, 2, ' \r\n', '', 'x'.repeat(2001)]) rejected({ ...input, changeLog });
  assert.equal(manifestPreview({ ...input, changeLog: '文'.repeat(2000) }).changeLog.length, 2000);
  for (const patch of [{ role: 'clip' }, { role: undefined }, { actionId: 'private-value' }, { sharedActionId: null },
    { expectedArtifactHash: '0'.repeat(64) }, { defaults: {} }, { steps: [] }, { clipHost: {} }]) {
    rejected({ ...input, actions: [{ ...clipboard, ...patch }] });
  }
});

test('修订号仅限安全整数，分享修订必须大于零', () => {
  for (const key of ['expectedRevision', 'expectedShareRevision', 'expectedMetadataVersion']) {
    for (const bad of [false, null, '1', -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      rejected({ ...clipRequest(), actions: [{ ...clipboard, [key]: bad }] });
    }
  }
  rejected({ ...clipRequest(), actions: [{ ...clipboard, expectedShareRevision: 0 }] });
});

test('不执行输入上的访问器，也不接受继承的授权字段', () => {
  const getter = { enumerable: true, get() { throw new Error('private-value'); } };
  rejected(Object.defineProperty(clipRequest(), 'allowGlobals', getter));
  rejected(clipRequest([Object.defineProperty(host(), 'build', getter)]));
  rejected(clipRequest(Object.defineProperty([], '0', getter)));
  rejected({ ...clipRequest(), actions: [Object.defineProperty({ ...clipboard }, 'role', getter)] });
  rejected(Object.assign(Object.create({ allowGlobals: true }), clipRequest()));
});
