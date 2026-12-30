#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { homedir } from 'node:os';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { createWorkspaceApi, manifestFiles, manifestInput, manifestProgress, manifestRequest, manifestResume,
  parseManifestText, sourceInput, sourceRequest, updatePreview } from './public/workspace-api.js';
import { reviewedUpdate } from './action-manifest.mjs';
import { guid, Problem } from './quicker.mjs';

const help = [
  'Quicker Next · 先启动服务，或用 --server 指定已有服务地址',
  '  quicker-next serve                     启动本机网页和 API 服务',
  '  quicker-next serve --api-only          仅启动动作分享和更新 API，默认使用 5089 端口',
  '  quicker-next login [--username 账号]    输入临时令牌，指定账号时输入密码',
  '  quicker-next whoami | logout',
  '  quicker-next list [关键词] [--type action|subprogram|page|command]',
  '  quicker-next export <键、ID 或完整名称> [--out 文件] [--type 类型]',
  '  quicker-next save <导出文件>            预览 itemData 改动，返回 ticket',
  '  quicker-next apply <ticket> --confirm  确认写回云端',
  '  quicker-next publish <动作> [--out 文件]  准备分享，可编辑标题、说明、更新日志和 isPublic',
  '  quicker-next submit <分享文件> --confirm  提交分享，首次成功后写回绑定',
  '  quicker-next first-share <请求文件>  用 QUICKER_ACCOUNT_TOKEN 预览首次分享或补绑定',
  '    --mode preview|publish|bind  覆盖文件模式，默认 preview。发布和补绑定分开确认。',
  '    写入需 --confirm 及 --plan <预览 SHA-256> 或文件中的 expectedPlan。',
  '  quicker-next update-template <动作ID[=分享ID]> [...] [--out 文件]  读取已有分享，生成批量更新预览请求',
  '  quicker-next compile <源码.json> [--out 文件]  离线编译步骤，不连接账号',
  '  quicker-next update-source <源码.json> [--out 文件]  编译并预览已有分享，导出带修订条件的更新请求',
  '  quicker-next update-manifest <配置> [--clip version.json] [--rai manifest.json] [--out 文件]',
  '    --package 接收 Clip 或 RaiShot 导出的 JSON，可重复。--notes 从文本文件读取本次更新日志',
  '  quicker-next update <更新文件> [--confirm]  用 QUICKER_ACCOUNT_TOKEN 预览或执行 V2 动作更新',
  '    --mode preview|apply|publish  覆盖文件模式，--plan 校验预览',
  '    --progress <新文件>  保存处理记录，--resume <处理记录>  只核对或续发未完成的分享',
  '    续发时先预览，--resume 与 --mode publish 一起使用时必须通过 --plan 提供本次预览的计划。',
  '  quicker-next api <路径> [--body 文件]  调用 /api/ 下的 JSON 接口，写入需 --confirm',
  '  --server 默认 http://127.0.0.1:5088，--out 不覆盖文件，输入文件可用 - 代表标准输入。',
].join('\n');

function originOf(value) {
  const url = new URL(value);
  if (url.origin + '/' !== url.href || url.username || url.password ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw new Error('服务地址须为本机回环地址或 HTTPS 源。');
  }
  return url.origin;
}

async function stdinText() {
  let value = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    value += chunk;
    if (value.length > 8_000_000) throw new Error('输入过大。');
  }
  return value.replace(/^\uFEFF/, '');
}

async function secret(prompt) {
  if (!process.stdin.isTTY) return (await stdinText()).replace(/\r?\n$/, '');
  const rl = createInterface({ input: process.stdin, output: new Writable({ write(_b, _e, done) { done(); } }),
    terminal: true, historySize: 0 });
  process.stderr.write(prompt);
  try { return await rl.question(''); }
  finally { rl.close(); process.stderr.write('\n'); }
}

async function readJson(file, { preserve = false, manifest = false } = {}) {
  if (!file) throw new Error('请指定输入文件。');
  const raw = file === '-' ? await stdinText() : (await readFile(file, 'utf8')).replace(/^\uFEFF/, '');
  try {
    if (manifest) return parseManifestText(raw);
    return JSON.parse(raw, preserve ? (_key, value, context) =>
      typeof value === 'number' ? JSON.rawJSON(context.source) : value : undefined);
  } catch (error) {
    if (error.message === '文件中存在重复字段，请检查原始 JSON。') throw error;
    throw new Error('输入不是有效的 JSON。');
  }
}

async function connect(origin, home) {
  const file = join(home, createHash('sha256').update(origin).digest('hex') + '.json');
  let session;
  try { session = JSON.parse(await readFile(file, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw new Error('无法读取本机会话。'); }
  if (session && (session.origin !== origin || !session.tag || !session.cookie)) throw new Error('本机会话无效。');
  async function forget() {
    if (!session) return;
    await unlink(file).catch((e) => { if (e.code !== 'ENOENT') throw e; });
    session = null;
  }
  async function request(path, body) {
    const login = path === '/api/login';
    if (login && session) throw new Error('已有登录会话，请先执行 logout。');
    if (!login && !session) throw new Error('请先执行 login。');
    const url = new URL(path, origin);
    if (url.origin !== origin || !url.pathname.startsWith('/api/')) throw new Error('接口路径无效。');
    const headers = session ? { Cookie: session.cookie, 'X-Quicker-Session': session.tag } : {};
    if (body !== undefined) Object.assign(headers, { Origin: origin, 'Content-Type': 'application/json' });
    let res;
    try {
      res = await fetch(url, { method: body === undefined ? 'GET' : 'POST',
        headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(90000) });
    } catch {
      throw new Error('无法确认服务响应。请检查服务地址和 npm start，写入后先核对结果。');
    }
    const data = await res.json().catch(() => null);
    if (res.status === 401 || path === '/api/logout' && res.ok) await forget();
    if (!res.ok) throw Object.assign(new Error(data?.error || '请求失败。'), { status: res.status });
    if (!data) throw new Error('服务器没有返回 JSON。');
    if (login) {
      const cookie = res.headers.get('set-cookie')?.split(';')[0];
      const tag = res.headers.get('x-quicker-session');
      if (!cookie || !tag) throw new Error('登录响应缺少会话。');
      session = { origin, cookie, tag };
      await mkdir(home, { recursive: true, mode: 0o700 });
      await writeFile(file, JSON.stringify(session), { mode: 0o600, flag: 'wx' });
      return { user: data.user };
    }
    return data;
  }
  return { api: createWorkspaceApi(request), request, forget };
}

const types = { action: 1, subprogram: 2, command: 3, page: 11 };
function templateTarget(value) {
  const [actionId, sharedActionId, extra] = value.split('=');
  if (!guid(actionId) || (sharedActionId !== undefined && !guid(sharedActionId)) || extra !== undefined) {
    throw new Error('请提供动作 ID，或用 动作ID=分享ID 指定已有分享。');
  }
  return { actionId: guid(actionId), ...(sharedActionId ? { sharedActionId: guid(sharedActionId) } : {}) };
}

function templateResponse(data, targets) {
  const actions = data?.request?.actions;
  if (data?.mode !== 'template' || data.account !== 'untouched' || data.request?.mode !== 'preview'
      || !Array.isArray(actions) || actions.length !== targets.length
      || actions.some((a, i) => a?.actionId !== targets[i].actionId || !guid(a.sharedActionId)
        || (targets[i].sharedActionId && a.sharedActionId !== targets[i].sharedActionId)
        || ![a.expectedRevision, a.expectedShareRevision, a.expectedMetadataVersion].every(Number.isSafeInteger)
        || a.expectedRevision < 0 || a.expectedShareRevision < 1 || a.expectedMetadataVersion < 0)
      || new Set(actions.map((a) => guid(a.sharedActionId))).size !== actions.length) {
    throw new Error('更新模板与请求目标不一致，请检查服务版本。');
  }
  return updatePreview(actions);
}

async function manifestFile(file, options) {
  if (options.rai?.length > 1) throw new Error('--rai 只能指定一个依赖清单。');
  const files = [file, options.notes, ...(options.clip ?? []), ...(options.rai ?? []), ...(options.package ?? [])];
  if (files.filter((f) => f === '-').length > 1) throw new Error('标准输入只能使用一次。');
  const config = await readJson(file, { manifest: true });
  if (!config || typeof config !== 'object' || Array.isArray(config)
      || (config.mode !== undefined && config.mode !== 'manifest')) {
    throw new Error('请提供清单预览配置，不能包含写入模式。');
  }
  if (options.notes !== undefined) {
    if (config.changeLog !== undefined && config.changeLog !== '') throw new Error('配置中已有更新日志，不能同时使用 --notes。');
    config.changeLog = (options.notes === '-' ? await stdinText() : await readFile(options.notes, 'utf8')).trim();
  }
  if (typeof config.changeLog !== 'string' || !config.changeLog.trim() || config.changeLog.length > 2000) {
    throw new Error('请在配置中填写 1 至 2000 字的更新日志，或通过 --notes 提供文本文件。');
  }
  const inputs = [];
  for (const kind of ['clip', 'rai', 'package']) {
    for (const path of options[kind] ?? []) inputs.push({ kind, value: await readJson(path, { manifest: true }) });
  }
  return manifestFiles(config, inputs);
}

function isManifestUpdate(request) {
  // 与服务端生成 checkpoint 的条件一致，包括 Clip 的最低启动器版本。
  try { reviewedUpdate(request); return true; }
  catch (error) {
    if (error instanceof Problem) return false;
    throw error;
  }
}

function resumeInput(input, { progress, originalPlan } = {}) {
  // 原模板可能没有内嵌计划。只还原第一次提交的摘要，本次续发的 --plan 另行校验。
  const request = { ...input, mode: 'preview', expectedPlan: originalPlan ?? input?.expectedPlan };
  // 与服务端记录批次时统一按预览核对。新清单不能通过移除摘要降级到普通动作续发。
  if (originalPlan !== undefined || progress?.checkpoint !== undefined || progress?.publishedChecks !== undefined
      || (request.expectedPlan && isManifestUpdate(request))) {
    if ((originalPlan !== undefined && input?.expectedPlan !== undefined)
        || ![undefined, 'preview', 'apply', 'publish'].includes(input?.mode)) {
      throw new Error('处理记录与原更新文件不匹配。');
    }
    return { mode: 'preview', resume: manifestResume(request, progress) };
  }
  const { recovery, published, pendingShare, revisions } = progress ?? {};
  if (recovery?.mode !== 'preview' || !Array.isArray(recovery.actions) || !recovery.actions.length
      || !Array.isArray(input?.actions) || !Array.isArray(published) || !['saved', 'unchanged'].includes(progress.account)) {
    throw new Error('续发需要原更新文件和未完成的发布回执。');
  }
  // 旧版二次中断只记录上次续发的批次。按当时读取的动作修订核对完整后缀，不能跳过或重排。
  const count = published.length + recovery.actions.length;
  const suffix = input.actions.slice(-count);
  const unique = (key) => {
    const values = new Set(input.actions.map((a) => guid(a?.[key])));
    return !values.has(null) && values.size === input.actions.length;
  };
  if (input.actions.length > 20 || !unique('actionId') || !unique('sharedActionId') || suffix.length !== count
      || Object.keys(revisions ?? {}).filter((key) => key.startsWith('1:')).length !== count
      || suffix.some((a) => !Number.isSafeInteger(revisions['1:' + guid(a?.actionId)]))
      || published.some((row, i) => row?.id !== guid(suffix[i].sharedActionId)
        || !Number.isSafeInteger(row.revision) || row.revision < 1 || row.url !== 'https://getquicker.net/Sharedaction?code=' + row.id)
      || (pendingShare !== undefined && pendingShare !== recovery.actions[0]?.sharedActionId)) {
    throw new Error('续发目标与原更新文件不匹配。');
  }
  const actions = recovery.actions.map((row, i) => {
    const { actionId, sharedActionId, expectedRevision, expectedShareRevision,
      expectedMetadataVersion, expectedArtifactHash } = row ?? {};
    const original = suffix[published.length + i];
    if (guid(original?.actionId) !== actionId || guid(original?.sharedActionId) !== sharedActionId
        || revisions['1:' + actionId] !== expectedRevision
        || ![expectedRevision, expectedShareRevision, expectedMetadataVersion].every(Number.isSafeInteger)
        || !/^[0-9a-f]{64}$/.test(expectedArtifactHash)) throw new Error('续发目标与原更新文件不匹配。');
    return { actionId, sharedActionId, expectedRevision, expectedShareRevision, expectedMetadataVersion, expectedArtifactHash };
  });
  return { actions, mode: 'preview', changeLog: input.changeLog };
}

function accountToken(env) {
  const token = env.QUICKER_ACCOUNT_TOKEN;
  if (!token || /[\s,]/.test(token)) throw new Error('请设置 QUICKER_ACCOUNT_TOKEN 账号访问令牌。');
  return token;
}

function postAction(origin, route, token, input) {
  return fetch(origin + '/api/v1/actions/' + route, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
}

const validPlan = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

async function firstShare(origin, env, file, options) {
  const input = await readJson(file, { manifest: true });
  if (!input || Array.isArray(input) || typeof input !== 'object' || !guid(input.actionId)
      || (input.sharedActionId !== undefined && !guid(input.sharedActionId))) {
    throw new Error('请提供有效的动作 ID 和可选的分享 ID。');
  }
  const mode = options.mode ?? (input.mode === undefined ? 'preview' : input.mode);
  if (!['preview', 'publish', 'bind'].includes(mode)) throw new Error('首次分享仅支持 preview、publish 或 bind。');
  if (mode === 'publish' && input.sharedActionId !== undefined) {
    throw new Error('不能指定分享 ID 首发。已有分享请先预览，再用 bind 补绑定。');
  }
  if (mode === 'bind' && !input.sharedActionId) throw new Error('补绑需要原预览的 sharedActionId。');
  if (options.plan !== undefined && input.expectedPlan !== undefined && input.expectedPlan !== options.plan) {
    throw new Error('--plan 与请求文件中的计划不一致，请重新预览。');
  }
  const writing = mode !== 'preview';
  const expectedPlan = options.plan ?? input.expectedPlan;
  if ((writing || expectedPlan !== undefined) && !validPlan(expectedPlan)) {
    throw new Error('请先预览，用 --plan 或 expectedPlan 提供 64 位小写十六进制摘要。');
  }
  if (writing && !options.confirm) throw new Error('请核对预览后添加 --confirm。');
  const token = accountToken(env);
  const uncertain = '结果未确认，请用原动作和上次预览的分享 ID 重新预览核对，勿重复首发。';
  let response, data;
  try {
    response = await postAction(origin, 'first-share', token, { ...input, mode, expectedPlan });
    data = parseManifestText(await response.text());
  } catch {
    throw new Error(writing ? uncertain : '无法读取首次分享预览，请检查服务地址和版本。');
  }
  if (!response.ok) {
    const message = typeof data?.error === 'string' ? data.error.replaceAll(token, '***') : '首次分享请求失败。';
    throw Object.assign(new Error(writing && response.status >= 500 ? uncertain : message), { status: response.status });
  }
  // 代理若把请求凭据原样附在成功回执上，不能将它们带进标准输出。
  const serialized = JSON.stringify(data);
  if (serialized.includes(JSON.stringify(token)) || serialized.includes(JSON.stringify('Bearer ' + token))
      || data?.error !== undefined || data?.mode !== mode || data.actionId !== guid(input.actionId)
      || !guid(data.sharedActionId) || (data.isPublic !== undefined && data.isPublic !== input.isPublic)
      || (input.sharedActionId && (data.sharedActionId !== guid(input.sharedActionId) || data.operation === 'publish'))
      || !validPlan(data.plan) || !Number.isSafeInteger(data.catalogRevision) || data.catalogRevision < 0
      || !['publish', 'bind', 'bound'].includes(data.operation)
      || (writing && (data.operation !== mode || data.plan !== expectedPlan
        || !['saved', 'bound', 'unconfirmed'].includes(data.binding)
        || !Number.isSafeInteger(data.revision) || data.revision < 1
        || data.url !== 'https://getquicker.net/Sharedaction?code=' + data.sharedActionId))) {
    throw new Error(writing ? uncertain : '首次分享预览与请求不匹配，请检查服务版本。');
  }
  if (writing && data.binding === 'unconfirmed') {
    const { actionId, sharedActionId, revision, url, binding } = data;
    throw Object.assign(new Error('分享可能已生效，绑定' + uncertain), {
      firstShare: { actionId, sharedActionId, revision, url, binding },
    });
  }
  return data;
}

async function sendUpdate(origin, token, input, output, originalPlan) {
  // 发起写请求前独占新文件，避免操作成功后才发现会覆盖上次记录。
  const file = output === undefined ? null : await open(output, 'wx', 0o600);
  try {
    // 请求或进程中断时保留明确的未确认状态，不用空文件暗示可以重试。
    if (file) await file.write('{"status":"unconfirmed"}\n', 0, 'utf8');
    const response = await postAction(origin, 'update', token, input);
    const data = await response.json();
    const record = response.ok ? data : data.progress;
    // 标准清单和兼容记录仍用原格式。模板续发只在外层附初始计划，不保存请求正文或日志。
    const report = record && { progress: manifestProgress(record) };
    if (record?.checkpoint && typeof originalPlan === 'string' && /^[0-9a-f]{64}$/.test(originalPlan)) {
      report.originalPlan = originalPlan;
    }
    if (file && record) {
      try {
        const json = JSON.stringify(report, null, 2) + '\n';
        await file.truncate(0);
        await file.writeFile(json);
      }
      catch { throw Object.assign(new Error('处理记录写入失败，请先核对下方进度。'), report); }
    }
    if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status }, report);
    return data;
  } finally {
    await file?.close();
  }
}

export async function runCli(args, env = process.env) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, tokens: true, options: {
    server: { type: 'string' }, username: { type: 'string' }, out: { type: 'string' }, type: { type: 'string' },
    body: { type: 'string' }, confirm: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    'api-only': { type: 'boolean' }, notes: { type: 'string' },
    clip: { type: 'string', multiple: true }, rai: { type: 'string', multiple: true }, package: { type: 'string', multiple: true },
    mode: { type: 'string' }, plan: { type: 'string' }, resume: { type: 'string' }, progress: { type: 'string' },
  } });
  const [cmd, arg] = positionals;
  if (!cmd || values.help || cmd === 'help') return help;
  if (cmd === 'serve' && positionals.length === 1 && Object.keys(values).every((v) => v === 'api-only')) {
    const { startWorkspaceServer } = await import('./server.mjs');
    await startWorkspaceServer({ apiOnly: values['api-only'] });
    return;
  }
  if (values['api-only']) throw new Error('--api-only 仅适用于 serve。');
  if (cmd === 'first-share') {
    const options = tokens.filter((token) => token.kind === 'option').map((token) => token.name);
    if (!arg || positionals.length !== 2 || new Set(options).size !== options.length
        || options.some((name) => !['server', 'mode', 'plan', 'confirm'].includes(name))) {
      throw new Error('first-share 只接受一个请求文件和不重复的 --server、--mode、--plan、--confirm。');
    }
    const origin = originOf(values.server ?? env.QUICKER_NEXT_SERVER ?? 'http://127.0.0.1:5088');
    return firstShare(origin, env, arg, values);
  }
  if (cmd !== 'update' && ['mode', 'plan', 'resume', 'progress'].some((name) => values[name] !== undefined)) {
    throw new Error('--mode 和 --plan 仅适用于 update 或 first-share，--progress 和 --resume 仅适用于 update。');
  }
  if (cmd === 'compile' || cmd === 'update-source') {
    const allowed = cmd === 'compile' ? ['out'] : ['out', 'server'];
    if (!arg || positionals.length !== 2 || Object.keys(values).some((key) => !allowed.includes(key))) {
      throw new Error('源码编译只接受一个 JSON 文件与 --out，在线预览可指定 --server。');
    }
    const source = sourceInput(await readJson(arg, { manifest: true }));
    let preview;
    if (cmd === 'compile') {
      const { compileSource } = await import('./action-source.mjs');
      preview = compileSource(source);
    } else {
      const server = originOf(values.server ?? env.QUICKER_NEXT_SERVER ?? 'http://127.0.0.1:5088');
      preview = await sendUpdate(server, accountToken(env), source);
      preview.request = sourceRequest(preview, source);
    }
    if (!values.out) return preview;
    const { request, ...report } = preview;
    return { ...report, ...await output(request) };
  }
  const template = cmd === 'update-template';
  const manifest = cmd === 'update-manifest';
  const packages = ['clip', 'rai', 'package', 'notes'];
  if (manifest && Object.keys(values).some((k) => !['out', 'server', ...packages].includes(k))) {
    throw new Error('清单预览只接受配置、--clip、--rai、--package、--notes、--server 和 --out。');
  }
  if (!manifest && packages.some((k) => values[k] !== undefined)) {
    throw new Error('--clip、--rai、--package 和 --notes 仅适用于 update-manifest。');
  }
  if (template && (!arg || positionals.length > 21 || Object.keys(values).some((k) => !['out', 'server'].includes(k)))) {
    throw new Error('update-template 只接受 1 至 20 个动作 ID、--server 和 --out。');
  }
  if ((!template && positionals.length > 2)
      || !['login','logout','whoami','list','export','save','apply','publish','submit','api','update','update-template','update-manifest'].includes(cmd)
      || (['login','logout','whoami'].includes(cmd) && arg) || (!arg && !['login','logout','whoami','list'].includes(cmd))) {
    throw new Error('命令或参数无效，执行 --help 查看用法。');
  }
  if (values.type && !Object.hasOwn(types, values.type)) throw new Error('资源类型无效。');
  if (values.out && !['list', 'export', 'publish', 'update-template', 'update-manifest'].includes(cmd)) throw new Error('此命令不支持 --out。');
  const origin = originOf(values.server ?? env.QUICKER_NEXT_SERVER ?? 'http://127.0.0.1:5088');
  async function output(value) {
    if (!values.out) return value;
    await writeFile(values.out, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return { file: values.out };
  }
  if (cmd === 'update' || template || manifest) {
    let input = template ? { mode: 'template', actions: positionals.slice(1).map(templateTarget) }
      : manifest ? await manifestFile(arg, values) : await readJson(arg, { manifest: true });
    let originalPlan;
    if (values.resume !== undefined) {
      if (values.mode !== undefined && !['preview', 'publish'].includes(values.mode)) throw new Error('续发仅支持预览和发布。');
      const report = await readJson(values.resume, { manifest: true });
      input = resumeInput(input, report ?? {});
      originalPlan = report?.originalPlan;
      if (values.mode === 'publish' && !/^[0-9a-f]{64}$/.test(values.plan ?? '')) {
        throw new Error('续发请先预览，再用 --plan 提供本次预览的计划。');
      }
    } else if (input?.expectedPlan === undefined) originalPlan = values.plan;
    if (values.mode !== undefined) input.mode = values.mode;
    if (values.plan !== undefined) {
      // 首次写入须能用原文件恢复。预览可试用新计划，续发则核对剩余批次的计划。
      if (values.resume === undefined && ['apply', 'publish'].includes(input?.mode)
          && input.expectedPlan !== undefined && input.expectedPlan !== values.plan
          && isManifestUpdate({ ...input, mode: 'preview', expectedPlan: values.plan })) {
        throw new Error('--plan 与更新文件中的计划不一致，请先更新文件并重新预览。');
      }
      input.expectedPlan = values.plan;
    }
    if (input?.mode === 'manifest') input = manifestInput(input);
    if (values.progress !== undefined && (!['apply', 'publish'].includes(input?.mode) || !values.progress || values.progress === '-')) {
      throw new Error('--progress 仅用于保存或发布，请指定新的处理记录文件。');
    }
    if (!['preview', 'template', 'manifest', 'compile'].includes(input?.mode ?? 'preview')) confirm();
    const data = await sendUpdate(origin, accountToken(env), input, values.progress, originalPlan);
    if (template) return output(templateResponse(data, input.actions));
    if (manifest) return output(manifestRequest(data, input));
    return data;
  }
  const home = env.QUICKER_NEXT_HOME ?? join(homedir(), '.quicker-next');
  const { api, request, forget } = await connect(origin, home);
  function confirm() { if (!values.confirm) throw new Error('请核对预览后添加 --confirm。'); }
  async function execute() {
    switch (cmd) {
      case 'login': {
        const cred = values.username ? { username: values.username, password: await secret('密码：') }
          : { token: await secret('临时登录令牌：') };
        return api.login(cred);
      }
      case 'logout':
        try { await api.logout(); } finally { await forget(); }
        return { signedOut: true };
      case 'whoami': return { user: (await api.session()).user };
      case 'api': {
        if (!/^\/api\/[a-zA-Z0-9/-]+(?:\?[^#]*)?$/.test(arg) || /^\/api\/(?:login|logout)(?:\?|$)/.test(arg)) {
          throw new Error('使用 /api/ 下的资源接口，登录和退出请用专用命令。');
        }
        const path = arg.split('?')[0];
        const readOnly = path.endsWith('/prepare') || ['/api/catalog/refresh',
          '/api/publish/manifest/compile', '/api/publish/manifest/review', '/api/publish/manifest/resume', '/api/publish/manifest/status',
          '/api/publish/manifest/recheck'].includes(path);
        if (values.body && !readOnly) confirm();
        return request(arg, values.body ? await readJson(values.body, { manifest: path.startsWith('/api/publish/manifest/') }) : undefined);
      }
      case 'save': {
        const data = await readJson(arg, { preserve: true });
        if (data?.schema !== 'quicker-next.program.v1' || !data.key || !data.etag || !data.itemData) {
          throw new Error('请使用 export 生成的文档，只编辑 itemData。');
        }
        return api.previewSave(data, JSON.stringify(data.itemData));
      }
      case 'apply': {
        confirm();
        const { entry } = await api.save(arg);
        return { entry };
      }
      case 'submit': {
        confirm();
        const draft = await readJson(arg);
        if (!draft?.draftId || typeof draft.isPublic !== 'boolean') throw new Error('无效的分享文件。');
        return api.release(draft.draftId, draft);
      }
    }
    let { items } = await api.refresh();
    if (values.type) items = items.filter((item) => item.type === types[values.type]);
    if (cmd === 'list') {
      const term = (arg ?? '').toLowerCase();
      return items.filter((item) => [item.title,item.key].some((s) => s.toLowerCase().includes(term)))
        .map(({ key, title, revision, etag, type }) => ({ key, title, revision, etag, type }));
    }
    if (cmd === 'publish') items = items.filter((item) => item.type === 1);
    const exact = items.filter((item) => item.key === arg || item.id === arg.toLowerCase());
    const matches = exact.length ? exact : items.filter((item) => item.title === arg);
    if (matches.length !== 1) throw new Error(matches.length ? '存在重名，请使用 list 返回的键。' : '未找到资源。');
    const [item] = matches;
    if (cmd === 'publish') {
      const draft = await api.previewRelease(item);
      return { ...draft, changeLog: '', ...(draft.dependencies?.length ? { includeDependencies: false } : {}) };
    }
    const { content, truncated } = await api.item(item);
    if (truncated) throw new Error('正文超出读取上限，未导出。');
    return { schema: 'quicker-next.program.v1', key: item.key, etag: item.etag, revision: item.revision,
      itemData: JSON.parse(content, (_k, v, ctx) => typeof v === 'number' ? JSON.rawJSON(ctx.source) : v) };
  }
  return output(await execute());
}

if (import.meta.main ?? (process.argv[1] && process.argv[1] !== '-' && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)) {
  runCli(process.argv.slice(2)).then((result) => {
    if (result !== undefined) console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
  }).catch((error) => {
    const message = error.code?.startsWith('ERR_PARSE_ARGS') ? '参数无效，请执行 --help。' : error.message;
    console.error(JSON.stringify({ error: message, status: error.status, progress: error.progress,
      originalPlan: error.originalPlan, firstShare: error.firstShare }));
    process.exitCode = 1;
  });
}
