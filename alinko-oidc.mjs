import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { Problem } from './quicker.mjs';

const lifetime = 5 * 60_000;
const random = () => randomBytes(32).toString('base64url');
const digest = (text) => createHash('sha256').update(text, 'ascii').digest();
const halfHash = (text) => digest(text).subarray(0, 16).toString('base64url');
const invalid = () => new Problem(400, 'Alinko 授权未通过，请重新关联。');
const audience = (aud, client) => aud === client || (Array.isArray(aud) && aud.length === 1 && aud[0] === client);
const printable = (s) => typeof s === 'string' && /^[\x21-\x7e]{1,255}$/.test(s);

function json(bytes) {
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.error) throw invalid();
  return value;
}

async function readResponse(response, limit) {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (response.status !== 200 || response.redirected || !['application/json', 'application/jwk-set+json'].includes(type)
      || Number(response.headers.get('content-length')) > limit) {
    response.body?.cancel().catch(() => {});
    throw invalid();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw invalid();
    chunks.push(chunk);
  }
  return json(Buffer.concat(chunks));
}

function decode(value) {
  const bytes = Buffer.from(value, 'base64url');
  if (!bytes.length || bytes.toString('base64url') !== value) throw invalid();
  return bytes;
}

// 仅使用固定发行方发布的 RSA 签名公钥，不接受 JWT 中提供的密钥或地址。
async function verifyIdentity(tokens, code, flow, clientId, issuer, request) {
  const { id_token: jwt, access_token: access } = tokens;
  if (typeof jwt !== 'string' || typeof access !== 'string' || !/^[a-zA-Z0-9._~+/-]+=*$/.test(access)
      || tokens.token_type?.toLowerCase() !== 'bearer') throw invalid();
  const parts = jwt.split('.');
  if (parts.length !== 3) throw invalid();
  const [encodedHeader, payload, signature] = parts;
  const header = json(decode(encodedHeader));
  if (header.alg !== 'RS256' || !printable(header.kid) || header.crit !== undefined || header.b64 !== undefined
      || header.jwk !== undefined || header.jku !== undefined || header.x5u !== undefined) throw invalid();
  const jwks = await request('/.well-known/jwks', {}, 512 * 1024);
  const keys = jwks.keys.filter((key) => key.kid === header.kid);
  const [key] = keys;
  if (keys.length !== 1 || key.kty !== 'RSA' || (key.use !== undefined && key.use !== 'sig')
      || (key.alg !== undefined && key.alg !== 'RS256')
      || (key.key_ops !== undefined && !key.key_ops.includes('verify'))) throw invalid();
  const publicKey = createPublicKey({ key: { kty: 'RSA', n: key.n, e: key.e }, format: 'jwk' });
  if (publicKey.asymmetricKeyDetails.modulusLength < 2048
      || !verify('RSA-SHA256', Buffer.from(encodedHeader + '.' + payload), publicKey, decode(signature))) throw invalid();

  const claims = json(decode(payload));
  const now = Math.floor(Date.now() / 1000);
  if (claims.iss !== issuer || !audience(claims.aud, clientId) || (claims.azp !== undefined && claims.azp !== clientId)
      || !printable(claims.sub) || claims.nonce !== flow.nonce
      || (claims.tokenType !== undefined && claims.tokenType !== 'id-token')
      || !Number.isSafeInteger(claims.exp) || claims.exp <= now
      || !Number.isSafeInteger(claims.iat) || claims.iat >= claims.exp || claims.iat > now + 60
      || claims.iat < Math.floor(flow.started / 1000) - 60
      || (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > now + 60))
      || (claims.at_hash !== undefined && claims.at_hash !== halfHash(access))
      || (claims.c_hash !== undefined && claims.c_hash !== halfHash(code))) throw invalid();

  const info = await request('/api/userinfo', { headers: { Authorization: 'Bearer ' + access } });
  if (info.sub !== claims.sub || (info.iss !== undefined && info.iss !== issuer)
      || (info.aud !== undefined && !audience(info.aud, clientId))) throw invalid();
  const display = [info.name, info.preferred_username].find((s) => typeof s === 'string' && s.trim()) ?? '';
  return { sub: claims.sub, name: display.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 100) };
}

export function createAlinkoOidc({ clientId, clientSecret, origin, issuer, fetcher = fetch }) {
  const site = URL.parse(origin);
  const provider = URL.parse(issuer);
  if (!printable(clientId) || typeof clientSecret !== 'string' || !clientSecret.trim()
      || provider?.protocol !== 'https:' || provider.origin !== issuer
      || !site || site.origin !== origin || (site.protocol !== 'https:'
        && !(site.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(site.hostname)))) {
    throw new Error('Alinko 登录配置无效。');
  }
  const redirect = origin + '/api/agent/alinko/callback';
  const pending = new Map();

  function cancel(sessionTag) {
    pending.get(sessionTag)?.controller.abort();
    pending.delete(sessionTag);
  }

  function start(sessionTag) {
    if (!printable(sessionTag)) throw invalid();
    const started = Date.now();
    for (const [tag, flow] of pending) if (started - flow.started >= lifetime) cancel(tag);
    cancel(sessionTag);
    if (pending.size >= 512) throw new Problem(429, 'Alinko 授权请求过多，请稍后重试。');
    const state = random(), nonce = random(), verifier = random();
    pending.set(sessionTag, { state, nonce, verifier, started, controller: new AbortController() });
    const url = new URL(issuer + '/login/oauth/authorize');
    url.search = new URLSearchParams({
      client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: 'openid profile', state, nonce,
      code_challenge_method: 'S256', code_challenge: digest(verifier).toString('base64url'),
    });
    return { url: url.href };
  }

  async function finish(sessionTag, { code, state } = {}) {
    const flow = pending.get(sessionTag);
    if (!flow || flow.state !== state || flow.used) throw invalid();
    // 在第一个异步操作前消费 state。并发回调、取消或另起授权均不可复用本次结果。
    flow.used = true;
    try {
      if (Date.now() - flow.started >= lifetime || typeof code !== 'string' || !/^[\x21-\x7e]{1,2048}$/.test(code)) {
        throw invalid();
      }
      const signal = AbortSignal.any([flow.controller.signal, AbortSignal.timeout(15_000)]);
      async function request(path, options, limit = 128 * 1024) {
        signal.throwIfAborted();
        const response = await fetcher(issuer + path, {
          ...options, signal, credentials: 'omit', cache: 'no-store', redirect: 'error',
        });
        return readResponse(response, limit);
      }
      const tokens = await request('/api/login/oauth/access_token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret,
          redirect_uri: redirect, code, code_verifier: flow.verifier,
        }),
      });
      const identity = await verifyIdentity(tokens, code, flow, clientId, issuer, request);
      signal.throwIfAborted();
      if (Date.now() - flow.started >= lifetime) throw invalid();
      return identity;
    } catch {
      // 不向调用方暴露授权码、令牌、网络异常或上游响应。
      throw invalid();
    } finally {
      if (pending.get(sessionTag) === flow) pending.delete(sessionTag);
    }
  }

  return { issuer, start, finish, cancel };
}
