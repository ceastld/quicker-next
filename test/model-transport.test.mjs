import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { modelFetch, validatePublicURL } from '../model-transport.mjs';

const endpoint = 'https://models.example.com:8443/compat/v1/models';
const primary = { address: '8.8.8.8', family: 4 };
const secondary = { address: '2606:4700:4700::1111', family: 6 };

// 仅替换 Node 内置模块，不发起网络请求。模拟响应可以在拿到 Response 后继续写入。
function mockNetwork(t, { status = 200, headers = {}, payload = '{}', lookup } = {}) {
  t.mock.method(os, 'networkInterfaces', () => ({ eth0: [{ address: '1.1.1.1', family: 'IPv4' }] }));
  const resolver = t.mock.method(dns, 'lookup', lookup ?? (async () => [primary, secondary]));
  const response = Object.assign(new PassThrough(), {
    statusCode: status,
    headers: { 'content-type': 'application/json; charset=UTF-8', ...headers },
  });
  const calls = [];
  t.mock.method(https, 'request', (options, onResponse) => {
    const req = new EventEmitter();
    req.end = (body) => {
      calls.push({ options, body });
      onResponse(response);
      if (payload !== null) response.end(payload);
    };
    return req;
  });
  return { calls, resolver, response };
}

test('公网 HTTPS 地址保留服务路径、非默认端口与规范化主机名', () => {
  for (const value of [
    'https://models.example.com/v1', 'https://api.pingstream.online/v1',
    endpoint, 'https://8.8.8.8/v1', 'https://[2606:4700:4700::1111]/v1',
  ]) assert.equal(validatePublicURL(value).href, value);
  assert.equal(validatePublicURL(new URL('https://MODELS.EXAMPLE.COM:443/v1')).hostname, 'models.example.com');
});

test('拒绝用户信息、非 HTTPS、本机、保留网段、局域网及工作台地址', () => {
  for (const value of [
    null, '', 'relative/path', 'file:///tmp', 'http://models.example.com', 'https:///models.example.com',
    'https://user:pass@models.example.com', 'https://@models.example.com', 'https://models.example.com:0',
    'https://models.example.com//foo', 'https://models.example.com/v1#fragment',
    'https://models.example.com/?secret=1', 'https://models.example.com/%0d%0aX',
    ...['localhost', 'a.localhost', 'intranet', 'service.local', 'metadata.google.internal', 'bad_host.com',
      'quicker.alinko.cc', 'account.alinko.cc', 'quicker.alinko.cc.', '127.1', '0x7f000001', '2130706433',
      '0.0.0.0', '10.2.3.4', '100.127.0.1', '169.254.169.254', '168.63.129.16', '172.31.255.1',
      '192.168.0.2', '198.19.0.1', '203.0.113.9', '224.0.0.1', '255.255.255.255',
      '[::1]', '[::ffff:7f00:1]', '[fc00::1]', '[fe80::1]', '[64:ff9b::a00:1]', '[2001:db8::1]',
      '[2002:7f00:1::]', '[3fff::1]', '[ff02::1]'].map((host) => 'https://' + host + '/v1'),
  ]) assert.throws(() => validatePublicURL(value), TypeError, String(value));
});

test('DNS 结果为空、包含本机或非公网地址、地址族不匹配时拒绝连接', async (t) => {
  let addresses;
  const { calls } = mockNetwork(t, { lookup: async () => addresses });
  for (addresses of [
    [], [primary, { address: '10.0.0.1', family: 4 }], [{ address: '::ffff:192.168.1.1', family: 6 }, primary],
    [{ address: 'example.com', family: 4 }], [{ ...secondary, family: 4 }], [{ address: '1.1.1.1', family: 4 }],
  ]) await assert.rejects(modelFetch(endpoint), TypeError);
  await assert.rejects(modelFetch('https://1.1.1.1/v1/models'), TypeError);
  await assert.rejects(modelFetch(endpoint, { method: 'DELETE' }), TypeError);
  await assert.rejects(modelFetch(endpoint, { method: 'GET', body: '{}' }), TypeError);
  assert.equal(calls.length, 0);
});

test('固定单次 DNS 解析通过的地址，以原域名校验 TLS，仅转发模型请求头', async (t) => {
  const { calls, resolver } = mockNetwork(t, { headers: { 'set-cookie': 'secret', 'content-length': '2' } });
  const result = await modelFetch(endpoint, {
    headers: {
      Authorization: 'Bearer test', Cookie: 'session', Host: 'alt.host',
      'X-Quicker-Session': 'session', 'proxy-authorization': 'secret',
    },
  });
  assert.equal(resolver.mock.callCount(), 1);
  assert.deepEqual(resolver.mock.calls[0].arguments, ['models.example.com.', { all: true, order: 'ipv4first' }]);
  assert.equal(calls.length, 1);
  const { options } = calls[0];
  assert.equal(options.hostname, primary.address);
  assert.equal(options.servername, 'models.example.com');
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(options.agent, false);
  assert.equal(options.port, 8443);
  assert.equal(options.path, '/compat/v1/models');
  assert.deepEqual(options.headers, {
    host: 'models.example.com:8443', 'accept-encoding': 'identity', authorization: 'Bearer test',
  });
  assert.deepEqual(Object.fromEntries(result.headers), { 'content-type': 'application/json', 'content-length': '2' });
  assert.deepEqual(await result.json(), {});
});

test('公网 IPv6 字面量不触发 DNS 查询，Host 包含方括号', async (t) => {
  const { calls, resolver } = mockNetwork(t);
  const result = await modelFetch('https://[2606:4700:4700::1111]/v1/models');
  assert.equal(resolver.mock.callCount(), 0);
  assert.equal(calls[0].options.hostname, secondary.address);
  assert.equal(calls[0].options.headers.host, '[2606:4700:4700::1111]');
  assert.equal(calls[0].options.servername, '');
  await result.body.cancel();
});

test('允许 POST 事件流在响应完成之前读取，并传播取消', async (t) => {
  const { response, calls } = mockNetwork(t, { headers: { 'content-type': 'text/event-stream' }, payload: null });
  const result = await modelFetch('https://models.example.com/v1/messages', {
    method: 'POST', body: '{"stream":true}',
    headers: {
      'x-api-key': 'sample', 'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json', Accept: 'text/event-stream',
    },
  });
  assert.equal(calls[0].body, '{"stream":true}');
  assert.equal(calls[0].options.headers['x-api-key'], 'sample');
  const reader = result.body.getReader();
  response.write('data: {}\n\n');
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: {}\n\n');
  await reader.cancel();
  assert.equal(response.destroyed, true);
});

test('不跟随跳转，拒绝意外响应类型和压缩，错误状态不携带上游内容', async (t) => {
  for (const [status, headers] of [
    [307, { location: 'https://other.example.com' }], [200, { 'content-type': 'text/html' }],
    [200, { 'content-encoding': 'gzip' }], [200, { 'content-type': 'text/event-stream' }],
    [401, { 'set-cookie': 'secret' }],
  ]) {
    const { calls, response } = mockNetwork(t, { status, headers, payload: 'secret' });
    if (status === 401) {
      const result = await modelFetch(endpoint);
      assert.equal(result.status, status);
      assert.equal(result.body, null);
      assert.equal(result.headers.has('set-cookie'), false);
    } else await assert.rejects(modelFetch(endpoint), /无法连接/);
    assert.equal(calls.length, 1);
    assert.equal(response.destroyed, true);
  }
});

test('提前取消及 DNS 等待超时均不发送请求', async (t) => {
  const { calls, resolver } = mockNetwork(t, { lookup: () => new Promise(() => {}) });
  await assert.rejects(modelFetch(endpoint, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(resolver.mock.callCount(), 0);
  const controller = new AbortController();
  const pending = modelFetch(endpoint, { signal: controller.signal });
  controller.abort(new DOMException('timeout', 'TimeoutError'));
  await assert.rejects(pending, { name: 'TimeoutError' });
  assert.equal(resolver.mock.callCount(), 1);
  assert.equal(calls.length, 0);
});

test('模型自身超时在收到响应头之后仍中断读取并关闭连接', async (t) => {
  const timeout = new AbortController();
  const timing = t.mock.method(AbortSignal, 'timeout', () => timeout.signal);
  const { response, calls } = mockNetwork(t, { payload: null });
  const result = await modelFetch(endpoint, { signal: new AbortController().signal });
  assert.equal(timing.mock.calls[0].arguments[0], 15_000);
  const pending = result.text();
  timeout.abort(new DOMException('timeout', 'TimeoutError'));
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls[0].options.signal.aborted, true);
  assert.equal(response.destroyed, true);
});
