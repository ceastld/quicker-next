import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { accountModels, defaultModel } from '../account-models.mjs';
import { createAgentAccounts } from '../agent-accounts.mjs';

const master = randomBytes(32);
const origin = 'https://models.example.invalid';
const user = { accountId: 'quicker-account-A' };
const other = { accountId: 'quicker-account-B' };
const identity = { sub: 'alinko-account-A', name: '模拟昵称' };
const primary = { model: defaultModel, apiKey: 'first-synthetic-secret' };
const extra = { name: '翻译专用', model: 'claude-haiku-4-5', apiKey: 'other-synthetic-secret' };
const pingstream = { provider: 'pingstream', baseURL: 'https://api.pingstream.online' };
const openai = { provider: 'openai', baseURL: 'https://models.example.com/openai/v1', model: 'org/assistant:1.2' };

function linked(t) {
  const db = accountModels(':memory:', master, origin);
  t.after(() => db.close());
  db.connect(user, identity);
  return db;
}

test('旧密文首次读取不改库，首个多配置写入后重启保留名称、顺序、ID 和当前凭据', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'quicker-profiles-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'profiles.sqlite');
  let db = accountModels(file, master, origin);
  db.provision(identity.sub, primary);
  const first = db.connect(user, identity);
  assert.deepEqual(first.profiles, [{ id: first.profileId, name: 'PingStream', model: primary.model, ...pingstream }]);
  db.close();
  // 模拟原版库只有 links 和 profiles 两张表。
  const old = new DatabaseSync(file);
  old.exec('DROP TABLE profile_sets');
  const before = old.prepare('SELECT payload FROM profiles').get().payload;
  old.close();
  db = accountModels(file, master, origin);
  assert.deepEqual(db.status(user), first);
  const inspect = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(inspect.prepare('SELECT payload FROM profiles').get().payload, before);
  inspect.close();
  const second = db.saveProfile(user, extra);
  assert.notEqual(second.profileId, first.profileId);
  assert.deepEqual(second.profiles, [...first.profiles, { id: second.profileId, name: extra.name, model: extra.model, ...pingstream }]);
  assert.equal(db.credentials(user).apiKey, extra.apiKey);
  assert.equal(db.credentials(user, first.profileId, true).apiKey, primary.apiKey);
  assert.throws(() => db.credentials(user, first.profileId), { status: 409 });
  db.close();
  const bytes = await readFile(file);
  for (const text of [user.accountId, identity.sub, identity.name, first.profileId, second.profileId, primary.apiKey,
    primary.model, extra.apiKey, extra.model, extra.name]) assert.ok(!bytes.includes(text));
  db = accountModels(file, master, origin);
  try {
    assert.deepEqual(db.status(user), second);
    db.selectProfile(user, first.profileId);
    assert.equal(db.credentials(user).apiKey, primary.apiKey);
    const revised = db.changeModel(user, 'claude-opus-4-6');
    assert.equal(revised.profileId, first.profileId);
    assert.equal(revised.profiles[0].model, 'claude-opus-4-6');
    assert.deepEqual(revised.profiles[1], second.profiles[1]);
    assert.throws(() => db.configure(user, primary), { status: 409 });
    db.disconnect(user);
    assert.throws(() => db.credentials(user, second.profileId, true), { status: 403 });
    assert.deepEqual(db.connect(other, identity), revised);
    assert.equal(db.credentials(other, second.profileId, true).apiKey, extra.apiKey);
  } finally { db.close(); }
});

test('账号接口只返回配置摘要，支持复用密钥、独立改密、切换、删除和清空后重新添加', async (t) => {
  const db = linked(t);
  const agents = createAgentAccounts(db, {});
  const call = async (action, input) => {
    const result = await agents.handle(user, action, input);
    const { name, ...visible } = result;
    assert.equal(name, identity.name);
    assert.deepEqual(agents.summary(user), { agent: visible });
    assert.doesNotMatch(JSON.stringify(result), /apiKey|synthetic-secret|account-A/);
    for (const item of result.profiles) assert.deepEqual(Object.keys(item).sort(), ['baseURL', 'id', 'model', 'name', 'provider']);
    return result;
  };
  const empty = await call('status', null);
  assert.deepEqual(empty, { linked: true, configured: false, name: identity.name, profiles: [] });
  const a = await call('profile-save', { name: '  主力  ', ...primary });
  assert.equal(a.profiles[0].name, '主力');
  const b = await call('profile-save', { name: extra.name, model: extra.model, copyFrom: a.profileId });
  assert.equal(db.credentials(user).apiKey, primary.apiKey);
  const c = await call('profile-save', { name: '写作', ...primary });
  const renamed = await call('profile-save', { id: b.profileId, name: '翻译', model: defaultModel });
  assert.equal(renamed.profileId, b.profileId);
  assert.equal(db.credentials(user).apiKey, primary.apiKey);
  await call('profile-save', { id: b.profileId, ...extra });
  assert.equal(db.credentials(user).apiKey, extra.apiKey);
  await call('profile-select', { id: a.profileId });
  assert.equal(db.credentials(user).apiKey, primary.apiKey);
  assert.equal((await call('profile-delete', { id: c.profileId })).profileId, a.profileId);
  assert.equal((await call('profile-delete', { id: a.profileId })).profileId, b.profileId);
  assert.equal(db.credentials(user).apiKey, extra.apiKey);
  assert.deepEqual(await call('profile-delete', { id: b.profileId }), empty);
  assert.throws(() => db.credentials(user), { status: 403 });
  const legacy = await call('configure', primary);
  assert.equal(legacy.profiles.length, 1);
  assert.notEqual(legacy.profileId, a.profileId);
  await assert.rejects(call('profile-select', { id: b.profileId }), { status: 409 });
});

test('跨账号、配置重名、双重密钥来源和无效输入不会修改已有配置', (t) => {
  const db = linked(t);
  const current = db.saveProfile(user, { name: 'General', ...primary });
  const id = current.profileId;
  assert.throws(() => db.saveProfile(other, extra), { status: 403 });
  db.connect(other, { sub: 'alinko-account-B', name: identity.name });
  const foreign = db.saveProfile(other, extra);
  for (const op of [
    () => db.deleteProfile(other, id), () => db.selectProfile(other, id), () => db.credentials(other, id, true),
    () => db.saveProfile(other, { id, ...extra }), () => db.saveProfile(other, { name: '新配置', model: extra.model, copyFrom: id }),
    () => db.saveProfile(user, { ...extra, name: '　Ｇeneral ' }),
  ]) assert.throws(op, { status: 409 });
  for (const change of [{ name: '  ' }, { name: 'a'.repeat(41) }, { name: 'A\nB' }, { name: 'a\u202eb' },
    { id: null }, { model: 'invalid' }, { apiKey: 'short' }, { apiKey: undefined }, { copyFrom: id },
    { id, apiKey: undefined, copyFrom: id }]) {
    assert.throws(() => db.saveProfile(user, { ...extra, ...change }), { status: 400 });
  }
  assert.deepEqual(db.status(user), current);
  assert.deepEqual(db.status(other), foreign);
  for (let i = 1; i < 20; i++) db.saveProfile(user, { name: '配置 ' + i, model: extra.model, copyFrom: id });
  assert.throws(() => db.saveProfile(user, extra), { status: 409 });
  assert.equal(db.saveProfile(user, { ...extra, id }).profiles.length, 20);
});

test('新配置不要求名称，允许同一模型采用不同服务地址和密钥，凭据始终按所选 ID 解析', async (t) => {
  const db = linked(t);
  const accounts = createAgentAccounts(db, {});
  const add = (input) => accounts.handle(user, 'profile-save', input);
  const one = await add({ baseURL: openai.baseURL + '/', model: openai.model, apiKey: 'key-a' });
  const two = await add({ ...openai, apiKey: 'key-b' });
  const three = await add({ model: openai.model, provider: 'anthropic', baseURL: 'https://another.example.com/v1' });
  assert.equal(three.profiles.length, 3);
  assert.equal(three.provider, 'anthropic');
  assert.equal(three.baseURL, 'https://another.example.com/v1');
  assert.deepEqual(three.profiles[0], { ...openai, name: openai.model, id: one.profileId });
  assert.deepEqual(three.profiles[1], { ...openai, name: openai.model, id: two.profileId });
  assert.equal(db.credentials(user).apiKey, '');
  assert.equal(db.credentials(user, one.profileId, true).apiKey, 'key-a');
  const result = await accounts.handle(user, 'profile-select', { id: two.profileId });
  const { name, ...summary } = result;
  assert.deepEqual(accounts.summary(user), { agent: summary });
  assert.doesNotMatch(JSON.stringify(result), /apiKey|key-a|key-b/);
  assert.deepEqual(db.credentials(user), { ...openai, apiKey: 'key-b', disableNonessentialTraffic: true });
  await assert.rejects(accounts.handle(user, 'model', { model: primary.model }), { status: 409 });
  assert.deepEqual(db.status(user), result);
});

test('服务地址或协议变动禁止沿用或跨端复制已有密钥，主动更换后旧 ID 不再可用', (t) => {
  const db = linked(t);
  const prior = db.saveProfile(user, { ...openai, apiKey: 'private' });
  const id = prior.profileId;
  for (const change of [{ provider: 'anthropic' }, { baseURL: openai.baseURL + '/other' },
    { baseURL: 'https://another.example.com/v1' }, { baseURL: 'https://models.example.com:8443/openai/v1' }]) {
    assert.throws(() => db.saveProfile(user, { id, ...openai, ...change }), { status: 400 });
    assert.throws(() => db.saveProfile(user, { ...openai, ...change, copyFrom: id }), { status: 400 });
  }
  assert.throws(() => db.saveProfile(user, { provider: 'openai', model: 'one' }), { status: 400 });
  for (const change of [{ model: '' }, { model: ' leading' }, { model: 'trailing ' }, { model: 'line\nbreak' },
    { baseURL: openai.baseURL + '/chat/completions/chat/completions' },
    { model: 'x'.repeat(181) }, { apiKey: 'not valid' }, { apiKey: 'x'.repeat(4097) }, { apiKey: '你好' },
    { baseURL: 'https://127.0.0.1' }, { baseURL: 'http://models.example.com/v1' }]) {
    assert.throws(() => db.saveProfile(user, { id, ...openai, apiKey: 'new-key', ...change }), { status: 400 });
  }
  assert.deepEqual(db.status(user), prior);
  const copied = db.saveProfile(user, { ...openai, baseURL: 'https://MODELS.example.com:443/openai/v1/', copyFrom: id });
  assert.equal(db.credentials(user).apiKey, 'private');
  assert.equal(copied.baseURL, openai.baseURL);
  const same = db.saveProfile(user, { id, model: 'org/new-model' });
  assert.equal(same.profileId, id);
  assert.equal(db.credentials(user).apiKey, 'private');
  const moved = db.saveProfile(user, { ...openai, id, baseURL: 'https://another.example.com/v1', apiKey: '' });
  assert.notEqual(moved.profileId, id);
  assert.equal(db.credentials(user).apiKey, '');
  assert.throws(() => db.credentials(user, id, true), { status: 409 });
  const changed = db.saveProfile(user, { id: moved.profileId, provider: 'anthropic', model: 'test', apiKey: 'new-key' });
  assert.notEqual(changed.profileId, moved.profileId);
  assert.equal(db.credentials(user).apiKey, 'new-key');
  assert.equal(db.credentials(user, copied.profileId, true).apiKey, 'private');
});

test('自定义端点独立密封，回退旧服务仅读到当前 PingStream 配置且无法覆盖或接管混合组', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'quicker-endpoints-'));
  const file = join(dir, 'profiles.sqlite');
  let db = accountModels(file, master, origin);
  t.after(async () => {
    db?.close();
    await rm(dir, { recursive: true, force: true });
  });
  db.connect(user, identity);
  const legacy = db.configure(user, primary);
  const old = new DatabaseSync(file);
  const { owner, payload } = old.prepare('SELECT * FROM profiles').get();
  const hasLegacy = () => Boolean(old.prepare('SELECT 1 FROM profiles WHERE owner=?').get(owner));
  const custom = { ...openai, model: 'claude-opus-4-6', apiKey: 'never-send-this-to-pingstream' };
  const mixed = db.saveProfile(user, custom);
  assert.equal(hasLegacy(), false);
  assert.equal(old.prepare('SELECT 1 FROM profile_sets').get(), undefined);
  assert.throws(() => old.prepare('INSERT INTO profiles VALUES(?, ?)').run(owner, payload), /Upgrade required/);
  assert.throws(() => db.configure(user, primary), { status: 409 });
  assert.throws(() => db.provision(identity.sub, primary), { status: 409 });
  db.close();
  db = null;
  old.close();
  const bytes = await readFile(file);
  for (const text of [custom.baseURL, custom.apiKey, custom.model, primary.apiKey]) assert.ok(!bytes.includes(text));
  db = accountModels(file, master, origin);
  assert.deepEqual(db.status(user), mixed);
  assert.equal(db.credentials(user).apiKey, custom.apiKey);
  db.selectProfile(user, legacy.profileId);
  const mirror = new DatabaseSync(file);
  try {
    assert.ok(mirror.prepare('SELECT 1 FROM profiles WHERE owner=?').get(owner));
    assert.equal(mirror.prepare('SELECT 1 FROM profile_sets').get(), undefined);
    assert.throws(() => mirror.prepare('UPDATE profiles SET payload=? WHERE owner=?').run(payload, owner), /Upgrade required/);
    assert.throws(() => mirror.prepare('DELETE FROM profiles WHERE owner=?').run(owner), /Upgrade required/);
    assert.equal(db.credentials(user).apiKey, primary.apiKey);
    assert.equal(db.credentials(user, mixed.profileId, true).apiKey, custom.apiKey);
    db.deleteProfile(user, mixed.profileId);
    assert.equal(mirror.prepare('SELECT 1 FROM endpoint_profiles').get(), undefined);
    assert.deepEqual(db.status(user), legacy);
    db.deleteProfile(user, legacy.profileId);
    assert.equal(db.status(user).configured, false);
    assert.throws(() => db.configure(user, custom), { status: 400 });
    const only = db.saveProfile(user, custom);
    assert.equal(db.deleteProfile(user, only.profileId).configured, false);
    assert.equal(mirror.prepare('SELECT 1 FROM endpoint_profiles').get(), undefined);
    assert.equal(db.configure(user, primary).provider, 'pingstream');
  } finally { mirror.close(); }
});
