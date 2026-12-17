import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCli } from '../cli.mjs';

const actionId = '11111111-1111-4111-8111-111111111111';
const sharedActionId = '22222222-2222-4222-8222-222222222222';
const request = { actionId, isPublic: false };
const plan = 'a'.repeat(64);
const url = 'https://getquicker.net/Sharedaction?code=' + sharedActionId;
const token = 'test-first-share-token';

function receipt({ mode, sharedActionId: explicit }) {
  return { mode, operation: mode === 'preview' ? (explicit ? 'bind' : 'publish') : mode,
    actionId, sharedActionId, plan, catalogRevision: 4,
    ...(mode !== 'preview' && { binding: 'saved', revision: 1, url }) };
}

async function fixture(t, respond = (res, input) => res.end(JSON.stringify(receipt(input)))) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    calls.push({ path: req.url, method: req.method, headers: req.headers, input });
    res.setHeader('Content-Type', 'application/json');
    respond(res, input);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const dir = await mkdtemp(join(tmpdir(), 'quicker-next-first-share-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const env = { QUICKER_NEXT_HOME: dir, QUICKER_NEXT_SERVER: origin, QUICKER_ACCOUNT_TOKEN: token };
  async function run(input, args = [], overrides = {}) {
    const file = join(dir, 'request.json');
    await writeFile(file, typeof input === 'string' ? input : JSON.stringify(input));
    return runCli(['first-share', file, ...args], { ...env, ...overrides });
  }
  return { calls, run, origin, env };
}

test('首次分享默认只预览，指定发布计划后仅发送一次确认请求', async (t) => {
  const { calls, run, origin } = await fixture(t);
  const input = { ...request, title: '离线样例', description: '仅核对请求', includeDependencies: true };
  const preview = await run('\uFEFF' + JSON.stringify(input), ['--server', origin], { QUICKER_NEXT_SERVER: 'invalid' });
  assert.equal(preview.operation, 'publish');
  assert.equal(preview.sharedActionId, sharedActionId);
  const result = await run(input, ['--mode', 'publish', '--plan', preview.plan, '--confirm']);
  assert.equal(result.url, url);
  assert.equal(result.binding, 'saved');
  assert.deepEqual(calls.map(c => c.input), [
    { ...input, mode: 'preview' }, { ...input, mode: 'publish', expectedPlan: plan },
  ]);
  for (const call of calls) {
    assert.equal(call.path, '/api/v1/actions/first-share');
    assert.equal(call.method, 'POST');
    assert.equal(call.headers.authorization, 'Bearer ' + token);
    assert.equal(call.headers['content-type'], 'application/json');
    assert.equal(call.headers.cookie, undefined);
  }
});

test('补绑定保留已有分享 ID，命令行可将文件写入模式改成只读预览', async (t) => {
  const { calls, run } = await fixture(t);
  const input = { ...request, sharedActionId, mode: 'bind' };
  const preview = await run(input, ['--mode', 'preview']);
  assert.equal(preview.operation, 'bind');
  const pending = { ...input, expectedPlan: preview.plan };
  const result = await run(pending, ['--confirm']);
  assert.deepEqual(result, receipt(pending));
  assert.deepEqual(calls.map(c => c.input), [{ ...input, mode: 'preview' }, pending]);
});

test('已绑定的预览只报告当前状态', async (t) => {
  const { calls, run } = await fixture(t, (res, input) =>
    res.end(JSON.stringify({ ...receipt(input), operation: 'bound', revision: 2, url })));
  assert.equal((await run({ ...request, sharedActionId })).operation, 'bound');
  assert.equal(calls.length, 1);
});

test('已有分享的预览不能提示首发，也不允许回显账号凭据', async (t) => {
  let change;
  const { calls, run } = await fixture(t, (res, input) =>
    res.end(JSON.stringify({ ...receipt(input), ...change })));
  const invalid = [{ operation: 'publish' }, { sharedActionId: actionId }, { isPublic: true },
    { debug: { authorization: 'Bearer ' + token } }, { credential: token }];
  for (change of invalid) await assert.rejects(run({ ...request, sharedActionId }), /预览与请求不匹配/);
  assert.equal(calls.length, invalid.length);
});

test('已有批量更新仍发送到独立 update 路径', async (t) => {
  const { calls, env } = await fixture(t, res => res.end('{"account":"untouched"}'));
  const file = join(env.QUICKER_NEXT_HOME, 'update.json');
  const input = { actions: [{ actionId, sharedActionId }] };
  await writeFile(file, JSON.stringify(input));
  assert.equal((await runCli(['update', file, '--mode', 'preview'], env)).account, 'untouched');
  assert.deepEqual(calls.map(c => c.path), ['/api/v1/actions/update']);
  assert.deepEqual(calls[0].input, { ...input, mode: 'preview' });
  assert.equal(calls[0].headers.authorization, 'Bearer ' + token);
});

test('缺少确认、计划冲突、指定分享 ID 首发、更新参数混用和重复键均在发请求前拒绝', async (t) => {
  const { calls, run, origin } = await fixture(t);
  for (const mode of ['publish', 'bind']) {
    const input = { ...request, mode, ...(mode === 'bind' ? { sharedActionId } : {}) };
    await assert.rejects(run(input, ['--confirm']), /--plan/);
    await assert.rejects(run({ ...input, expectedPlan: plan }), /--confirm/);
    await assert.rejects(run(input, ['--confirm', '--plan', plan.slice(1)]), /--plan/);
    await assert.rejects(run({ ...input, expectedPlan: plan }, ['--confirm', '--plan', 'b'.repeat(64)]), /不一致/);
  }
  await assert.rejects(run(request, ['--mode', 'bind', '--plan', plan, '--confirm']), /sharedActionId/);
  await assert.rejects(run({ ...request, sharedActionId }, ['--mode', 'publish', '--plan', plan, '--confirm']), /补绑定/);
  for (const args of [['--resume', 'old.json'], ['--progress', 'new.json'], ['--package', 'package.json'],
    ['--mode', 'apply'], ['--mode', 'preview', '--mode', 'publish'], ['--confirm', '--confirm'], ['extra']]) {
    await assert.rejects(run(request, args), /first-share|首次分享/);
  }
  await assert.rejects(run({ ...request, sharedActionId: 'invalid' }), /分享 ID/);
  await assert.rejects(run('{"mode":"publish","mo\\u0064e":"preview"}'), /重复字段/);
  await assert.rejects(run('{'), /有效的 JSON/);
  await assert.rejects(run(request, ['--server', origin + '/path']), /HTTPS/);
  await assert.rejects(run(request, ['--server', origin.replace('://', '://user@')]), /HTTPS/);
  for (const value of ['', 'invalid token', 'invalid,token']) {
    await assert.rejects(run(request, [], { QUICKER_ACCOUNT_TOKEN: value }), /QUICKER_ACCOUNT_TOKEN/);
  }
  assert.equal(calls.length, 0);
});

test('绑定未确认返回非零状态和可供核查的原分享信息，既不重发也不自动绑定', async (t) => {
  const { calls, env } = await fixture(t, (res, input) =>
    res.end(JSON.stringify({ ...receipt(input), binding: 'unconfirmed', title: '不写入错误输出' })));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../cli.mjs', import.meta.url)),
    'first-share', '-', '--mode', 'publish', '--plan', plan, '--confirm'], { env, windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', s => { stdout += s; });
  child.stderr.setEncoding('utf8').on('data', s => { stderr += s; });
  child.stdin.end(JSON.stringify(request));
  const [code] = await once(child, 'close');
  assert.equal(code, 1);
  assert.equal(stdout, '');
  const failure = JSON.parse(stderr);
  assert.match(failure.error, /分享 ID.*重新预览.*勿重复首发/);
  assert.deepEqual(failure.firstShare, { actionId, sharedActionId, revision: 1, url, binding: 'unconfirmed' });
  assert.doesNotMatch(stderr, /不写入错误输出|test-first-share-token/);
  assert.equal(calls.length, 1);
});

test('错误状态、丢失回执、重定向和冲突字段均不会触发再次提交', async (t) => {
  let handler;
  const { calls, run } = await fixture(t, (res, input) => handler(res, input));
  const input = { ...request, mode: 'bind', sharedActionId, expectedPlan: plan };
  const submit = () => run(input, ['--confirm']);
  handler = res => res.writeHead(409).end(JSON.stringify({ error: '计划已过期 ' + token }));
  await assert.rejects(submit(), { status: 409, message: '计划已过期 ***' });
  const failures = [
    res => res.destroy(),
    res => res.writeHead(307, { Location: '/forbidden' }).end(),
    res => res.writeHead(502).end(JSON.stringify({ error: 'upstream' })),
    res => res.end('{"truncated"'),
    res => res.end('{"mode":"bind","mode":"bind"}'),
    ...[{ actionId: sharedActionId }, { sharedActionId: actionId }, { mode: 'publish' }, { operation: 'publish' },
      { plan: 'b'.repeat(64) }, { catalogRevision: null }, { binding: undefined }, { revision: 0 }, { url: 'invalid' }]
      .map(change => res => res.end(JSON.stringify({ ...receipt(input), ...change }))),
  ];
  for (handler of failures) await assert.rejects(submit(), /未确认.*勿重复首发/);
  assert.equal(calls.length, failures.length + 1);
});
