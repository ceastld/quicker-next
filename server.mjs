import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { cacheClient, catalogResponse, outdated, refresh, requireItem } from './cache.mjs';
import { sessionStore } from './sessions.mjs';
import { openVault } from './vault.mjs';
import { pathToFileURL } from 'node:url';
import { createQuickerClient, guid, Problem, SyncStopped, text } from './quicker.mjs';
import { preparePublish, publish } from './publishing.mjs';
import { loadScenes, managementView } from './scenes.mjs';
import { panelCommand } from './panel-service.mjs';
import { pageCommand } from './page-service.mjs';
import { actionCommand } from './action-service.mjs';
import { programCommand } from './program-service.mjs';
import { updateActions } from './action-update.mjs';
import { bindRelease, firstShare } from './first-share.mjs';
import { manifestCommand } from './manifest-session.mjs';
import { parseManifestText } from './public/workspace-api.js';
import { openAgentAccounts } from './agent-accounts.mjs';
import { relayPingStream } from './pingstream.mjs';
import { mcpStore, openMcpStore } from './mcp-store.mjs';
import { mcpHandler } from './mcp.mjs';
import { mcpAccounts } from './mcp-accounts.mjs';
import { relayCustomModel } from './custom-model-relay.mjs';
import { openFeedbackService } from './feedback-service.mjs';
import { feedbackHtml, feedbackCss } from './feedback-page.mjs';

const gzipAsync = promisify(gzip);
const assets = new Map([
  ['/feedback.js', ['feedback.js', 'text/javascript; charset=utf-8']],
  ['/assets.js', ['assets.js', 'text/javascript; charset=utf-8']],
  ['/mcp.css', ['mcp.css', 'text/css; charset=utf-8']],
  ['/workspace-api.js', ['workspace-api.js', 'text/javascript; charset=utf-8']],
  ['/release.js', ['release.js', 'text/javascript; charset=utf-8']],
  ['/manifest.js', ['manifest.js', 'text/javascript; charset=utf-8']],
  ['/manifest.css', ['manifest.css', 'text/css; charset=utf-8']],
  ['/release.css', ['release.css', 'text/css; charset=utf-8']],
  ['/i18n.js', ['i18n.js', 'text/javascript; charset=utf-8']],
  ['/alinko.js', ['alinko.js', 'text/javascript; charset=utf-8']],
  ['/alinko.css', ['alinko.css', 'text/css; charset=utf-8']],
  ['/alinko-callback.js', ['alinko-callback.js', 'text/javascript; charset=utf-8']],
  ['/agent.js', ['agent.js', 'text/javascript; charset=utf-8']],
  ['/agent-home.js', ['agent-home.js', 'text/javascript; charset=utf-8']],
  ['/agent-intent.js', ['agent-intent.js', 'text/javascript; charset=utf-8']],
  ['/agent-symbols.js', ['agent-symbols.js', 'text/javascript; charset=utf-8']],
  ['/agent-mentions.js', ['agent-mentions.js', 'text/javascript; charset=utf-8']],
  ['/agent-completion.js', ['agent-completion.js', 'text/javascript; charset=utf-8']],
  ['/program-api.js', ['program-api.js', 'text/javascript; charset=utf-8']],
  ['/program-save.js', ['program-save.js', 'text/javascript; charset=utf-8']],
  ['/program-save.css', ['program-save.css', 'text/css; charset=utf-8']],
  ['/step-target.js', ['step-target.js', 'text/javascript; charset=utf-8']],
  ['/module-search.js', ['module-search.js', 'text/javascript; charset=utf-8']],
  ['/agent-home.css', ['agent-home.css', 'text/css; charset=utf-8']],
  ['/agent-picker.js', ['agent-picker.js', 'text/javascript; charset=utf-8']],
  ['/agent-picker.css', ['agent-picker.css', 'text/css; charset=utf-8']],
  ['/agent-worker.js', ['agent-worker.js', 'text/javascript; charset=utf-8']],
  ['/agent-plan.js', ['agent-plan.js', 'text/javascript; charset=utf-8']],
  ['/agent-contract.js', ['agent-contract.js', 'text/javascript; charset=utf-8']],
  ['/agent-preview.js', ['agent-preview.js', 'text/javascript; charset=utf-8']],
  ['/agent-preview.css', ['agent-preview.css', 'text/css; charset=utf-8']],
  ['/agent-live.js', ['agent-live.js', 'text/javascript; charset=utf-8']],
  ['/agent-live.css', ['agent-live.css', 'text/css; charset=utf-8']],
  ['/agent-settings.js', ['agent-settings.js', 'text/javascript; charset=utf-8']],
  ['/agent.css', ['agent.css', 'text/css; charset=utf-8']],
  ['/agent-settings.css', ['agent-settings.css', 'text/css; charset=utf-8']],
  ['/sync.js', ['sync.js', 'text/javascript; charset=utf-8']],
  ['/', ['dist/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/theme.js', ['theme.js', 'text/javascript; charset=utf-8']],
  ['/syntax.js', ['syntax.js', 'text/javascript; charset=utf-8']],
  ['/prism.js', ['prism.js', 'text/javascript; charset=utf-8']],
  ['/syntax.css', ['syntax.css', 'text/css; charset=utf-8']],
  ['/panels.js', ['panels.js', 'text/javascript; charset=utf-8']],
  ['/panels.css', ['panels.css', 'text/css; charset=utf-8']],
  ['/page-management.js', ['page-management.js', 'text/javascript; charset=utf-8']],
  ['/panel-model.js', ['panel-model.js', 'text/javascript; charset=utf-8']],
  ['/action-manager.js', ['action-manager.js', 'text/javascript; charset=utf-8']],
  ['/page-save.js', ['page-save.js', 'text/javascript; charset=utf-8']],
  ['/panel-manager.css', ['panel-manager.css', 'text/css; charset=utf-8']],
  ['/scenes.js', ['scenes.js', 'text/javascript; charset=utf-8']],
  ['/scenes.css', ['scenes.css', 'text/css; charset=utf-8']],
  ['/operation-form.js', ['operation-form.js', 'text/javascript; charset=utf-8']],
  ['/operation-form.css', ['operation-form.css', 'text/css; charset=utf-8']],
  ['/command-form.js', ['command-form.js', 'text/javascript; charset=utf-8']],
  ['/command-form.css', ['command-form.css', 'text/css; charset=utf-8']],
  ['/icons.js', ['icons.js', 'text/javascript; charset=utf-8']],
  ['/model.js', ['model.js', 'text/javascript; charset=utf-8']],
  ['/designer.js', ['designer.js', 'text/javascript; charset=utf-8']],
  ['/studio.js', ['studio.js', 'text/javascript; charset=utf-8']],
  ['/studio-model.js', ['studio-model.js', 'text/javascript; charset=utf-8']],
  ['/studio-fields.js', ['studio-fields.js', 'text/javascript; charset=utf-8']],
  ['/field-editors.js', ['field-editors.js', 'text/javascript; charset=utf-8']],
  ['/parameter-fields.js', ['parameter-fields.js', 'text/javascript; charset=utf-8']],
  ['/parameter-menu.js', ['parameter-menu.js', 'text/javascript; charset=utf-8']],
  ['/subprogram-target.js', ['subprogram-target.js', 'text/javascript; charset=utf-8']],
  ['/key-codec.js', ['key-codec.js', 'text/javascript; charset=utf-8']],
  ['/key-editor.js', ['key-editor.js', 'text/javascript; charset=utf-8']],
  ['/key-editor.css', ['key-editor.css', 'text/css; charset=utf-8']],
  ['/process-picker.js', ['process-picker.js', 'text/javascript; charset=utf-8']],
  ['/process-picker.css', ['process-picker.css', 'text/css; charset=utf-8']],
  ['/appearance-fields.js', ['appearance-fields.js', 'text/javascript; charset=utf-8']],
  ['/appearance-fields.css', ['appearance-fields.css', 'text/css; charset=utf-8']],
  ['/explorer.js', ['explorer.js', 'text/javascript; charset=utf-8']],
  ['/step-commands.js', ['step-commands.js', 'text/javascript; charset=utf-8']],
  ['/explorer.css', ['explorer.css', 'text/css; charset=utf-8']],
  ['/step-dialog.css', ['step-dialog.css', 'text/css; charset=utf-8']],
  ['/step-commands.css', ['step-commands.css', 'text/css; charset=utf-8']],
  ['/studio.css', ['studio.css', 'text/css; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/viewer.css', ['viewer.css', 'text/css; charset=utf-8']],
]);
const assetMime = {
  js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8', png: 'image/png', txt: 'text/plain; charset=utf-8', woff2: 'font/woff2',
};

function staticAsset(path) {
  if (assets.has(path)) return assets.get(path);
  const built = /^\/(dist\/[\w-]+-[a-zA-Z0-9]{8,16}\.(js|css|json|woff2))$/.exec(path);
  if (built) return [built[1], assetMime[built[2]], true];
  const match = /^\/(assets\/(?:Steps\/|Var\/)?[\w-]+\.(json|png|txt|woff2))$/.exec(path);
  return match ? [match[1], assetMime[match[2]]] : null;
}
function json(response, status, body) {
  const data = Buffer.from(JSON.stringify(body));
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (data.length < 1024 || !acceptsGzip(response.req)) {
    response.writeHead(status);
    response.end(data);
    return;
  }
  response.setHeader('Vary', 'Accept-Encoding');
  gzip(data, { level: 4 }, (error, compressed) => {
    if (!error) response.setHeader('Content-Encoding', 'gzip');
    response.writeHead(status);
    response.end(error ? data : compressed);
  });
}

function acceptsGzip(request) {
  return (request.headers['accept-encoding'] || '').split(',').some((value) => {
    const [name, quality] = value.trim().split(/;\s*q=/i);
    return name === 'gzip' && (quality == null || Number(quality) > 0);
  });
}

// 无指纹的公开资源每次重验证，旧标签页刷新即可得到新部署。账号接口仍为 no-store。
async function sendAsset(request, response, asset) {
  const [file, mime, immutable] = asset;
  if (file === 'agent-worker.js') {
    // 仅模型 Worker 可直连用户配置的接口，HTTP 仅用于本机模型。
    response.setHeader('Content-Security-Policy', "default-src 'none'; connect-src https: http:; worker-src 'none'");
  }
  let bytes;
  try {
    bytes = await readFile(new URL('./public/' + file, import.meta.url));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Problem(404, '资源不存在。');
    throw error;
  }
  const tag = 'W/"' + createHash('sha256').update(bytes).digest('base64url') + '"';
  response.setHeader('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'public, no-cache');
  response.setHeader('ETag', tag);
  response.setHeader('Vary', 'Accept-Encoding');
  if (request.headers['if-none-match']?.split(/,\s*/).includes(tag)) {
    response.writeHead(304);
    return response.end();
  }
  if (bytes.length > 1024 && /^(text\/|application\/json)/.test(mime) && acceptsGzip(request)) {
    bytes = await gzipAsync(bytes, { level: 5 });
    response.setHeader('Content-Encoding', 'gzip');
  }
  response.writeHead(200, { 'Content-Type': mime });
  response.end(bytes);
}

async function readJson(request, maxBytes = 128 * 1024, manifest = false) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new Problem(415, '请使用 JSON 请求。');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      request.resume();
      throw new Problem(413, '提交内容太大。');
    }
    chunks.push(chunk);
  }
  try {
    const bytes = Buffer.concat(chunks);
    const result = manifest ? parseManifestText(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) : JSON.parse(bytes);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch {
    throw new Problem(400, '请求格式有误。');
  }
}

export function createWebServer(source, origin, { viewerStage = 2, viewerStageFile, vault, agents, modelFetch, apiOnly = false, mcp = apiOnly ? null : mcpStore(), feedback = null } = {}) {
  const client = cacheClient(source);
  const store = sessionStore(vault);
  const accounts = mcp && mcpAccounts(mcp, store, client, origin);
  const handleMcp = mcp && mcpHandler(mcp, origin, readJson, json, accounts);
  const loginAttempts = [];
  const { host, protocol } = new URL(origin);
  const cookieName = protocol === 'https:' ? '__Host-quicker_session' : 'quicker_session';
  const cookieAttributes = 'Path=/; HttpOnly; SameSite=Strict' + (protocol === 'https:' ? '; Secure' : '');

  function cookie(response, id, maxAge) {
    response.setHeader('Set-Cookie', cookieName + '=' + id + '; ' + cookieAttributes
      + (maxAge == null ? '' : '; Max-Age=' + maxAge));
  }

  async function dispatch(request, response, url, sessionId, session, input) {
    const path = url.pathname;
    const get = request.method === 'GET';
    const post = request.method === 'POST';
    const tab = request.headers['x-quicker-session'] || url.searchParams.get('session');
    // 另一标签页可能换了账号。拒绝旧页面发起的请求，但不能注销刚登录的账号。
    if (tab && tab !== session?.tag) throw new Problem(401, '当前浏览器已切换账号，请重新打开工作台。');
    if (get && path === '/api/session') {
      const stage = viewerStageFile ? (await readFile(viewerStageFile, 'utf8').catch(() => '')).trim() : '';
      if (session) response.setHeader('X-Quicker-Session', session.tag);
      return {
        ...agents?.summary(session),
        user: session?.profile ?? null, syncedAt: session?.catalog?.syncedAt ?? null,
        viewerStage: stage === '1' || stage === '2' ? Number(stage) : viewerStage,
      };
    }
    if (post && path === '/api/login') {
      if (session) throw new Problem(409, '请先退出当前账号。');
      const now = Date.now();
      while (loginAttempts.length && loginAttempts[0] <= now - 60_000) loginAttempts.shift();
      if (loginAttempts.length >= 8) throw new Problem(429, '登录尝试过多，请稍等一分钟后重试。');
      if (store.full()) throw new Problem(429, '登录会话已满，请先退出一个旧会话。');
      loginAttempts.push(now);
      const username = text(input.username);
      const password = typeof input.password === 'string' ? input.password : '';
      const token = text(input.token);
      if (username.length > 256 || password.length > 1024 || token.length > 8192
          || (token ? username || password : !username || !password)) {
        throw new Problem(400, '请输入账号和密码，或输入临时登录令牌。');
      }
      const account = await client.authenticate({ username, password, token });
      const signed = await store.login(account, input.remember === true);
      cookie(response, signed.id, signed.session.persistent
        ? Math.max(0, Math.floor((signed.session.expiresAt - Date.now()) / 1000)) : null);
      response.setHeader('X-Quicker-Session', signed.session.tag);
      return { user: account.profile, ...agents?.summary(signed.session) };
    }
    if (post && path === '/api/logout') {
      agents?.cancel(session);
      if (session) await store.revoke(sessionId);
      accounts?.logout(sessionId);
      cookie(response, '', 0);
      return {};
    }
    if (!session) throw new Problem(401, '请登录 Quicker 账号。');
    try {
      if (path.startsWith('/api/feedback/')) {
        if (!feedback) throw new Problem(404, '未启用反馈服务。');
        if (request.headers['x-quicker-session'] !== session.tag) throw new Problem(403, '请重新登录后管理反馈。');
        const action = path.slice('/api/feedback/'.length);
        if ((get && ['status', 'dashboard'].includes(action)) || (post && ['enable', 'disable'].includes(action))) {
          return feedback.manage(session, action, input ?? {});
        }
        throw new Problem(404, '反馈接口不存在。');
      }
      if (post && path === '/api/catalog/refresh') {
        await refresh(client, session, { auto: input.auto === true, reconnect: input.reconnect === true });
        return catalogResponse(session.catalog, input.version);
      }
      // 重启后先核验上游会话和增量基线，失效的登录不返回缓存正文。
      if (session.restored && session.catalog) await refresh(client, session);
      if (mcp && post && path.startsWith('/api/mcp/')) {
        if (!session.tag || request.headers['x-quicker-session'] !== session.tag) throw new Problem(403, '请重新登录后管理 MCP 密钥。');
        return accounts.manage(sessionId, session, path.slice('/api/mcp/'.length), input);
      }
      if (path.startsWith('/api/agent/alinko/')) {
        if (!agents) throw new Problem(503, '未启用 Alinko 账号服务。');
        const action = path.slice('/api/agent/alinko/'.length);
        if (action !== 'exchange' && request.headers['x-quicker-session'] !== session.tag) {
          throw new Problem(403, '请重新登录后使用账号模型。');
        }
        return await agents.handle(session, action, input);
      }
      if (get && path === '/api/catalog') return catalogResponse(session.catalog);
      if (get && path === '/api/scenes') {
        const version = url.searchParams.get('version');
        if (version && session.catalog?.scenesVersion !== version) throw outdated();
        if (!session.catalog) return { scenes: [], skipped: 0 };
        const result = session.catalog.scenes ?? await loadScenes(client, session);
        if (!result.skipped) session.catalog.scenes = result;
        return url.searchParams.get('manage') === '1' ? managementView(result) : result;
      }
      const edit = /^\/api\/(panel|page|actions|program)\/(prepare|apply)$/.exec(path);
      if (post && edit) {
        if (!session.tag || request.headers['x-quicker-session'] !== session.tag) {
          throw new Problem(403, '当前浏览器已切换账号，请重新打开工作台。');
        }
        const command = { panel: panelCommand, page: pageCommand, actions: actionCommand, program: programCommand }[edit[1]];
        return await command(client, session, edit[2], input);
      }
      if (get && path === '/api/item') {
        const item = requireItem(session, url.searchParams.get('key'), url.searchParams.get('etag'));
        const content = await client.readItem(session, item);
        if (url.searchParams.has('download')) {
          response.setHeader('Content-Type', 'application/octet-stream');
          response.setHeader('Content-Disposition', 'attachment; filename="' + item.id + '.json"');
          return content;
        }
        const limit = url.searchParams.get('view') === 'designer' && content.length <= 8_000_000
          ? content.length : 80_000;
        return { content: content.slice(0, limit), truncated: content.length > limit };
      }
      const manifest = /^\/api\/publish\/manifest\/(prepare|compile|review|resume|apply|publish|status|recheck)$/.exec(path);
      if (post && manifest) {
        if (!session.tag || request.headers['x-quicker-session'] !== session.tag) {
          throw new Problem(403, '当前浏览器已切换账号，请重新打开工作台。');
        }
        return await manifestCommand(client, session, manifest[1], input);
      }
      if (post && path === '/api/publish/prepare') {
        const item = requireItem(session, input.key, input.etag);
        if (item.type !== 1) throw new Problem(422, '网页版发布目前支持 Quicker 2.x 动作。');
        await refresh(client, session);
        requireItem(session, input.key, item.etag);
        const preview = await preparePublish(client, session, input.key);
        session.draft.sourceTag = item.etag;
        return preview;
      }
      if (post && path === '/api/publish/submit') {
        const draft = session.draft;
        if (draft && draft.preview.draftId === input.draftId && !draft.body) {
          await refresh(client, session);
          requireItem(session, '1:' + draft.originalId, draft.sourceTag);
          for (const ref of draft.references) requireItem(session, '2:' + ref.id, ref.etag);
        }
        // 上次回执丢失时仍由发布层校验并重放完全相同的幂等请求。
        const result = await publish(client, session, input);
        if (input.bindFirstShare !== true || draft.preview.revision !== 0) return result;
        const binding = await bindRelease(client, session, draft, result.revision, input.isPublic ?? draft.preview.isPublic);
        return { ...result, ...binding };
      }
      throw new Problem(404, '接口不存在。');
    } catch (error) {
      if (error.status === 401) {
        accounts?.logout(sessionId);
        await store.revoke(sessionId);
        cookie(response, '', 0);
      } else if (error instanceof SyncStopped) {
        session.catalog = session.draft = null;
        session.cacheDirty = true;
      }
      throw error;
    }
  }

  async function handle(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; connect-src 'self'; font-src 'self'; img-src 'self' data: https://files.getquicker.net https://api.iconify.design https://img.icons8.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");

    try {
      if (request.headers.host !== host) throw new Problem(403, '请使用配置的站点地址打开网页。');
      if (handleMcp && request.url.split('?')[0] === '/mcp') return await handleMcp(request, response);
      if (request.method === 'POST' && ['/api/v1/actions/update', '/api/v1/actions/first-share'].includes(request.url)) {
        if (['origin', 'cookie', 'x-quicker-session', 'sec-fetch-site'].some((h) => h in request.headers)) {
          throw new Problem(403, '动作自动化接口只接受独立的令牌请求。');
        }
        const input = await readJson(request, 5 * 1024 * 1024, true);
        const handler = request.url.endsWith('/first-share') ? firstShare : updateActions;
        return json(response, 200, await handler(client, request.headers.authorization, input));
      }
      if (request.url.split('?')[0].startsWith('/api/v1/feedback/')) {
        if (!feedback || apiOnly) throw new Problem(404, '未启用反馈服务。');
        if (['origin', 'cookie', 'x-quicker-session', 'sec-fetch-site'].some(h => h in request.headers)) {
          throw new Problem(403, '反馈自动化接口只接受独立的令牌请求。');
        }
        feedback.authorize(request.headers.authorization);
        const url = new URL(request.url, origin);
        if (url.origin !== origin) throw new Problem(400, '请求地址无效。');
        const action = url.pathname.slice('/api/v1/feedback/'.length);
        const input = request.method === 'POST' ? await readJson(request, 16 * 1024) : {};
        return json(response, 200, await feedback.api(request.method, action, url.searchParams, input, credential => client.authenticate(credential)));
      }
      if (apiOnly) throw new Problem(404, '此服务只提供 V2 动作分享和更新接口。');
      if (request.method === 'POST' && request.headers.origin !== origin) {
        throw new Problem(403, '请求必须来自当前网页。');
      }
      if (mcp && request.method === 'POST' && request.url === '/api/mcp/self' && !request.headers.cookie) {
        return json(response, 200, mcp.selfService(request.headers.authorization, await readJson(request, 1024)));
      }
      const url = new URL(request.url, origin);
      if (url.origin !== origin) throw new Problem(400, '请求地址无效。');
      const path = url.pathname;
      if (request.method === 'GET' && path === '/api/agent/alinko/callback') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return response.end('<!doctype html><meta charset="utf-8"><title>Alinko · Quicker</title>'
          + '<p id="result">Alinko…</p><script type="module" src="/alinko-callback.js"></script>');
      }
      if (request.method === 'GET' && path === '/version.json') {
        // 仅发布包带提交号。保留 no-store，防止回滚后仍读到旧版本。
        const file = new URL('./version.json', import.meta.url);
        const data = await readFile(file, 'utf8').catch(error => {
          if (error.code !== 'ENOENT') throw error;
          return '{}';
        });
        const { commit } = JSON.parse(data);
        return json(response, 200, { commit: /^[a-f0-9]{40}$/.test(commit) ? commit : null });
      }
      if (request.method === 'GET' && path === '/favicon.ico') {
        response.writeHead(204);
        response.end();
        return;
      }
      if (request.method === 'GET' && (path === '/feedback' || path === '/feedback.css')) {
        response.setHeader('Content-Type', path === '/feedback' ? 'text/html; charset=utf-8' : 'text/css; charset=utf-8');
        response.writeHead(200);
        return response.end(path === '/feedback' ? feedbackHtml : feedbackCss);
      }
      const asset = staticAsset(path);
      if (request.method === 'GET' && asset) return await sendAsset(request, response, asset);
      if (!path.startsWith('/api/')) throw new Problem(404, '页面不存在。');
      const sessionCookie = (request.headers.cookie ?? '').split(';').map((value) => value.trim())
        .find((value) => value.startsWith(cookieName + '='));
      const sessionId = sessionCookie?.slice(cookieName.length + 1);
      const custom = path.startsWith('/api/agent/custom/');
      const prefix = custom ? '/api/agent/custom/' : '/api/agent/pingstream/';
      const previewModels = path === prefix + 'preview-models';
      if (previewModels || path === prefix + 'messages' || path === prefix + 'models') {
        if (request.method !== 'POST' || !agents) throw new Problem(403, '请重新登录后使用账号模型。');
        // 仅在读取配置时占用会话队列，推理不阻塞登录、同步与退出。
        const config = await store.run(sessionId, async (session) => {
          if (!session || request.headers['x-quicker-session'] !== session.tag) {
            throw new Problem(401, '请重新登录后使用账号模型。');
          }
          if (session.restored && session.catalog) await refresh(client, session);
          const profile = request.headers['x-quicker-profile'];
          if (previewModels) {
            if (profile !== undefined || !agents.summary(session).agent?.linked) throw new Problem(403, '请先关联 Alinko 账号。');
            return { preview: true };
          }
          if (custom && !profile) throw new Problem(400, '请选择模型配置。');
          const credentials = agents.credentials(session, profile, path === prefix + 'models');
          if (custom ? !['openai', 'anthropic'].includes(credentials.provider)
            : (credentials.provider ?? 'pingstream') !== 'pingstream') {
            throw new Problem(409, '模型配置已更改，请重新打开设置。');
          }
          return credentials;
        });
        const relay = custom ? relayCustomModel : relayPingStream;
        return await relay(request, response, path, origin, config, modelFetch);
      }
      const limit = ['/api/program/prepare', '/api/publish/manifest/compile'].includes(path) ? 5 * 1024 * 1024
        : ['/api/page/prepare', '/api/publish/manifest/prepare'].includes(path) ? 512 * 1024 : undefined;
      const input = request.method === 'POST' ? await readJson(request, limit, path.startsWith('/api/publish/manifest/')) : null;
      const result = await store.run(sessionId, (session) => dispatch(request, response, url, sessionId, session, input));
      if (typeof result === 'string') return response.end(result);
      return json(response, 200, result);
    } catch (error) {
      response.removeHeader('Content-Disposition');
      if (error instanceof Problem) {
        return json(response, error.status, {
          error: error.message,
          ...(error.progress ? { progress: error.progress } : {}),
          ...(error.refresh ? { refresh: true } : {}),
          ...(error instanceof SyncStopped ? { clearCatalog: true } : {}),
        });
      }
      // 请求正文、凭据和云数据均不进入日志。
      console.error('请求处理出现内部错误。');
      return json(response, 500, { error: '服务器处理请求时出错。' });
    }
  }

  const server = createServer(handle);
  const cleanup = setInterval(() => {
    accounts?.prune();
    store.prune().catch(() => console.error('清理过期会话失败。'));
  }, 60_000).unref();
  server.once('close', () => {
    clearInterval(cleanup);
    mcp?.close();
    agents?.close();
    feedback?.close().catch(() => console.error('关闭反馈服务失败。'));
  });
  return server;
}

async function loadDevice() {
  const folder = new URL('./.data/', import.meta.url);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const file = new URL('device-id', folder);
  try {
    return guid((await readFile(file, 'utf8')).trim()) ?? invalidDevice();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try {
      const id = randomUUID();
      await writeFile(file, id + '\n', { flag: 'wx', mode: 0o600 });
      return id;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return guid((await readFile(file, 'utf8')).trim()) ?? invalidDevice();
    }
  }
}

function invalidDevice() {
  throw new Error('设备 ID 文件无效。请检查 .data/device-id。');
}

export async function startWorkspaceServer({ apiOnly = false } = {}) {
  const port = Number(process.env.PORT ?? (apiOnly ? '5089' : '5088'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须是有效端口号。');
  const localOrigin = 'http://127.0.0.1:' + port;
  const origin = new URL(apiOnly ? localOrigin : process.env.QUICKER_WEB_ORIGIN ?? localOrigin);
  if (origin.href !== origin.origin + '/' || (origin.protocol !== 'https:' && origin.origin !== localOrigin)) {
    throw new Error('QUICKER_WEB_ORIGIN 必须是完整的 HTTPS 源或默认回环地址。');
  }
  const client = createQuickerClient({ deviceId: await loadDevice(), version: process.env.QUICKER_CLIENT_VERSION });
  if (apiOnly) {
    return createWebServer(client, localOrigin, { apiOnly })
      .listen(port, '127.0.0.1', () => console.log('Quicker Next · ' + localOrigin + '/api/v1/actions/update · /api/v1/actions/first-share'));
  }
  const viewerStage = process.env.QUICKER_VIEWER_STAGE === '1' ? 1 : 2;
  const vault = await openVault(new URL('./.data/sessions/', import.meta.url), origin.origin);
  const agents = await openAgentAccounts(origin.origin);
  const mcp = await openMcpStore(new URL('./.data/mcp/', import.meta.url), origin.origin);
  const feedback = await openFeedbackService(new URL('./.data/feedback/', import.meta.url));
  return createWebServer(client, origin.origin, { vault, agents, mcp, feedback, viewerStage, viewerStageFile: process.env.QUICKER_VIEWER_STAGE_FILE })
    .listen(port, '127.0.0.1', () => console.log('Quicker Next · ' + origin.origin));
}

if (import.meta.main ?? (process.argv[1] && process.argv[1] !== '-' && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)) {
  await startWorkspaceServer();
}
