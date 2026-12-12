#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { homedir } from 'node:os';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { createWorkspaceApi } from './public/workspace-api.js';

const help = [
  'Quicker Next · 先启动服务，或用 --server 指定已有服务地址',
  '  quicker-next serve                     启动本机网页和 API 服务',
  '  quicker-next serve --api-only          仅启动动作更新 API，默认使用 5089 端口',
  '  quicker-next login [--username 账号]    输入临时令牌，指定账号时输入密码',
  '  quicker-next whoami | logout',
  '  quicker-next list [关键词] [--type action|subprogram|page|command]',
  '  quicker-next export <键、ID 或完整名称> [--out 文件] [--type 类型]',
  '  quicker-next save <导出文件>            预览 itemData 改动，返回 ticket',
  '  quicker-next apply <ticket> --confirm  确认写回云端',
  '  quicker-next publish <动作> [--out 文件]  准备分享，可编辑标题、说明、更新日志和 isPublic',
  '  quicker-next submit <分享文件> --confirm  提交分享',
  '  quicker-next update <更新文件> [--confirm]  用 QUICKER_ACCOUNT_TOKEN 预览或执行 V2 动作更新',
  '    --mode preview|apply|publish  覆盖文件模式，--plan 校验预览，--resume <错误文件> 仅续发未完成的分享',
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

async function readJson(file, preserve = false) {
  if (!file) throw new Error('请指定输入文件。');
  const raw = file === '-' ? await stdinText() : (await readFile(file, 'utf8')).replace(/^\uFEFF/, '');
  try {
    return JSON.parse(raw, preserve ? (_key, value, context) =>
      typeof value === 'number' ? JSON.rawJSON(context.source) : value : undefined);
  } catch { throw new Error('输入不是有效的 JSON。'); }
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
export async function runCli(args, env = process.env) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    server: { type: 'string' }, username: { type: 'string' }, out: { type: 'string' }, type: { type: 'string' },
    body: { type: 'string' }, confirm: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    'api-only': { type: 'boolean' },
    mode: { type: 'string' }, plan: { type: 'string' }, resume: { type: 'string' },
  } });
  const [cmd, arg] = positionals;
  if (!cmd || values.help || cmd === 'help') return help;
  if (cmd === 'serve' && positionals.length === 1 && Object.keys(values).every((v) => v === 'api-only')) {
    const { startWorkspaceServer } = await import('./server.mjs');
    await startWorkspaceServer({ apiOnly: values['api-only'] });
    return;
  }
  if (values['api-only']) throw new Error('--api-only 仅适用于 serve。');
  if (cmd !== 'update' && ['mode', 'plan', 'resume'].some((name) => values[name] !== undefined)) {
    throw new Error('--mode、--plan 和 --resume 仅适用于 update。');
  }
  if (positionals.length > 2 || !['login','logout','whoami','list','export','save','apply','publish','submit','api','update'].includes(cmd)
      || (['login','logout','whoami'].includes(cmd) && arg) || (!arg && !['login','logout','whoami','list'].includes(cmd))) {
    throw new Error('命令或参数无效，执行 --help 查看用法。');
  }
  if (values.type && !Object.hasOwn(types, values.type)) throw new Error('资源类型无效。');
  if (values.out && !['list', 'export', 'publish'].includes(cmd)) throw new Error('此命令不支持 --out。');
  const origin = originOf(values.server ?? env.QUICKER_NEXT_SERVER ?? 'http://127.0.0.1:5088');
  if (cmd === 'update') {
    let input = await readJson(arg);
    if (values.resume !== undefined) {
      const recovery = (await readJson(values.resume))?.progress?.recovery;
      if (recovery?.mode !== 'preview' || !Array.isArray(recovery.actions) || !recovery.actions.length
          || !Array.isArray(input?.actions) || values.mode === 'apply') throw new Error('续发需要原更新文件和未完成的发布回执。');
      const actions = recovery.actions.map(({ actionId, sharedActionId, expectedRevision, expectedShareRevision,
        expectedMetadataVersion, expectedArtifactHash }) => {
        if (!input.actions.some((a) => a.actionId?.toLowerCase() === actionId && a.sharedActionId?.toLowerCase() === sharedActionId)
            || ![expectedRevision, expectedShareRevision, expectedMetadataVersion].every(Number.isSafeInteger)
            || !/^[0-9a-f]{64}$/.test(expectedArtifactHash)) throw new Error('续发目标与原更新文件不匹配。');
        return { actionId, sharedActionId, expectedRevision, expectedShareRevision, expectedMetadataVersion, expectedArtifactHash };
      });
      input = { actions, mode: 'preview', changeLog: input.changeLog };
    }
    if (values.mode !== undefined) input.mode = values.mode;
    if (values.plan !== undefined) input.expectedPlan = values.plan;
    if ((input?.mode ?? 'preview') !== 'preview') confirm();
    const token = env.QUICKER_ACCOUNT_TOKEN;
    if (!token || /[\s,]/.test(token)) throw new Error('请设置 QUICKER_ACCOUNT_TOKEN 账号访问令牌。');
    const response = await fetch(origin + '/api/v1/actions/update', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status, progress: data.progress });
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
        if (values.body && !path.endsWith('/prepare') && path !== '/api/catalog/refresh') confirm();
        return request(arg, values.body ? await readJson(values.body) : undefined);
      }
      case 'save': {
        const data = await readJson(arg, true);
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
  const output = await execute();
  if (!values.out) return output;
  await writeFile(values.out, JSON.stringify(output, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return { file: values.out };
}

if (import.meta.main ?? (process.argv[1] && process.argv[1] !== '-' && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)) {
  runCli(process.argv.slice(2)).then((result) => {
    if (result !== undefined) console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
  }).catch((error) => {
    const message = error.code?.startsWith('ERR_PARSE_ARGS') ? '参数无效，请执行 --help。' : error.message;
    console.error(JSON.stringify({ error: message, status: error.status, progress: error.progress }));
    process.exitCode = 1;
  });
}
