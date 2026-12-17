import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createAgentSettings, normalizeBaseURL } from '../public/agent-settings.js';
import { setLocale } from '../public/i18n.js';

test('保留指定前缀，去除 Chat Completions 路径和尾斜杠，支持本机服务', () => {
  for (const [input, expected] of [
    [' https://Models.example.test:443/v1/chat/completions/// ', 'https://models.example.test/v1'],
    ['https://models.example.test', 'https://models.example.test'],
    ['https://models.example.test:8043/team/compatible/', 'https://models.example.test:8043/team/compatible'],
    ['http://LOCALHOST:11434/v1', 'http://localhost:11434/v1'],
    ['http://127.0.0.1/chat/completions', 'http://127.0.0.1'],
    ['http://[::1]:9090/', 'http://[::1]:9090'],
  ]) assert.equal(normalizeBaseURL(input), expected);
});

test('拒绝非本机 HTTP、凭据、参数、片段和含歧义的地址', () => {
  for (const input of [
    undefined, {}, '', 'example.test', 'https:/example.test', 'https://', 'https://a b.test',
    'http://example.test', 'http://localhost.example.test', 'http://127.0.0.2', 'http://127.1',
    'http://2130706433', 'http://[::]', 'http://0.0.0.0', 'file:///tmp/test', 'ftp://localhost',
    'https://name:password@example.test/v1', 'https://@example.test', 'https://example.test?key=bad',
    'https://example.test/?', 'https://example.test#', 'https://example.test/#frag',
    'https://example.test\\path', 'https://host\nname.test', 'https://example.test:99999',
  ]) assert.throws(() => normalizeBaseURL(input), TypeError);
});

class Element {
  children = [];
  value = '';
  classList = { toggle() {} };
  constructor(tag) { this.tag = tag; }
  setAttribute() {}
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  remove() { document.body.replaceChildren(); }
  nodes() { return [this, ...this.children.flatMap((entry) => entry instanceof Element ? entry.nodes() : [])]; }
}

class Storage extends Map {
  getItem(key) { return this.get(key) ?? null; }
  setItem(key, value) { this.set(key, value); }
  removeItem(key) { this.delete(key); }
}

function setup(t, listModels = async () => [], saveAccountModel) {
  const body = new Element('body');
  const local = new Storage();
  const session = new Storage();
  for (const [name, value] of Object.entries({
    document: { body, createElement: (tag) => new Element(tag) },
    localStorage: local, sessionStorage: session,
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }
  let changes = 0;
  const create = () => createAgentSettings({ listModels, saveAccountModel, changed: () => { changes++; } });
  const find = (name) => body.nodes().find((node) =>
    [node.type, node.id, node.tag].includes(name) || node.children.includes(name)
      || (node.tag === 'p' && node.className === name));
  const input = (name, value) => {
    const node = find('agent-' + name);
    node.value = value;
    node.oninput?.();
  };
  const submit = () => find('form').onsubmit({ preventDefault() {} });
  return { create, find, input, submit, local, session, changes: () => changes };
}

const baseURL = 'https://models.example.test/v1';
const apiKey = 'synthetic-only';
const model = 'example-model';

test('密钥默认仅存内存，重新打开不回填真实值，忘记后可以无密钥使用', (t) => {
  const { create, find, input, submit, local, session, changes } = setup(t);
  const settings = create();
  assert.equal(settings.get(), null);
  settings.open();
  input('base-url', baseURL + '/chat/completions');
  input('api-key', apiKey);
  input('model', model);
  assert.equal(find('checkbox').checked, false);
  submit();
  assert.equal(changes(), 1);
  assert.deepEqual(settings.get(), { baseURL, model, apiKey });
  assert.equal(session.size, 0);
  assert.equal([...local.values()].join('').includes(apiKey), false);
  assert.equal(create().get(), null);
  settings.open();
  assert.equal(find('agent-api-key').value, '');
  find('忘记密钥').onclick();
  assert.equal(settings.get(), null);
  assert.equal(find('忘记密钥').hidden, true);
  submit();
  assert.deepEqual(settings.get(), { baseURL, model, apiKey: '' });
});

test('选择标签页记忆后始终使用配对地址，跨标签偏好和地址改动不会带走旧密钥', async (t) => {
  const calls = [];
  const { create, find, input, submit, local, session } = setup(t, async (config) => {
    calls.push(config);
    return [model, model, 'another-model'];
  });
  const first = create();
  first.open();
  input('base-url', baseURL);
  input('api-key', apiKey);
  input('model', model);
  find('checkbox').checked = true;
  submit();
  const other = 'https://other.example.test/v1';
  local.setItem([...local.keys()][0], JSON.stringify({ baseURL: other, model: 'other' }));
  const resumed = create();
  assert.deepEqual(resumed.get(), { baseURL, apiKey, model });
  resumed.open();
  await find('拉取模型').onclick();
  assert.deepEqual(calls.pop(), { baseURL, apiKey });
  assert.equal(find('select').children.length, 3);
  input('base-url', other);
  assert.equal(find('select').hidden, true);
  assert.equal(find('checkbox').checked, false);
  await find('拉取模型').onclick();
  assert.deepEqual(calls.pop(), { baseURL: other, apiKey: '' });
  find('select').value = 'another-model';
  find('select').onchange();
  input('api-key', 'replacement');
  find('checkbox').checked = true;
  submit();
  assert.deepEqual(resumed.get(), { baseURL: other, apiKey: 'replacement', model: 'another-model' });
  resumed.reset();
  assert.equal(session.size, 0);
  assert.equal(resumed.get(), null);
  assert.equal(create().get(), null);
});

test('地址变化、关闭和换账号中止进行中的请求，旧响应不覆盖对话框', async (t) => {
  let signal, finish;
  const { create, find, input } = setup(t, (_, pending) => {
    signal = pending;
    return new Promise((resolve) => { finish = resolve; });
  });
  const settings = create();
  settings.open();
  input('base-url', baseURL);
  input('api-key', apiKey);
  let task = find('拉取模型').onclick();
  input('base-url', baseURL + '/new');
  assert.equal(signal.aborted, true);
  assert.equal(find('agent-api-key').value, '');
  finish(['stale']);
  await task;
  assert.equal(find('select').hidden, true);
  task = find('拉取模型').onclick();
  find('取消').onclick();
  assert.equal(signal.aborted, true);
  finish([]);
  await task;
  settings.open();
  input('base-url', baseURL);
  task = find('拉取模型').onclick();
  settings.reset();
  assert.equal(signal.aborted, true);
  finish([]);
  await task;
  assert.equal(find('dialog'), undefined);
});

test('服务出错时不回显异常正文，浏览器禁用存储时仍支持手动配置', async (t) => {
  const { create, find, input, submit, local, session } = setup(t, async () => { throw new Error(apiKey); });
  local.setItem = session.setItem = () => { throw new Error('blocked'); };
  const settings = create();
  settings.open();
  input('base-url', baseURL);
  input('api-key', apiKey);
  await find('拉取模型').onclick();
  const notice = find('agent-settings-notice');
  assert.match(notice.textContent, /手动/);
  assert.equal(notice.textContent.includes(apiKey), false);
  input('model', model);
  find('checkbox').checked = true;
  submit();
  assert.equal(settings.get(), null);
  find('checkbox').checked = false;
  submit();
  assert.deepEqual(settings.get(), { baseURL, model, apiKey });
});

test('切换语言时保留输入、密钥记忆、模型选项和未提交的设置', async (t) => {
  const { create, find, input, submit, changes } = setup(t, async () => ['模型设置', 'demo']);
  const rows = (await readFile(new URL('../tools/i18n/agent.tsv', import.meta.url), 'utf8'))
    .trim().split(/\r?\n/).map((line) => line.split('\t'));
  t.mock.method(globalThis, 'fetch', async (url) => {
    const index = ['', 'en', 'ja', 'ko'].findIndex((lang) => url === '/assets/locale-' + lang + '.json');
    assert.ok(index > 0);
    return Response.json(Object.fromEntries(rows.map((row) => [row[0], row[index]])));
  });
  t.after(() => setLocale('zh-CN'));
  const settings = create();
  settings.open();
  input('base-url', baseURL);
  input('api-key', apiKey);
  input('model', '模型设置');
  find('checkbox').checked = true;
  await find('拉取模型').onclick();
  for (const [language, title] of [['en', 'Model settings'], ['ja', 'モデル設定'], ['ko', '모델 설정']]) {
    await setLocale(language);
    settings.refreshLanguage();
    assert.equal(find('h2').textContent, title);
    assert.equal(find('agent-model').value, '模型设置');
    assert.equal(find('select').children[1].textContent, '模型设置');
    assert.equal(find('agent-base-url').value, baseURL);
    assert.equal(find('agent-api-key').value, apiKey);
    assert.equal(find('checkbox').checked, true);
    assert.equal(changes(), 0);
  }
  submit();
  settings.open();
  await setLocale('zh-CN');
  settings.refreshLanguage();
  assert.equal(find('agent-api-key').value, '');
  assert.deepEqual(settings.get(), { baseURL, apiKey, model: '模型设置' });
  assert.deepEqual(create().get(), settings.get());
});

const account = {
  provider: 'pingstream', baseURL: 'https://account.example.test', model: 'remote-model', sessionTag: 'test-session',
};

function switchTo(find, provider) {
  const select = find('agent-provider');
  select.value = provider;
  select.onchange();
}

test('账号默认启用，切回直连保留本机设置，两者的密钥、模型和存储互不混用', async (t) => {
  const calls = [], saves = [];
  const { create, find, input, submit, local, session, changes } = setup(t, async (config) => {
    calls.push(config);
    return ['another-model'];
  }, async (config) => { saves.push(config); });
  const settings = create();
  settings.open();
  assert.equal(find('agent-provider'), undefined);
  input('base-url', baseURL);
  input('api-key', apiKey);
  input('model', model);
  find('checkbox').checked = true;
  await submit();
  const snapshot = () => [[...local], [...session]];
  const stored = snapshot();
  settings.setAccount({ ...account, apiKey: 'ignored-test-key' });
  assert.equal(changes(), 2);
  assert.deepEqual(settings.get(), account);
  settings.open();
  assert.equal(find('agent-provider').value, 'pingstream');
  assert.equal(find('agent-account-url').readOnly, true);
  assert.equal(find('agent-account-url').value, account.baseURL);
  assert.match(find('agent-provider').children[0].textContent, /Alinko · PingStream/);
  assert.match(find('agent-settings-info').textContent, /已关联的 Alinko 账号.*加密.*PingStream/);
  assert.equal(find('agent-api-key'), undefined);
  assert.equal(find('agent-model').value, account.model);
  await find('拉取模型').onclick();
  assert.deepEqual(calls.pop(), account);
  const choices = find('agent-model-choices');
  choices.value = 'another-model';
  choices.onchange();
  switchTo(find, 'local');
  assert.equal(choices.hidden, true);
  assert.equal(find('agent-model').value, model);
  assert.equal(find('agent-api-key').value, '');
  assert.equal(find('checkbox').checked, true);
  await find('拉取模型').onclick();
  assert.deepEqual(calls.pop(), { baseURL, apiKey });
  input('api-key', 'unsaved-test-key');
  switchTo(find, 'pingstream');
  assert.equal(find('agent-model').value, 'another-model');
  await submit();
  const updated = { ...account, model: 'another-model' };
  assert.deepEqual(saves, [updated]);
  assert.deepEqual(settings.get(), updated);
  assert.deepEqual(snapshot(), stored);
  settings.open();
  switchTo(find, 'local');
  await submit();
  assert.deepEqual(settings.get(), { baseURL, apiKey, model });
  settings.open();
  assert.equal(find('agent-provider').value, 'local');
  switchTo(find, 'pingstream');
  await submit();
  assert.deepEqual(saves, [updated]);
  assert.deepEqual(settings.get(), updated);
  assert.deepEqual(snapshot(), stored);
  assert.deepEqual(create().get(), { baseURL, apiKey, model });
  settings.setAccount(null);
  assert.equal(settings.get(), null);
  assert.equal(session.size, 0);
  settings.open();
  assert.equal(find('agent-provider'), undefined);
  assert.equal(find('agent-account-url'), undefined);
  assert.equal(find('agent-api-key').value, '');
});

test('切换服务或退出登录时中止模型列表请求，不接收旧结果', async (t) => {
  let signal, finish;
  const { create, find } = setup(t, (_, pending) => {
    signal = pending;
    return new Promise((resolve) => { finish = resolve; });
  });
  const settings = create();
  settings.setAccount(account);
  settings.open();
  let query = find('拉取模型').onclick();
  switchTo(find, 'local');
  assert.equal(signal.aborted, true);
  finish(['stale']);
  await query;
  assert.equal(find('agent-model-choices').hidden, true);
  switchTo(find, 'pingstream');
  query = find('拉取模型').onclick();
  settings.setAccount(null);
  assert.equal(signal.aborted, true);
  finish(['stale']);
  await query;
  assert.equal(find('dialog'), undefined);
  assert.equal(settings.get(), null);
});

test('账号服务失败不泄露响应，未保存时继续用原模型，切换账号后忽略延迟返回的保存结果', async (t) => {
  let finish, saves = 0;
  const failed = async () => { throw new Error(apiKey); };
  const { create, find, input, submit, local, session, changes } = setup(t, failed, async () => {
    if (++saves === 1) return failed();
    await new Promise((resolve) => { finish = resolve; });
  });
  const settings = create();
  settings.setAccount(account);
  settings.open();
  const notice = find('agent-settings-notice');
  await find('拉取模型').onclick();
  assert.match(notice.textContent, /PingStream/);
  assert.equal(notice.textContent.includes(apiKey), false);
  input('model', '  ');
  await submit();
  assert.equal(saves, 0);
  input('model', 'new-model');
  await submit();
  assert.match(notice.textContent, /未能保存/);
  assert.equal(notice.textContent.includes(apiKey), false);
  assert.deepEqual(settings.get(), account);
  const pending = submit();
  await submit();
  assert.equal(saves, 2);
  assert.equal(find('agent-provider').disabled, true);
  const second = { ...account, sessionTag: 'second-session', model: 'second-model' };
  settings.setAccount(second);
  settings.open();
  finish();
  await pending;
  assert.equal(changes(), 2);
  assert.deepEqual(settings.get(), second);
  assert.equal(find('agent-model').value, second.model);
  settings.reset();
  assert.equal(settings.get(), null);
  assert.equal(session.size + local.size, 0);
  settings.open();
  assert.equal(find('agent-provider'), undefined);
});

test('账号设置支持四种语言，切换时保留模型输入和列表内容', async (t) => {
  const { create, find, input } = setup(t, async () => ['模型服务']);
  const rows = (await readFile(new URL('../tools/i18n/ping-settings.tsv', import.meta.url), 'utf8'))
    .trim().split(/\r?\n/).map((line) => line.split('\t'));
  assert.equal(new Set(rows.map(([key]) => key)).size, rows.length);
  assert.ok(rows.every((row) => row.length === 4 && row.every((text) => text.trim())));
  t.mock.method(globalThis, 'fetch', async (url) => {
    const index = ['', 'en', 'ja', 'ko'].findIndex((lang) => url === '/assets/locale-' + lang + '.json');
    assert.ok(index > 0);
    return Response.json(Object.fromEntries(rows.map((row) => [row[0], row[index]])));
  });
  t.after(() => setLocale('zh-CN'));
  const settings = create();
  settings.setAccount(account);
  settings.open();
  input('model', '模型服务');
  await find('拉取模型').onclick();
  for (const [lang, encryption] of [['en', 'encrypted'], ['ja', '暗号化'], ['ko', '암호화'], ['zh-CN', '加密']]) {
    await setLocale(lang);
    settings.refreshLanguage();
    assert.ok(find('agent-settings-info').textContent.includes(encryption));
    assert.match(find('agent-settings-info').textContent, /Alinko/);
    assert.match(find('agent-provider').children[0].textContent, /Alinko · PingStream/);
    assert.equal(find('agent-provider').value, 'pingstream');
    assert.equal(find('agent-model').value, '模型服务');
    assert.equal(find('agent-model-choices').children[1].textContent, '模型服务');
    assert.deepEqual(settings.get(), account);
  }
});
