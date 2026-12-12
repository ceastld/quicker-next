import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createQuickerClient, guid, itemSummary, Problem, SyncStopped, text } from './quicker.mjs';
import { preparePublish, publish } from './publishing.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
]);
const sessionTtl = 8 * 60 * 60 * 1000;
const maximumSessions = 4;

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new Problem(415, '请使用 JSON 请求。');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 128 * 1024) {
      request.resume();
      throw new Problem(413, '提交内容太大。');
    }
    chunks.push(chunk);
  }
  try {
    const result = JSON.parse(Buffer.concat(chunks));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch {
    throw new Problem(400, '请求格式有误。');
  }
}

export function createWebServer(client, origin) {
  const sessions = new Map();
  const loginAttempts = [];
  const { host, protocol } = new URL(origin);
  const cookieName = protocol === 'https:' ? '__Host-quicker_session' : 'quicker_session';
  const cookieAttributes = 'Path=/; HttpOnly; SameSite=Strict' + (protocol === 'https:' ? '; Secure' : '');

  function cookie(response, id, maxAge) {
    response.setHeader('Set-Cookie', cookieName + '=' + id + '; ' + cookieAttributes + '; Max-Age=' + maxAge);
  }

  function expireSessions(now) {
    for (const [id, session] of sessions) {
      if (session.expiresAt <= now) sessions.delete(id);
    }
  }

  async function handle(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");

    let sessionId;
    try {
      if (request.headers.host !== host) throw new Problem(403, '请使用配置的站点地址打开网页。');
      if (request.method === 'POST' && request.headers.origin !== origin) {
        throw new Problem(403, '请求必须来自当前网页。');
      }
      const url = new URL(request.url, origin);
      if (url.origin !== origin) throw new Problem(400, '请求地址无效。');
      const path = url.pathname;
      if (request.method === 'GET' && path === '/favicon.ico') {
        response.writeHead(204);
        response.end();
        return;
      }
      const asset = assets.get(path);
      if (request.method === 'GET' && asset) {
        const [file, mime] = asset;
        const bytes = await readFile(new URL('./public/' + file, import.meta.url));
        response.writeHead(200, { 'Content-Type': mime });
        response.end(bytes);
        return;
      }
      if (!path.startsWith('/api/')) throw new Problem(404, '页面不存在。');

      const now = Date.now();
      expireSessions(now);
      const sessionCookie = (request.headers.cookie ?? '').split(';').map((value) => value.trim())
        .find((value) => value.startsWith(cookieName + '='));
      sessionId = sessionCookie?.slice(cookieName.length + 1);
      const session = sessions.get(sessionId);

      if (request.method === 'GET' && path === '/api/session') {
        return json(response, 200, { user: session?.profile ?? null, syncedAt: session?.catalog?.syncedAt ?? null });
      }
      if (request.method === 'POST' && path === '/api/login') {
        if (session) throw new Problem(409, '请先退出当前账号。');
        while (loginAttempts.length && loginAttempts[0] <= now - 60_000) loginAttempts.shift();
        if (loginAttempts.length >= 8) throw new Problem(429, '登录尝试过多，请稍等一分钟后重试。');
        if (sessions.size >= maximumSessions) throw new Problem(429, '登录会话已满，请先退出一个旧会话。');
        loginAttempts.push(now);
        const input = await readJson(request);
        const username = text(input.username);
        const password = typeof input.password === 'string' ? input.password : '';
        const token = text(input.token);
        if (username.length > 256 || password.length > 1024 || token.length > 8192
            || (token ? username || password : !username || !password)) {
          throw new Problem(400, '请输入账号和密码，或输入临时登录令牌。');
        }
        const account = await client.authenticate({ username, password, token });
        if (sessions.size >= maximumSessions) throw new Problem(429, '登录会话已满，请先退出一个旧会话。');
        const expiresAt = Math.min(Date.now() + sessionTtl, account.expiry || Infinity);
        const id = randomBytes(32).toString('base64url');
        sessions.set(id, { ...account, expiresAt });
        cookie(response, id, Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)));
        return json(response, 200, { user: account.profile });
      }
      if (request.method === 'POST' && path === '/api/logout') {
        if (session?.busy) throw new Problem(409, '请等待当前操作结束后退出。');
        sessions.delete(sessionId);
        cookie(response, '', 0);
        return json(response, 200, {});
      }
      if (!session) throw new Problem(401, '请登录 Quicker 账号。');
      if (request.method === 'GET' && path === '/api/catalog') {
        return json(response, 200, {
          items: Array.from(session.catalog?.items.values() ?? [], itemSummary),
          syncedAt: session.catalog?.syncedAt ?? null,
        });
      }
      if (session.busy) throw new Problem(409, '当前会话正在处理另一个请求。');

      session.busy = true;
      try {
        if (request.method === 'POST' && path === '/api/catalog/refresh') {
          session.catalog = await client.pullCatalog(session);
          session.draft = null;
          return json(response, 200, {
            items: Array.from(session.catalog.items.values(), itemSummary), syncedAt: session.catalog.syncedAt,
          });
        }
        if (request.method === 'GET' && path === '/api/item') {
          const item = session.catalog?.items.get(url.searchParams.get('key'));
          if (!item) throw new Problem(404, '请先刷新目录，然后选择条目。');
          const content = await client.readItem(session, item);
          if (url.searchParams.has('download')) {
            response.writeHead(200, {
              'Content-Type': 'application/octet-stream',
              'Content-Disposition': 'attachment; filename="' + item.id + '.json"',
            });
            response.end(content);
            return;
          }
          return json(response, 200, { content: content.slice(0, 80_000), truncated: content.length > 80_000 });
        }
        if (request.method === 'POST' && path === '/api/publish/prepare') {
          const { key } = await readJson(request);
          return json(response, 200, await preparePublish(client, session, key));
        }
        if (request.method === 'POST' && path === '/api/publish/submit') {
          return json(response, 200, await publish(client, session, await readJson(request)));
        }
        throw new Problem(404, '接口不存在。');
      } catch (error) {
        if (error instanceof SyncStopped) {
          session.catalog = null;
          session.draft = null;
        }
        throw error;
      } finally {
        session.busy = false;
      }
    } catch (error) {
      if (error.status === 401 && sessionId) {
        sessions.delete(sessionId);
        cookie(response, '', 0);
      }
      if (error instanceof Problem) {
        return json(response, error.status, {
          error: error.message,
          ...(error instanceof SyncStopped ? { clearCatalog: true } : {}),
        });
      }
      // 请求正文、凭据和云数据均不进入日志。
      console.error('请求处理出现内部错误。');
      return json(response, 500, { error: '服务器处理请求时出错。' });
    }
  }

  const server = createServer(handle);
  const cleanup = setInterval(() => expireSessions(Date.now()), 60_000).unref();
  server.once('close', () => clearInterval(cleanup));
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? '5088');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须是有效端口号。');
  const localOrigin = 'http://127.0.0.1:' + port;
  const origin = new URL(process.env.QUICKER_WEB_ORIGIN ?? localOrigin);
  if (origin.href !== origin.origin + '/' || (origin.protocol !== 'https:' && origin.origin !== localOrigin)) {
    throw new Error('QUICKER_WEB_ORIGIN 必须是完整的 HTTPS 源或默认回环地址。');
  }
  const client = createQuickerClient({ deviceId: await loadDevice(), version: process.env.QUICKER_CLIENT_VERSION });
  createWebServer(client, origin.origin).listen(port, '127.0.0.1', () => console.log('Quicker Web Sync · ' + origin.origin));
}
