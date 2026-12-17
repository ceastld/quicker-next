import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grantExpiry, saveKeyAccess } from '../public/mcp-access.js';

const day = 86400_000;
const now = Date.UTC(2026, 0, 1);
const issued = { id: 'test-key', token: 'qn_mcp_' + 'a'.repeat(43), expires: now + 90 * day };
const label = '测试密钥';

function setup() {
  const calls = [];
  return {
    calls, current: () => true,
    onIssued: key => calls.push(['issued', key]),
    async command(name, input) {
      calls.push([name, input]);
      if (name === 'issue') return issued;
      assert.equal(name, 'authorize');
      return { access: { scope: input.scope, days: input.days, expires: now + day } };
    },
  };
}

test('随登录的授权取密钥和本次登录中较早的截止时间，未取得登录时间时不猜测', () => {
  const sessionExpires = now + 8 * 3600_000;
  assert.equal(grantExpiry({ days: 0, sessionExpires }, now), sessionExpires);
  assert.equal(grantExpiry({ days: 0, sessionExpires, keyExpires: now + 5000 }, now), now + 5000);
  assert.equal(grantExpiry({ days: 0 }, now), undefined);
});

test('独立授权忽略网页会话，受选定天数、账号授权及密钥到期时间限制', () => {
  const options = { days: 30, sessionExpires: now + 1000, accountExpires: null };
  assert.equal(grantExpiry(options, now), now + 30 * day);
  assert.equal(grantExpiry({ ...options, days: 90 }, now), issued.expires);
  assert.equal(grantExpiry({ ...options, accountExpires: now + day }, now), now + day);
  assert.equal(grantExpiry({ ...options, keyExpires: now + day }, now), now + day);
});

test('新建草稿密钥只签发一次，授权账号时先交付原文，再按所选方式授权', async () => {
  for (const [scope, days] of [['draft', 0], ['save', 0], ['publish', 30], ['save', 90]]) {
    const stub = setup();
    const result = await saveKeyAccess({ label, scope, days, mcpKey: '旧值' }, stub);
    const expected = [['issue', { label }], ['issued', { ...issued, label }]];
    if (scope !== 'draft') expected.push(['authorize', {
      id: issued.id, scope, days, confirmed: true, ...(days && { mcpKey: issued.token }),
    }]);
    assert.deepEqual(stub.calls, expected);
    assert.deepEqual(result, { id: issued.id, access: scope === 'draft' ? { scope } : { scope, days, expires: now + day } });
  }
});

test('已有密钥只更新权限，切回草稿或随登录不会发送密钥原文', async () => {
  for (const [scope, days] of [['draft', 90], ['save', 0], ['publish', 30]]) {
    const stub = setup();
    await saveKeyAccess({ id: issued.id, scope, days, mcpKey: ' ' + issued.token + ' ' }, stub);
    assert.deepEqual(stub.calls, [['authorize', {
      id: issued.id, scope, days: scope === 'draft' ? 0 : days, confirmed: true,
      ...(days === 30 && { mcpKey: issued.token }),
    }]]);
  }
});

test('独立授权拒绝缺失或格式错误的密钥，不向服务端发送', async () => {
  for (const mcpKey of [undefined, 123, '', 'invalid', issued.token + 'x']) {
    const stub = setup();
    await assert.rejects(saveKeyAccess({ id: issued.id, scope: 'save', days: 30, mcpKey }, stub),
      /请填写与该授权对应的 MCP 密钥/);
    assert.deepEqual(stub.calls, []);
  }
});

test('授权失败仍可用已签发密钥重试，不会重复创建', async () => {
  const stub = setup();
  const error = new Error('模拟授权失败');
  const command = stub.command;
  stub.command = async (name, input) => {
    if (name === 'authorize') throw error;
    return command(name, input);
  };
  const input = { label, scope: 'save', days: 30 };
  await assert.rejects(saveKeyAccess(input, stub), e => e === error);
  const key = stub.calls[1][1];
  stub.command = command;
  await saveKeyAccess({ ...input, id: key.id, mcpKey: key.token }, stub);
  assert.deepEqual(stub.calls.map(([name]) => name), ['issue', 'issued', 'authorize']);
});

test('切换账号或离开页面后，不发起新请求、不展示原文、不返回过时的授权结果', async () => {
  for (const limit of [0, 1, 2, 3]) {
    const stub = setup();
    stub.current = () => stub.calls.length < limit;
    const result = await saveKeyAccess({ label, scope: 'publish', days: 90 }, stub);
    assert.equal(result, undefined);
    assert.deepEqual(stub.calls.map(([name]) => name), ['issue', 'issued', 'authorize'].slice(0, limit));
  }
});
