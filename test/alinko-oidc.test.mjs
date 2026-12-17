import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { createAlinkoOidc } from '../alinko-oidc.mjs';

const origin = 'https://studio.example';
const issuer = 'https://account.example.test';
const clientId = 'test-client';
const clientSecret = 'mock-client-secret';
const access = 'mock-access-token';
const sub = 'id-001';
const denied = { status: 400, message: 'Alinko 授权未通过，请重新关联。' };
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const hash = (value) => createHash('sha256').update(value).digest();

// 本地模拟授权服务器。签名密钥仅用于本进程的测试，不读取任何真实凭据。
function fixture({ header, claims, keys, user, token, tamper = false, respond } = {}) {
  const calls = [];
  let nonce;
  const client = createAlinkoOidc({
    origin, clientId, clientSecret, issuer,
    fetcher: async (url, options) => {
      calls.push({ url, options });
      if (respond) return respond(url, options);
      if (url === issuer + '/api/login/oauth/access_token') {
        const now = Math.floor(Date.now() / 1000);
        const body = {
          iss: issuer, aud: [clientId], azp: clientId, sub, nonce, tokenType: 'id-token',
          iat: now, nbf: now, exp: now + 1800, at_hash: hash(access).subarray(0, 16).toString('base64url'),
          ...claims,
        };
        const prefix = encode({ alg: 'RS256', kid: jwk.kid, typ: 'JWT', ...header }) + '.';
        const signature = sign('RSA-SHA256', Buffer.from(prefix + encode(body)), privateKey).toString('base64url');
        const jwt = prefix + encode(tamper ? { ...body, sub: 'changed' } : body) + '.' + signature;
        return Response.json({ id_token: jwt, token_type: 'Bearer', access_token: access, ...token });
      }
      if (url === issuer + '/.well-known/jwks') return Response.json({ keys: keys ?? [jwk] });
      if (url === issuer + '/api/userinfo') {
        return Response.json({ sub, name: '小明', email: 'ignored@example.com', iss: issuer, aud: clientId, ...user });
      }
      throw new Error('未声明的上游');
    },
  });
  function begin(session = 'session-a') {
    const url = new URL(client.start(session).url);
    nonce = url.searchParams.get('nonce');
    const callback = { state: url.searchParams.get('state'), code: 'mock-code' };
    return { url, callback, finish: () => client.finish(session, callback) };
  }
  return { client, begin, calls };
}

test('发行方必须是部署时显式配置的 HTTPS 源', () => {
  for (const value of [undefined, '', 'http://example.test', issuer + '/', issuer + '?x', issuer + '#x',
    issuer + '/path', 'https://user:password@example.test']) {
    assert.throws(() => createAlinkoOidc({ origin, clientId, clientSecret, issuer: value }), /配置无效/);
  }
});

test('固定 Alinko 授权码流程，S256、签名和 UserInfo 一致后仅返回唯一 ID 与显示名', async () => {
  const { begin, calls } = fixture();
  const { url, finish } = begin();
  assert.equal(calls.length, 0);
  const params = url.searchParams;
  assert.equal(url.origin + url.pathname, issuer + '/login/oauth/authorize');
  assert.equal(params.get('client_id'), clientId);
  assert.equal(params.get('response_type'), 'code');
  assert.equal(params.get('scope'), 'openid profile');
  assert.equal(params.get('redirect_uri'), origin + '/api/agent/alinko/callback');
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.equal(url.href.includes(clientSecret), false);
  assert.equal(url.href.includes('session-a'), false);
  assert.match(params.get('state'), /^[\w-]{43}$/);
  assert.match(params.get('nonce'), /^[\w-]{43}$/);
  assert.notEqual(params.get('state'), params.get('nonce'));
  assert.deepEqual(await finish(), { sub, name: '小明' });
  assert.deepEqual(calls.map((call) => call.url), [
    issuer + '/api/login/oauth/access_token', issuer + '/.well-known/jwks', issuer + '/api/userinfo',
  ]);
  for (const { options } of calls) {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.ok(options.signal instanceof AbortSignal);
  }
  const exchange = calls[0].options;
  assert.equal(exchange.method, 'POST');
  assert.equal(exchange.headers['Content-Type'], 'application/x-www-form-urlencoded');
  const data = new URLSearchParams(exchange.body);
  assert.equal(data.get('grant_type'), 'authorization_code');
  assert.equal(data.get('code'), 'mock-code');
  assert.equal(data.get('client_id'), clientId);
  assert.equal(data.get('client_secret'), clientSecret);
  assert.equal(data.get('redirect_uri'), params.get('redirect_uri'));
  const verifier = data.get('code_verifier');
  assert.match(verifier, /^[\w-]{43}$/);
  assert.equal(url.href.includes(verifier), false);
  assert.equal(hash(verifier).toString('base64url'), params.get('code_challenge'));
  assert.equal(calls[1].options.headers, undefined);
  assert.deepEqual(calls[2].options.headers, { Authorization: 'Bearer ' + access });
});

test('授权状态绑定当前会话，只使用一次，取消、替换与过期后均不可用', async (t) => {
  const { begin, client, calls } = fixture();
  const first = begin();
  await assert.rejects(client.finish('session-b', first.callback), denied);
  await assert.rejects(client.finish('session-a', { ...first.callback, state: 'other' }), denied);
  const next = begin();
  assert.notEqual(first.callback.state, next.callback.state);
  await assert.rejects(first.finish(), denied);
  client.cancel('session-a');
  await assert.rejects(next.finish(), denied);
  const expired = begin();
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 301_000);
  await assert.rejects(expired.finish(), denied);
  assert.equal(calls.length, 0);
  const current = begin();
  const success = current.finish();
  await assert.rejects(current.finish(), denied);
  assert.deepEqual(await success, { sub, name: '小明' });
  await assert.rejects(current.finish(), denied);
  assert.equal(calls.length, 3);
});

test('授权处理中另起绑定会取消旧请求，旧请求收尾不会清掉新授权', async () => {
  const { begin, calls } = fixture();
  const old = begin().finish();
  const current = begin();
  assert.equal(calls[0].options.signal.aborted, true);
  await assert.rejects(old, denied);
  assert.deepEqual(await current.finish(), { sub, name: '小明' });
});

test('未验签或声明不合法的 ID Token 不能用于关联，也不请求 UserInfo', async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const change of [
    { tamper: true }, { token: { id_token: undefined } }, { token: { token_type: 'other' } },
    { header: { alg: 'none' } }, { header: { kid: 'unknown' } }, { header: { jku: 'https://other.example' } },
    { keys: [jwk, jwk] }, { keys: [{ ...jwk, use: 'enc' }] }, { keys: [{ ...jwk, alg: 'RS512' }] },
    { claims: { iss: 'https://other.example' } }, { claims: { aud: [clientId, 'other'] } },
    { claims: { aud: 'other' } }, { claims: { azp: 'other' } }, { claims: { sub: '' } },
    { claims: { nonce: undefined } }, { claims: { nonce: 'wrong' } }, { claims: { tokenType: 'access-token' } },
    { claims: { exp: now - 10 } }, { claims: { exp: undefined } }, { claims: { iat: now - 600 } },
    { claims: { iat: now + 600 } }, { claims: { nbf: now + 600 } }, { claims: { at_hash: 'wrong' } },
  ]) {
    const { begin, calls } = fixture(change);
    await assert.rejects(begin().finish(), denied);
    assert.ok(calls.length <= 2);
    assert.ok(calls.every(({ url }) => url === issuer + '/api/login/oauth/access_token'
      || url === issuer + '/.well-known/jwks'));
  }
});

test('同名或同邮箱不能替代一致的 UserInfo.sub，显示名不参与映射', async () => {
  for (const user of [{ sub: 'different' }, { sub: undefined }, { iss: 'other' }, { aud: 'other' }]) {
    const { begin, calls } = fixture({ user });
    await assert.rejects(begin().finish(), denied);
    assert.equal(calls.length, 3);
  }
  const { begin } = fixture({ claims: { aud: clientId }, user: { name: '', preferred_username: ' 示例\n用户 ' } });
  assert.deepEqual(await begin().finish(), { sub, name: '示例用户' });
});

test('拒绝重定向、异常和超长响应，向调用方隐藏上游内容，失败后必须重新授权', async () => {
  for (const respond of [
    () => Response.redirect('https://other.example'),
    () => Response.json({ secret: clientSecret }, { status: 401 }),
    () => Response.json({ message: 'x'.repeat(131073) }),
    () => new Response(clientSecret, { headers: { 'content-type': 'application/json' } }),
    () => { throw new Error(clientSecret); },
  ]) {
    const { begin, calls } = fixture({ respond });
    const { finish } = begin();
    await assert.rejects(finish(), denied);
    await assert.rejects(finish(), denied);
    assert.equal(calls.length, 1);
  }
});
