import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { flowContent, programContent } from '../fixtures/quicker.mjs';
import { compileAction, createMemoryHost, runAction } from '../linux/runtime.mjs';
import { createLinuxHost } from '../linux/host.mjs';
import { compileExpression } from '../linux/expression.mjs';

const example = (name) => readFile(new URL('../examples/' + name + '.json', import.meta.url), 'utf8');
const variable = (key, type = 0, extra = {}) => ({ key, type, ...extra });
const step = (key, inputParams = {}, outputParams = {}, ifSteps) =>
  ({ stepRunnerKey: 'sys:' + key, inputParams, outputParams, ifSteps });
const assign = (output, input) => step('assign', { input }, { output });
const cli = (args, input) => spawnSync(process.execPath, [
  fileURLToPath(new URL('../linux/cli.mjs', import.meta.url)), ...args,
], { input, encoding: 'utf8', timeout: 10000 });

test('Linux 直接运行网页示例，匹配和未匹配分别走两个分支', async () => {
  const run = compileAction(await example('剪贴板网址去重'));
  const host = createMemoryHost({ clipboard: 'https://q.cn，www.demo.com! https://q.cn' });
  const seen = [];
  const result = await run({ host, onStep: (s) => seen.push(s.path) });
  assert.deepEqual(seen, ['1', '2', '3', '3.1', '3.2', '3.3', '3.4']);
  assert.equal(host.readClipboard(), 'https://q.cn\r\nwww.demo.com');
  assert.equal(result.events.at(-1).message, '已复制 2 个网址');
  assert.equal(result.variables.数量, 2);
  const empty = await run({ host: createMemoryHost({ clipboard: '没有网址' }) });
  assert.equal(empty.variables.已匹配, false);
  assert.deepEqual(empty.events.map((e) => e.kind), ['notify']);
  assert.equal(empty.warnings[0].path, '2');
});

test('Linux 选区清理保留行内空格，纯空白不输出', async () => {
  const run = compileAction(await example('清理选中文本'));
  const result = await run({ host: createMemoryHost({ selection: '  一  二 \r\n\n  三  \n' }) });
  assert.deepEqual(result.events, [{ kind: 'output', text: '一  二\r\n三' }]);
  assert.deepEqual((await run({ host: createMemoryHost({ selection: ' \t \r\n' }) })).events, []);
});

test('Next 导出封装、内嵌与单独提供的公共子程序共用 Web 测试数据', async () => {
  const action = { schema: 'quicker-next.program.v1', itemData: JSON.parse(flowContent) };
  const result = await runAction(action, { library: [programContent] });
  assert.deepEqual(result.variables, { seed: '示例' });
  await assert.rejects(runAction(action), /找不到子程序/);
  assert.equal(action.itemData.operationPayload.variables[0].defaultValue, ' 示例 ');
});

test('旧版字符串载荷、Data、大小写和 .var 绑定，输入数据不当代码执行', async () => {
  const program = { Variables: [{ Key: 'a', Type: 'Text', IsInput: true }, { Key: 'b', IsOutput: true }],
    Steps: [{ StepRunnerKey: 'SYS:ASSIGN', InputParams: { 'input.var': 'a' }, OutputParams: { Output: 'b' } }] };
  const source = '\uFEFF' + JSON.stringify({ OperationType: 'XAction',
    OperationPayload: JSON.stringify({ Data: JSON.stringify(program) }) });
  const result = await runAction(source, { inputs: { a: '$=1+1' } });
  assert.deepEqual(result.outputs, { b: '$=1+1' });
  await assert.rejects(runAction(source, { inputs: { b: '未知' } }), /未声明的输入/);
});

test('表达式优先级、短路和条件语义，字符串内的变量名是字面量', () => {
  const read = (key) => {
    assert.equal(key, '文本');
    return '  Quicker  ';
  };
  for (const [source, expected] of [
    ['1 + 2 * 3 - 4 / 2', 5], ['true || {不存在}', true], ['false && {不存在}', false],
    ['null ?? 3', 3], ['Math.Round(1.25, 1)', 1.2], ['{文本}.Trim().ToUpper().Substring(0, 3)', 'QUI'],
    ['"{原样}" + {文本}.Trim()[0]', '{原样}Q'], ['Math.Max(-4, int.Parse("5"))', 5],
    ['string.IsNullOrWhiteSpace({文本}) ? {不存在} : {文本}.Trim().Length', 7],
    ['1 < 2 && 3 >= 3 ? 1 : 0', 1], ['@"C:\\temp"', 'C:\\temp'],
  ]) assert.equal(compileExpression(source)(read), expected, source);
  for (const source of ['process.exit()', '{文本}.constructor("return 1")', '1;2', '{文本}["__proto__"]', '1/0']) {
    assert.throws(() => compileExpression(source)(read), source);
  }
});

test('repeat 先发布序号再检查条件，continue 和 break 只作用于最近的循环', async () => {
  const repeat = step('repeat', { count: '-1', startIndex: '1', repeatDelayMs: '0', stopCondition: '$={i} > 4' },
    { count: 'i' }, [
      step('if', { condition: '$={i} == 2' }, {}, [step('continue')]),
      step('each', { input: { varKey: 'items' } }, { item: 'item', count: 'n' }, [
        step('group', {}, {}, [
          step('if', { condition: '$={n} == 1' }, {}, [step('break')]),
          assign('s', '$$' + '{s}{i}{item}'),
        ]),
      ]),
    ]);
  const action = { variables: [variable('i', 12), variable('n', 12), variable('item'), variable('s'),
    variable('items', 4, { defaultValue: 'A\nB' })], steps: [repeat, step('stop', { return: '$={s}' })] };
  const result = await runAction(action);
  assert.equal(result.returnValue, '1A3A4A');
  assert.equal(result.variables.i, 5);
  assert.equal(result.variables.n, 1);
});

test('子程序 var: 参数、返回和强制停止隔离作用域', async () => {
  const local = { id: 'p', name: '乘二', variables: [variable('x', 12, { isInput: true }), variable('y', 12, { isOutput: true })],
    steps: [assign('y', '$={x} * 2'), step('stop', { return: '$={y}' }), assign('y', '0')] };
  const action = { variables: [variable('x', 12), variable('y', 12)], subPrograms: [local], steps: [
    step('subprogram', { subProgram: '乘二', 'var:x': '$=int.Parse({quicker_in_param})' }, { 'var:y': 'x' }),
    assign('y', '$={x} + 1'),
  ] };
  assert.deepEqual((await runAction(action, { param: '5' })).variables, { x: 10, y: 11 });
  local.steps[1].inputParams.method = 'forcestop';
  const stopped = await runAction(action, { param: '6' });
  assert.equal(stopped.returnValue, 12);
  assert.equal(stopped.variables.y, 0);
});

test('类型转换、浅拷贝、词典键、JSON 路径与文本转换', async () => {
  const result = await runAction({ variables: [
    variable('a', 4), variable('b', 4), variable('d', 10), variable('n', 12), variable('ok', 2),
    variable('names', 4), variable('joined'), variable('s'), variable('label'),
  ], steps: [
    step('splitstring', { data: 'a,,b', separator: ',' }, { output: 'a' }),
    assign('b', { varKey: 'a' }),
    step('listoperations', { type: 'append', list: { varKey: 'b' }, item: 'c' }, { length: 'n' }),
    step('dictoperations', { type: 'setOriginValue', dict: { varKey: 'd' }, key: '长度', value: { varKey: 'n' } }),
    assign('d.有效', '$={d}["长度"] == 3'),
    step('dictoperations', { type: 'get', dict: { varKey: 'd' }, key: '有效' }, { value: 'ok' }),
    step('jsonextract', { data: '{"rows":[{"n":"a"},{"n":"b"}]}', p0: '$.rows[*].n' }, { v0: 'names' }),
    step('joinlist', { list: { varKey: 'names' }, separator: '\\n', escapeSeparator: true }, { output: 'joined' }),
    step('strreplace', { input: { varKey: 'joined' }, old: 'a', new: 'A' }, { output: 's' }),
    step('formatstring', { formatString: '{0} {1}', p0: { varKey: 's' }, p1: '$={ok}' }, { output: 'label' }),
  ] });
  assert.deepEqual(result.variables, { a: ['a', 'b'], b: ['a', 'b', 'c'], d: { 长度: 3, 有效: true },
    n: 3, ok: true, names: ['a', 'b'], joined: 'a\nb', s: 'A\nb', label: 'A\nb True' });
});

test('错误处理遵守 stopIfFail 和 skipErr，跳过禁用步骤，错误有精确位置', async () => {
  const bad = step('csscript');
  const action = { variables: [variable('ok', 2), variable('msg')], steps: [
    { ...bad, disabled: true },
    step('assign', { input: '$={未知}', stopIfFail: 'false' }, { isSuccess: 'ok' }),
    step('group', { skipErr: true }, { errorMessage: 'msg' }, [step('stop', { isError: true, return: '错误' })]),
    { ...step('if', { condition: true }), elseSteps: [bad] },
  ] };
  const result = await runAction(action);
  assert.deepEqual(result.variables, { ok: false, msg: '错误' });
  assert.equal(result.warnings.length, 2);
  action.steps[3].inputParams.condition = false;
  await assert.rejects(runAction(action), { code: 'UNSUPPORTED_STEP',
    location: { scope: 'main', runner: 'sys:csscript', path: '4·否则.1' } });
});

test('输入损坏或被截断不能运行部分动作', async () => {
  for (const source of ['{', {}, { steps: [null] }, { steps: 'bad' }, { operationType: 'script.csharp', steps: [] },
    { steps: Array(2401).fill(step('comment')) }]) {
    await assert.rejects(runAction(source), { code: 'INVALID_ACTION' });
  }
  await assert.rejects(runAction({ steps: [step('break')] }), /循环外/);
});

test('空循环、递归和等待受统一限制，skipErr 不可吞掉上限与取消', async () => {
  const infinite = step('repeat', { count: -1, repeatDelayMs: 0 });
  await assert.rejects(runAction({ steps: [step('group', { skipErr: true }, {}, [infinite])] }, { maxSteps: 20 }), { code: 'LIMIT' });
  const call = step('subprogram', { subProgram: 'self', stopIfFail: false });
  await assert.rejects(runAction({ steps: [call], subPrograms: [{ name: 'self', steps: [call] }] }, { maxDepth: 4 }), { code: 'LIMIT' });
  await assert.rejects(runAction({ steps: [step('delay', { delayMs: 2000 })] }, { timeoutMs: 10 }), { code: 'TIMEOUT' });
  const controller = new AbortController();
  const run = compileAction({ steps: [infinite], limitSingleInstance: true });
  const pending = run({ signal: controller.signal });
  await assert.rejects(run(), { code: 'ALREADY_RUNNING' });
  setTimeout(() => controller.abort(), 0);
  await assert.rejects(pending, { code: 'CANCELLED' });
  await assert.rejects(run({ maxSteps: 2 }), { code: 'LIMIT' });
});

test('内存剪贴板绑定与 Linux 桌面适配器分离，文本通过标准输入传递', async () => {
  const host = createMemoryHost({ clipboard: ' a ' });
  await runAction({ steps: [assign('[cliptext]', '$={[cliptext]}.Trim()')] }, { host });
  assert.equal(host.readClipboard(), 'a');
  const calls = [];
  const command = (...args) => { calls.push(args); return '文本'; };
  const wayland = createLinuxHost({ desktop: true, wayland: true, command });
  wayland.readSelection();
  wayland.writeClipboard('-n');
  assert.throws(() => wayland.outputText('a', 'paste'), /Wayland/);
  const x11 = createLinuxHost({ desktop: true, wayland: false, command });
  x11.outputText('$(example)', 'paste');
  assert.deepEqual(calls, [
    ['wl-paste', ['--no-newline', '--primary']], ['wl-copy', [], '-n'],
    ['xclip', ['-selection', 'clipboard', '-in'], '$(example)'], ['xdotool', ['key', '--clearmodifiers', 'ctrl+v']],
  ]);
});

test('文件和进程默认禁用，显式启用后可以读写 UTF-8 文本和捕获程序结果', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'quicker-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, '空 格.txt');
  const action = { variables: [variable('text'), variable('file', 2)], steps: [
    step('writetextfile', { filePath: path, content: '你好', addNewLine: 'true', addUtf8Bom: true }),
    step('checkpathexists', { path }, { isFile: 'file' }),
    step('readfile', { path }, { txt: 'text' }),
  ] };
  await assert.rejects(runAction(action), /--allow-files/);
  const host = createLinuxHost({ allowFiles: true, allowProcess: true });
  assert.deepEqual((await runAction(action, { host })).variables, { text: '你好\n', file: true });
  const processAction = { variables: [variable('out'), variable('code', 12)], steps: [
    step('run', { path: process.execPath, arg: '-e "console.log(process.argv[1])" "a b | c"', waitExit: true },
      { stdout: 'out', exitCode: 'code' }),
  ] };
  await assert.rejects(runAction(processAction), /--allow-process/);
  assert.deepEqual((await runAction(processAction, { host })).variables, { out: 'a b | c\n', code: 0 });
});

test('CLI 标准输入可接动作，轨迹和失败信息与结果隔离', () => {
  const success = cli(['run', '-', '--trace', '--param', 'Linux'], JSON.stringify({
    steps: [step('stop', { return: '$$你好 {quicker_in_param}' })],
  }));
  assert.equal(success.status, 0, success.stderr);
  assert.equal(JSON.parse(success.stdout).returnValue, '你好 Linux');
  assert.equal(JSON.parse(success.stderr).runner, 'sys:stop');
  const failed = cli(['run', '-'], '{"steps":[{"stepRunnerKey":"sys:unknown"}]}');
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, '');
  assert.equal(JSON.parse(failed.stderr).code, 'UNSUPPORTED_STEP');
});

test('持久变量和状态读写仅在成功时提交，动作之间隔离', async () => {
  const state = new Map();
  const source = { id: 'first', variables: [
    variable('n', 12, { saveState: true }), variable('old'), variable('found', 2),
  ], steps: [
    step('statestorage', { key: 'k', defaultValue: '初始' }, { value: 'old', isSuccess: 'found' }),
    assign('n', '$={n} + 1'),
    step('statestorage', { type: 'saveActionState', key: 'k', value: { varKey: 'n' } }),
  ] };
  const run = compileAction(source, { state });
  const initial = { n: 1, old: '初始', found: false };
  assert.deepEqual((await run()).variables, initial);
  await assert.rejects(runAction({ ...source, steps: [...source.steps, step('stop', { isError: true })] }, { state }));
  assert.deepEqual((await run()).variables, { n: 2, old: '1', found: true });
  assert.deepEqual((await runAction({ ...source, id: 'other' }, { state })).variables, initial);
});

test('CLI 可跨进程持久化成功结果，失败不覆盖原文件', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'quicker-state-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.json');
  const args = ['run', '-', '--state', path];
  const source = { variables: [variable('n', 12, { saveState: true })], steps: [assign('n', '$={n}+1')] };
  for (const n of [1, 2]) {
    const run = cli(args, JSON.stringify(source));
    assert.equal(run.status, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).variables.n, n);
  }
  const saved = await readFile(path, 'utf8');
  assert.equal(cli(args, '{}').status, 1);
  assert.equal(await readFile(path, 'utf8'), saved);
});

test('目录中带尾空格的正则组输出可用，无法支持的输出在调用宿主前拒绝', async () => {
  const result = await runAction({ variables: [variable('s')], steps: [
    step('regexextract', { data: 'xyz', pattern: 'x(.)z', getGroup: '1' }, { 'match1 ': 's' }),
  ] });
  assert.equal(result.variables.s, 'y');
  let called = false;
  await assert.rejects(runAction({ variables: [variable('s')], steps: [step('run', {}, { mainWinTitle: 's' })] },
    { host: { runProcess() { called = true; } } }), /不支持的输出/);
  await assert.rejects(runAction({ steps: [step('run', {}, { pid: 'undeclared' })] },
    { host: { runProcess() { called = true; } } }), /未声明的输出变量/);
  assert.equal(called, false);
});

test('同一个宿主复用剪贴板时，每次结果只含当次事件', async () => {
  const run = compileAction({ steps: [
    step('writeclipboard', { type: 'text', text: { varKey: 'quicker_in_param' } }),
    step('stop', { return: { varKey: '[cliptext]' } }),
  ] });
  const host = createMemoryHost();
  const first = await run({ host, param: '一' });
  const second = await run({ host, param: '二' });
  assert.deepEqual(first.events, [{ kind: 'clipboard', text: '一' }]);
  assert.deepEqual(second.events, [{ kind: 'clipboard', text: '二' }]);
  assert.equal(second.returnValue, '二');
});

test('计算、比较、正则替换、文本处理与日志可以串联', async () => {
  const result = await runAction({
    variables: [variable('n', 12), variable('ok', 2), variable('s')],
    steps: [
      assign('n', '4'),
      step('compute', { evalVar: true, expression: 'Math.Pow({n},2) + 1' }, { output: 'n' }),
      step('numcompare', { param1: { varKey: 'n' }, type: '>=', param2: 17 }, { value: 'ok' }),
      step('if', { condition: { varKey: 'ok' } }, {}, [
        step('strreplace', { input: 'abc123', old: '(\\d+)', new: '-$1', useRegex: true }, { output: 's' }),
        step('stringprocess', { data: { varKey: 's' }, method: 'toUpper' }, { output: 's' }),
        step('strcompare', { param1: { varKey: 's' }, type: 'startsWith', param2: 'abc' }, { value: 'ok' }),
      ]),
      step('log', { message: '$$结果 {s} {n}' }),
    ],
  });
  assert.deepEqual(result.variables, { n: 17, ok: true, s: 'ABC-123' });
  assert.equal(result.events[0].message, '结果 ABC-123 17');
});
