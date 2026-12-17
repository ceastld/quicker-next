import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { link, mkdir, rename, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, parse, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';

function webUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('仅支持 HTTP 和 HTTPS 网址');
  return url;
}

export async function openUrl(get, { host, signal }) {
  if (!host.runProcess) throw new Error('打开网址需要 --allow-process');
  if (get('browser') !== 'default') throw new Error('仅支持通过 xdg-open 打开默认浏览器');
  const url = webUrl(get('url')).href;
  const result = await host.runProcess('xdg-open', '"' + url + '"', '', signal, true);
  if (result.exitCode) throw new Error('xdg-open 打开网址失败');
}

function requestHeaders(get, explicitUA) {
  const headers = new Headers();
  headers.set('user-agent', explicitUA ? get('ua') : 'Quicker-Linux');
  for (const line of get('header').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const split = line.indexOf(':');
    if (split < 1) throw new Error('请求头应为每行一个名称和值，用冒号分隔');
    headers.set(line.slice(0, split).trim(), line.slice(split + 1).trim());
  }
  const cookie = get('cookie');
  if (cookie) headers.set('cookie', cookie);
  return headers;
}

function formBody(text) {
  if (text.trimStart().startsWith('{')) return new URLSearchParams(JSON.parse(text));
  const params = new URLSearchParams();
  for (const line of text.split(/\r?\n/).filter(Boolean)) {
    const at = line.indexOf('=');
    if (at < 0) throw new Error('FORM 数据应为 JSON 对象或每行一个 key=value');
    params.append(line.slice(0, at), line.slice(at + 1));
  }
  return params;
}

async function request(get, ctx, download) {
  const { host, signal, inputs } = ctx;
  if (!host.fetch) throw new Error('联网需要 --allow-network');
  if (get('skipCertVerify')) throw new Error('不支持关闭 TLS 证书检查');
  if (!download && (get('forceProxy') || get('useSSE'))) throw new Error('暂不支持强制代理或 SSE 回调');
  const timeout = get('expireSeconds');
  if (timeout < 0 || timeout * 1000 > 2147483647) throw new Error('请求超时值无效');
  const config = {
    method: download ? 'GET' : get('method').toUpperCase(),
    headers: requestHeaders(get, inputs.has('ua')),
    redirect: !download && get('noAutoRedirect') ? 'manual' : 'follow',
    signal: timeout ? AbortSignal.any([signal, AbortSignal.timeout(Math.ceil(timeout * 1000))]) : signal,
  };
  const url = webUrl(get('url'));
  if (!['GET', 'HEAD'].includes(config.method)) {
    const body = get('body'), type = get('bodyType');
    let contentType = get('contentType');
    if (type === 'FORM') config.body = formBody(body);
    else if (type === 'JSON' || type === 'Text') {
      config.body = body;
      contentType ||= type === 'JSON' ? 'application/json' : 'text/plain;charset=UTF-8';
    } else if (type === 'BinaryFile') {
      if (!host.readFile) throw new Error('上传文件需要 --allow-files');
      config.body = await host.readFile(body, { signal: config.signal });
      contentType ||= 'application/octet-stream';
    } else throw new Error('不支持的请求体类型 ' + type);
    if (contentType && !config.headers.has('content-type')) config.headers.set('content-type', contentType);
  }
  const response = await host.fetch(url, config);
  return { response, signal: config.signal };
}

function responseInfo(response) {
  const cookies = [];
  for (const item of response.headers.getSetCookie()) {
    const pair = item.split(';', 1)[0], split = pair.indexOf('=');
    if (split > 0) cookies.push([pair.slice(0, split), pair.slice(split + 1)]);
  }
  return { statusCode: response.status, respHeaders: Object.fromEntries(response.headers),
    respCookies: Object.fromEntries(cookies) };
}

async function readText(response) {
  const encoding = /charset=["']?([\w-]+)/i.exec(response.headers.get('content-type'))?.[1] ?? 'utf-8';
  const decoder = new TextDecoder(encoding);
  let size = 0, text = '';
  if (response.body) {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 16 * 1024 * 1024) throw new Error('文本响应超过 16 MiB，请改用下载');
      text += decoder.decode(chunk, { stream: true });
    }
  }
  return text + decoder.decode();
}

export async function http(get, ctx) {
  const type = get('resultType');
  if (type === 'File' && !ctx.host.saveResponse) throw new Error('保存响应文件需要 --allow-files');
  if (!['Text', 'File'].includes(type)) throw new Error('不支持的响应类型 ' + type);
  const { response, signal } = await request(get, ctx, false);
  const content = type === 'File' ? (await ctx.host.saveResponse(response, tmpdir(), randomUUID(), true, signal)).savedPath
    : await readText(response);
  return { ...responseInfo(response), content };
}

// 先完整接收，再在同一目录发布文件。失败或取消时不破坏已有目标。
export async function saveResponse(response, folder, name, autoRename, signal) {
  const root = resolve(folder);
  const temporary = join(root, '.quicker-' + randomUUID() + '.part');
  let stream;
  try {
    if (!name || name !== basename(name) || /[/\\\0]/.test(name) || name === '.' || name === '..') throw new Error('下载文件名无效');
    await mkdir(root, { recursive: true });
    stream = createWriteStream(temporary, { flags: 'wx', mode: 0o600 });
    await pipeline(response.body ?? [], stream, { signal });
    signal.throwIfAborted();
    let savedPath = join(root, name);
    if (autoRename) {
      const parts = parse(name);
      for (let i = 1; ; i++) {
        signal.throwIfAborted();
        try { await link(temporary, savedPath); break; }
        catch (error) {
          if (error.code !== 'EEXIST' || i > 10000) throw error;
          savedPath = join(root, parts.name + '_' + i + parts.ext);
        }
      }
    } else await rename(temporary, savedPath);
    return { savedPath, downloadSize: String(stream.bytesWritten), contentMd5: response.headers.get('content-md5') ?? '',
      eTag: response.headers.get('etag') ?? '' };
  } finally {
    if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
    if (stream) await unlink(temporary).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  }
}

export async function download(get, ctx) {
  if (!ctx.host.saveResponse) throw new Error('下载文件需要 --allow-files');
  const folder = get('savePath');
  if (!folder) throw new Error('请指定下载目录');
  const { response, signal } = await request(get, ctx, true);
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('下载失败，HTTP ' + response.status);
  }
  const name = get('saveName') || decodeURIComponent(basename(new URL(response.url).pathname)) || 'download';
  return ctx.host.saveResponse(response, folder, name, get('autoRename'), signal);
}
