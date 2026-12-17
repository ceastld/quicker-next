import dns from 'node:dns/promises';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import os from 'node:os';
import { addAbortSignal } from 'node:stream';

// 按 IANA IPv4/IPv6 专用地址表排除非公网、过渡、文档和保留网段。
const blocked = new BlockList();
for (const cidr of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.31.196.0/24', '192.52.193.0/24',
  '192.88.99.0/24', '192.168.0.0/16', '192.175.48.0/24', '198.18.0.0/15', '198.51.100.0/24',
  '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4', '168.63.129.16/32',
  '2001::/23', '2001:db8::/32', '2002::/16', '2620:4f:8000::/48', '3ffe::/16', '3fff::/20',
]) {
  const [ip, bits] = cidr.split('/');
  blocked.addSubnet(ip, Number(bits), isIP(ip) === 4 ? 'ipv4' : 'ipv6');
}

function isPublic(ip) {
  const family = isIP(ip);
  if (family === 4) return !blocked.check(ip, 'ipv4');
  // IPv6 仅接受全球单播 2000::/3，拒绝映射 IPv4、带作用域地址和 NAT64。
  return family === 6 && /^[23][a-f\d]{3}:/i.test(ip) && !ip.includes('%') && !blocked.check(ip, 'ipv6');
}

const invalid = () => new TypeError('请使用公网 HTTPS 模型服务地址。');
const unavailable = () => new Error('无法连接模型服务。');
const hostname = (url) => url.hostname.replace(/^\[|\]$/g, '');

export function validatePublicURL(value) {
  const raw = value instanceof URL ? value.href : value;
  if (typeof raw !== 'string' || raw.length > 4096 || /[\s\\?#\x00-\x1f\x7f]/.test(raw)
      || !/^https:\/\/[^@%/]+(?:\/|$)/i.test(raw)) throw invalid();
  let url;
  try { url = new URL(raw); } catch { throw invalid(); }
  const host = hostname(url);
  if (url.protocol !== 'https:' || url.username || url.password || url.port === '0'
      || (process.env.QUICKER_WEB_ORIGIN && host === hostname(new URL(process.env.QUICKER_WEB_ORIGIN)))
      || url.pathname.startsWith('//') || /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)/i.test(url.pathname)) throw invalid();
  if (isIP(host)) {
    if (!isPublic(host)) throw invalid();
  } else {
    if (host.length > 253 || !host.includes('.') ||
        host.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
        /(?:^|\.)(?:localhost|localdomain|local|internal|lan|corp|home|arpa|invalid|test|example|onion|alt|quicker\.alinko\.cc|account\.alinko\.cc)$/.test(host)) throw invalid();
  }
  return url;
}

// 解析时校验全部候选，只按通过校验的 IP 建连，不允许 TLS 再次解析或复用池中连接。
async function resolveAddress(host, signal) {
  const literal = isIP(host);
  const rows = literal ? [{ address: host, family: literal }] : await new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    dns.lookup(host + '.', { all: true, order: 'ipv4first' })
      .then(resolve, () => reject(unavailable())).finally(() => signal.removeEventListener('abort', abort));
  });
  const local = new BlockList();
  for (const { address, family } of Object.values(os.networkInterfaces()).flat()) {
    local.addAddress(address, family.toLowerCase());
  }
  if (!rows.length || rows.some(({ address, family }) =>
    family !== isIP(address) || !isPublic(address) || local.check(address, family === 4 ? 'ipv4' : 'ipv6'))) throw invalid();
  return rows[0].address;
}

const requestHeaders = ['authorization', 'x-api-key', 'anthropic-version', 'accept', 'content-type'];

// Node 22 的 Readable.toWeb 在收到最后一块数据时立即取消，可能再次关闭流。
// 按需读取并同步销毁上游，取消后不再操作 Web 流。
function responseBody(response, signal) {
  const iterator = addAbortSignal(signal, response)[Symbol.asyncIterator]();
  let cancelled = false;
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await iterator.next();
      if (cancelled) return;
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel() {
      cancelled = true;
      response.destroy();
    },
  });
}

export async function modelFetch(value, init = {}) {
  const url = validatePublicURL(value);
  const { method = 'GET', body } = init;
  if (!['GET', 'POST'].includes(method) || (body != null && (typeof body !== 'string' || method !== 'POST'))) throw invalid();
  const host = hostname(url);
  const headers = { host: url.host, 'accept-encoding': 'identity' };
  const input = new Headers(init.headers);
  for (const key of requestHeaders) if (input.has(key)) headers[key] = input.get(key);
  const timeout = AbortSignal.timeout(method === 'POST' ? 120_000 : 15_000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  signal.throwIfAborted();
  const address = await resolveAddress(host, signal);
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: address, port: Number(url.port || 443), path: url.pathname,
      method, headers, signal, agent: false, rejectUnauthorized: true,
      servername: isIP(host) ? '' : host,
    }, (response) => {
      const status = response.statusCode;
      const type = response.headers['content-type']?.split(';')[0].trim().toLowerCase();
      const events = method === 'POST' && headers.accept === 'text/event-stream' && type === 'text/event-stream';
      // 不跟随重定向，也不将上游的报错正文、Cookie 等传给浏览器。
      if (status !== 200 || (!events && type !== 'application/json')
          || (response.headers['content-encoding'] ?? 'identity') !== 'identity') {
        response.destroy();
        if (status >= 400 && status < 600) resolve(new Response(null, { status }));
        else reject(unavailable());
        return;
      }
      const out = new Headers({ 'content-type': type });
      if (response.headers['content-length']) out.set('content-length', response.headers['content-length']);
      resolve(new Response(responseBody(response, signal), { headers: out }));
    });
    req.on('error', () => reject(signal.aborted ? signal.reason : unavailable()));
    req.end(body);
  });
}
