import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compileAction, createMemoryHost, runAction, supportedModules } from '../linux/runtime.mjs';
import { createLinuxHost } from '../linux/host.mjs';

const step = (key, inputParams, outputParams) => ({ stepRunnerKey: 'sys:' + key, inputParams, outputParams });
const variable = (key, type = 99, defaultValue) => ({ key, type, defaultValue });
const ref = (varKey) => ({ varKey });

async function single(key, args, names, host, options = {}) {
  const variables = names.map((name) => variable(name));
  const stepData = step(key, args, Object.fromEntries(names.map((key) => [key, key])));
  const result = await runAction({ variables, steps: [stepData] }, { host, ...options });
  assert.deepEqual(result.warnings, []);
  return result.variables;
}

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'quicker-modules-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('模块清单对应 Web 目录，键唯一且不包含未实现输出', () => {
  const entries = supportedModules();
  assert.equal(new Set(entries.map((e) => e.key)).size, entries.length);
  assert.ok(entries.every((e) => e.name && e.key.startsWith('sys:')));
  assert.ok(!entries.find((e) => e.key === 'sys:http').outputs.includes('imgResult'));
  assert.ok(entries.some((e) => e.key === 'sys:runaction'));
});

test('打包的目录清单示例将 Linux 文件元数据和摘要拼成 CSV，排除未选文件', async (t) => {
  const dir = await temporary(t);
  await writeFile(join(dir, '测试,文档.txt'), 'abc');
  await writeFile(join(dir, '排除.log'), '123');
  const source = await readFile(new URL('../examples/目录文件清单.json', import.meta.url), 'utf8');
  const host = createLinuxHost({ allowFiles: true });
  const run = compileAction(source);
  const result = await run({ inputs: { 目录: dir, 筛选: '*.txt' }, host });
  assert.equal(result.outputs.数量, 1);
  assert.equal(result.returnValue, '文件名,字节数,SHA256\r\n"测试,文档.txt",3,' + createHash('sha256').update('abc').digest('hex'));
  const empty = await run({ inputs: { 目录: dir, 筛选: '*.csv' }, host });
  assert.deepEqual(empty.outputs, { 数量: 0, 清单: '' });
});

test('UTC、月末、闰年、格式化及 Unix 毫秒互转', async () => {
  const result = await single('getcurrenttime', {
    source: 'fromString', timeStr: '20240131 09:05:07', inputFormat: 'yyyyMMdd HH:mm:ss', addMonths: 1,
    useUtc: true, format: "yyyy-MM-dd'T'HH:mm:ss.fff'Z'",
  }, ['strValue', 'dayOfYear', 'dayOfWeek', 'timeStampMs']);
  assert.deepEqual(result, { strValue: '2024-02-29T09:05:07.000Z', dayOfYear: 60, dayOfWeek: 4,
    timeStampMs: Date.UTC(2024, 1, 29, 9, 5, 7) });
  assert.deepEqual(await single('getcurrenttime', { source: 'Source_UnixTimeStampMs', timeStampStr: result.timeStampMs,
    useUtc: true, addHours: -10 }, ['strValue']), { strValue: '2024-02-28 23:05:07' });
  await assert.rejects(single('getcurrenttime', { source: 'fromString', timeStr: '2023-02-29' }, []), /超出范围/);
});

test('日期时间变量可跨步骤传递并用于时间差计算、表达式', async () => {
  const { variables } = await runAction({ variables: [variable('time', 6), variable('end', 6), variable('text', 0),
    variable('total', 1), variable('label', 0)], steps: [
    step('getcurrenttime', { source: 'fromString', timeStr: '2024-01-01 00:00:00' }, { output: 'time' }),
    step('computetime', { time1: ref('time'), type: 'endtime', addDays: 1, addMinutes: 90 }, { resultTime: 'end' }),
    step('computetime', { type: 'timespan', time1: ref('time'), time2: ref('end') }, { textValue: 'text', totalHours: 'total' }),
    step('assign', { input: '$={end}.ToString("yyyy/MM/dd")' }, { output: 'label' }),
  ] });
  assert.equal(variables.total, 25.5);
  assert.equal(variables.text, '1.01:30:00');
  assert.equal(variables.label, '2024/01/02');
});

test('数字处理区分中点舍入方式及进制，错误输入不被截断', async () => {
  for (const [method, expected] of [['Round', -2], ['Round45', -3], ['Floor', -3], ['Ceiling', -2]]) {
    const n = await single('numberprocess', { operation: 'toInteger', srcNumber: -2.5, toIntegerMethod: method }, ['rtnInteger']);
    assert.equal(n.rtnInteger, expected);
  }
  assert.deepEqual(await single('numberprocess', { srcNumber: '1234.567' }, ['rtnF', 'rtnN']),
    { rtnF: '1234.57', rtnN: '1,234.57' });
  assert.deepEqual(await single('numberprocess', { operation: 'baseConversion', srcNumberStr: '0xff' },
    ['rtnInteger', 'resultBin', 'resultHex']), { rtnInteger: 255, resultBin: '11111111', resultHex: 'FF' });
  await assert.rejects(single('numberprocess', { operation: 'baseConversion', srcBase: 2, srcNumberStr: '102' }, []));
});

test('字数、Unicode 码点与 RGB 颜色转换', async () => {
  assert.deepEqual(await single('textcounter', { content: '中 A\r\n文\u200B' }, ['line', 'char', 'visableChar', 'cnChar']),
    { line: 2, char: 7, visableChar: 3, cnChar: 2 });
  assert.deepEqual(await single('charinfo', { char: '😀' }, ['unicodeNum', 'unicodeHex']), { unicodeNum: 128512, unicodeHex: '1F600' });
  assert.deepEqual(await single('color', { colorStr: 'rgba(255,0,0,0.5)', format: 'HEX_ARGB' },
    ['A', 'R', 'HslS', 'HslL', 'textValue']), { A: 128, R: 255, HslS: 1, HslL: 0.5, textValue: '#80FF0000' });
});

test('摘要、HMAC、AES-CBC 多种编码输入和输出', async () => {
  const digest = await single('enc', { operation: 'hash', input: '616263', inputContentType: 'hex', hashType: 'SHA256' }, ['resultLowerHex']);
  assert.equal(digest.resultLowerHex, createHash('sha256').update('abc').digest('hex'));
  const mac = await single('enc', { input: '中文', key: 'key', hmacAlgorithm: 'HMACSHA256' }, ['resultHex']);
  assert.equal(mac.resultHex, createHmac('sha256', 'key').update('中文').digest('hex').toUpperCase());
  const inputs = { key: '0123456789abcdef', iv: '1234567890abcdef' };
  const cipher = await single('enc', { ...inputs, operation: 'enc_aes', input: '示例' }, ['resultBase64']);
  const plain = await single('enc', { ...inputs, operation: 'dec_aes', input: cipher.resultBase64, inputContentType: 'base64' }, ['resultText']);
  assert.equal(plain.resultText, '示例');
});

test('文件操作遵守覆盖选项，递归时跳过链接，可按扩展名或正则筛选并计算摘要', async (t) => {
  const root = await temporary(t), host = createLinuxHost({ allowFiles: true });
  const path = join(root, 'one.txt'), sub = join(root, '二'), target = join(sub, 'new.txt');
  const file = (type, path, extra = {}, outputs = []) => single('fileoperation', { type, path, ...extra }, outputs, host);
  await assert.rejects(single('fileoperation', { type: 'makeDir', path: sub }, []), /--allow-files/);
  await file('makeDir', sub);
  await writeFile(path, 'abc');
  await file('copyInto', path, { dstPath: sub });
  await assert.rejects(file('copyInto', path, { dstPath: sub }), /已存在/);
  await file('rename', join(sub, 'one.txt'), { dstPath: 'new.txt' });
  await file('createFile', join(sub, 'other.csv'));
  if (process.platform === 'linux') await symlink(root, join(sub, 'loop'));
  assert.deepEqual((await file('enumFiles', root, { searchPattern: '.txt;.md', isAll: true }, ['files'])).files, [path, target].sort());
  assert.deepEqual((await file('enumFiles', sub, { searchPattern: 'regex:^new' }, ['files'])).files, [target]);
  assert.equal((await single('checkpathexists', { path: target }, ['md5hash'], host)).md5hash, '900150983cd24fb0d6963f7d28e17f72');
  assert.deepEqual(await single('pathextraction', { operation: 'changeExt', path, newExtension: '.csv' }, ['resultPath']),
    { resultPath: join(root, 'one.csv') });
  assert.equal((await single('getfolderpath', { folder: 'UserProfile' }, ['path'])).path, homedir());
  assert.ok((await single('gentempfilepath', { ext: 'csv' }, ['filePath'])).filePath.endsWith('.csv'));
  await file('deleteFile', target);
  await assert.rejects(file('deleteEmptyFolder', sub));
});

test('CSV 双引号、换行、筛选、排序、更新与 JSON 导出', async () => {
  const table = ref('t');
  const { variables } = await runAction({ variables: [variable('t', 13), variable('rows', 98), variable('csv', 0),
    variable('json', 0), variable('first', 10)], steps: [
    step('tableoperation', { type: 'importCsv', table, dataText: 'name,n\r\n"甲""乙",2\r\n"丙,\n丁",3\r\n戊,1' }),
    step('tableoperation', { type: 'select', table, sort: 'n DESC', filterExpression: 'n >= 2' }, { rows: 'rows', firstRow: 'first' }),
    step('tableoperation', { type: 'update', table, filterExpression: 'n = 1', rowData: { value: { name: '更新' } } }),
    step('tableoperation', { type: 'export_text', table }, { csvExportData: 'csv', jsonExportData: 'json' }),
  ] });
  assert.equal(variables.rows.length, 2);
  assert.equal(variables.first.name, '丙,\n丁');
  assert.equal(variables.csv, 'name,n\r\n"甲""乙",2\r\n"丙,\n丁",3\r\n更新,1');
  assert.deepEqual(JSON.parse(variables.json), variables.t);
});

test('SQLite 支持命名参数、标量和数据表结果，只在允许文件操作时运行', async (t) => {
  const root = await temporary(t);
  const db = { dbType: 'sqlite', connectionString: 'Data Source=' + join(root, 'test.db') };
  const host = createLinuxHost({ allowFiles: true });
  const query = (sql, operationType, names = [], sqlParam) => single('dboperation', { ...db, sql, operationType, sqlParam }, names, host);
  await assert.rejects(single('dboperation', db, []), /--allow-files/);
  await query('CREATE TABLE items (name TEXT)', 'Execute');
  assert.equal((await query('INSERT INTO items VALUES (@name)', 'Execute', ['rowsAffected'], { value: { name: "a'b" } })).rowsAffected, 1);
  assert.equal((await query('SELECT count(*) FROM items', 'ExecuteScalar', ['scalarResult'])).scalarResult, 1);
  assert.deepEqual((await query('SELECT * FROM items', 'Query', ['dataTableResult'])).dataTableResult, [{ name: "a'b" }]);
});

test('HTTP 表单、重定向、Cookie、JSON 与下载，失败保留原文件', async (t) => {
  const root = await temporary(t);
  let hits = 0;
  const server = createServer(async (req, res) => {
    hits++;
    if (req.url === '/go') return res.writeHead(302, { location: '/file' }).end();
    if (req.url === '/fail') return res.writeHead(404).end('missing');
    if (req.url === '/slow') {
      res.writeHead(200).write('partial');
      return;
    }
    if (req.url === '/file') return res.writeHead(200, { etag: 'tag' }).end('内容');
    let body = '';
    for await (const chunk of req) body += chunk;
    res.writeHead(200, { 'Set-Cookie': ['a=b=c; Path=/', 'k=v'], 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ body, custom: req.headers['x-test'], cookie: req.headers.cookie, ua: req.headers['user-agent'] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const host = createLinuxHost({ allowFiles: true, allowNetwork: true });
  await assert.rejects(single('http', { url: base }, []), /--allow-network/);
  await assert.rejects(single('download', { url: base }, [], createLinuxHost({ allowNetwork: true })), /--allow-files/);
  assert.equal(hits, 0);
  const response = await single('http', { url: base, method: 'POST', bodyType: 'FORM', body: 'x=a b\ny=2',
    header: 'X-Test: ok', cookie: 'v=1' }, ['content', 'statusCode', 'respCookies'], host);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.respCookies, { a: 'b=c', k: 'v' });
  assert.deepEqual(JSON.parse(response.content), { body: 'x=a+b&y=2', custom: 'ok', cookie: 'v=1', ua: 'Quicker-Linux' });
  assert.equal((await single('http', { url: base + '/go', noAutoRedirect: true }, ['statusCode'], host)).statusCode, 302);
  const file = { savePath: root, saveName: 'result.txt', url: base + '/go' };
  const downloaded = await single('download', file, ['savedPath', 'eTag', 'downloadSize'], host);
  assert.deepEqual(downloaded, { savedPath: join(root, 'result.txt'), eTag: 'tag', downloadSize: '6' });
  const renamed = await single('download', { ...file, autoRename: true }, ['savedPath'], host);
  assert.equal(renamed.savedPath, join(root, 'result_1.txt'));
  await assert.rejects(single('download', { ...file, url: base + '/fail' }, [], host), /404/);
  await assert.rejects(single('download', { ...file, url: base + '/slow' }, [], host, { timeoutMs: 150 }), { code: 'TIMEOUT' });
  await assert.rejects(single('download', { ...file, saveName: '../outside.txt' }, [], host), /文件名/);
  assert.equal(await readFile(downloaded.savedPath, 'utf8'), '内容');
  assert.deepEqual((await readdir(root)).sort(), ['result.txt', 'result_1.txt']);
});

test('逐层运行动作时传递参数、限定预算、隔离局部状态并拒绝重名', async () => {
  const child = { id: 'child', name: '子动作', variables: [variable('n', 12)], steps: [
    step('runaction', { type: 'GetRunningActionCount', actionId: 'child' }, { count: 'n' }),
    step('stop', { return: '$$参数 {quicker_in_param} / {n}' }),
  ] };
  const main = { id: 'main', variables: [variable('out'), variable('title')], steps: [
    step('runaction', { actionId: '子动作', inputParam: '传入' }, { output: 'out', actionTitle: 'title' }),
    step('stop', { return: ref('quicker_in_param') }),
  ] };
  const run = compileAction(main, { actions: [child] });
  const result = await run({ param: '根参数' });
  assert.equal(result.returnValue, '根参数');
  assert.deepEqual(result.variables, { out: '参数 传入 / 1', title: '子动作' });
  await assert.rejects(run({ maxSteps: 2 }), { code: 'LIMIT' });
  await assert.rejects(runAction(main, { actions: [child, { ...child, id: 'other' }] }), /多个动作/);
  await assert.rejects(runAction({ steps: [step('runaction', { type: 'StartCurrentAction' })] }, { maxDepth: 2 }), { code: 'LIMIT' });
});

test('进程与脚本受权限控制，JavaScript 读取参数并写回类型化变量', async () => {
  const action = { variables: [variable('text', 0, '输入'), variable('n', 12)], steps: [
    step('jsscript', { script: 'function exec(){ quickerSetVar("text", quickerGetVar("text") + quickerGetVar("quicker_in_param")); quickerSetVar("n","2"); return 0; }' }),
  ] };
  await assert.rejects(runAction(action), /--allow-process/);
  const host = createLinuxHost({ allowProcess: true });
  assert.deepEqual((await runAction(action, { host, param: '值' })).variables, { text: '输入值', n: 2 });
  action.steps[0].inputParams = { script: 'function exec(){ quickerSetVar("text","忽略"); return 4; }', stopIfFail: false };
  action.steps[0].outputParams = { return: 'n' };
  assert.deepEqual((await runAction(action, { host })).variables, { text: '输入', n: 4 });
});

test('Linux 的 sh、Python、进程查询与系统信息', { skip: process.platform !== 'linux' }, async () => {
  const host = createLinuxHost({ allowProcess: true });
  const result = await runAction({ variables: [variable('s', 0)], steps: [
    step('runscript', { type: 'sh', script: 'printf "%s" "$1"', scriptParams: '"linux test"' }, { stdout: 's' }),
    step('pythonscript', { script: 'quicker.context.SetVarValue("s", quicker.context.GetVarValue("s").upper())' }),
  ] }, { host });
  assert.equal(result.variables.s, 'LINUX TEST');
  await assert.rejects(single('runscript', { type: 'sh', script: 'sleep 15 | cat' }, [], host, { timeoutMs: 150 }),
    { code: 'TIMEOUT' });
  assert.equal((await single('checkprocessexists', { process: process.pid }, ['pid'], host)).pid, process.pid);
  assert.match((await single('getsysinfo', {}, ['OsVersion'], host)).OsVersion, /^Linux /);
});

test('默认浏览器入口只传递网址，剪贴板文本变化可唤醒等待', async () => {
  let command;
  const host = { runProcess: async (...args) => { command = args; return { exitCode: 0 }; } };
  await single('openurl', { url: 'https://example.org/a b' }, [], host);
  assert.deepEqual(command.slice(0, 2), ['xdg-open', '"https://example.org/a%20b"']);
  await assert.rejects(single('openurl', { url: 'file:///a' }, [], host), /HTTP/);
  const memory = createMemoryHost({ clipboard: 'before' });
  setTimeout(() => memory.writeClipboard('changed'), 10);
  await single('waitclipboardchange', { maxWaitSeconds: 1 }, [], memory);
  assert.equal(memory.readClipboard(), 'changed');
});
