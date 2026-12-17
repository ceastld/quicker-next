import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createAgentSettings, normalizeBaseURL } from '../public/agent-settings.js';
import { setLocale } from '../public/i18n.js';
import { Icon } from '../public/ui.js';
import { Children } from 'react';
import { transform } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

// 用与站点相同的 JSX 转换和真实表单组件，测试可见字段、按钮回调与异步状态。
const file = new URL('../public/AgentSettings.jsx', import.meta.url);
const require = createRequire(file);
const { code } = await transform(await readFile(file, 'utf8'), { loader: 'jsx', jsx: 'automatic', format: 'esm' });
const source = code.replace(/from "([^"]+)"/g, (_, spec) => 'from "' + pathToFileURL(require.resolve(spec)).href + '"');
const { SettingsForm } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

function renderChildren(element) {
  if (typeof element !== 'object') return element;
  if (typeof element.type === 'function') {
    if (element.type === Icon) return null;
    return renderChildren(element.type(element.props));
  }
  const children = Children.toArray(element.props.children).map(renderChildren).filter((child) => child != null);
  const text = children.map((child) => child.text ?? child).join('');
  return { ...element.props, tag: element.type, children, text };
}

function nodes(node) {
  return [node, ...(node.children ?? []).filter((child) => typeof child === 'object').flatMap(nodes)];
}

test('保留指定前缀，去除 Chat Completions 路径和尾斜杠，支持本机服务', () => {
  for (const [input, expected] of [
    [' https://Models.example.test:443/v1/chat/completions/// ', 'https://models.example.test/v1'],
    ['https://models.example.test', 'https://models.example.test'],
    ['https://models.example.test:8043/team/compatible/', 'https://models.example.test:8043/team/compatible'],
    ['http://LOCALHOST:11434/v1', 'http://localhost:11434/v1'],
    ['http://127.0.0.1/chat/completions', 'http://127.0.0.1'],
    ['http://[::1]:9090/', 'http://[::1]:9090'],
  ]) assert.equal(normalizeBaseURL(input), expected);
  assert.equal(normalizeBaseURL('https://Models.example.com/team/v1/messages/', 'anthropic'), 'https://models.example.com/team/v1');
  assert.equal(normalizeBaseURL('https://models.example.com/messages', 'openai'), 'https://models.example.com/messages');
  assert.throws(() => normalizeBaseURL('https://models.example.com/messages/messages', 'anthropic'), TypeError);
  assert.throws(() => normalizeBaseURL('https://models.example.com/chat/completions/chat/completions', 'openai'), TypeError);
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

class Storage extends Map {
  getItem(key) { return this.get(key) ?? null; }
  setItem(key, value) { this.set(key, value); }
  removeItem(key) { this.delete(key); }
}

function setup(t, listModels = async () => [], saveAccountModel) {
  let form;
  const local = new Storage();
  const session = new Storage();
  for (const [name, value] of Object.entries({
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
  const create = () => createAgentSettings({
    listModels, saveAccountModel, changed() { changes++; },
    render(view) { form = view && renderChildren(SettingsForm({ view })); },
  });
  const find = (name) => form ? nodes(form).find((node) =>
    [node.type, node.id, node.tag, node['aria-label']].includes(name)
    || node.tag === 'button' && node.text === name || node.tag === 'p' && node.className?.split(' ').includes(name)) : undefined;
  const input = (name, value) => find('agent-' + name).onChange({ currentTarget: { value } });
  const submit = () => find('form').onSubmit({ preventDefault() {} });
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
  find('忘记密钥').onClick();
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
  find('checkbox').onChange({ currentTarget: { checked: true } });
  submit();
  const other = 'https://other.example.test/v1';
  local.setItem([...local.keys()][0], JSON.stringify({ baseURL: other, model: 'other' }));
  const resumed = create();
  assert.deepEqual(resumed.get(), { baseURL, apiKey, model });
  resumed.open();
  await find('拉取模型').onClick();
  assert.deepEqual(calls.pop(), { baseURL, apiKey });
  assert.equal(find('select').children.length, 3);
  input('base-url', other);
  assert.equal(find('select').hidden, true);
  assert.equal(find('checkbox').checked, false);
  await find('拉取模型').onClick();
  assert.deepEqual(calls.pop(), { baseURL: other, apiKey: '' });
  input('model-choices', 'another-model');
  input('api-key', 'replacement');
  find('checkbox').onChange({ currentTarget: { checked: true } });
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
  let task = find('拉取模型').onClick();
  input('base-url', baseURL + '/new');
  assert.equal(signal.aborted, true);
  assert.equal(find('agent-api-key').value, '');
  finish(['stale']);
  await task;
  assert.equal(find('select').hidden, true);
  task = find('拉取模型').onClick();
  find('取消').onClick();
  assert.equal(signal.aborted, true);
  finish([]);
  await task;
  settings.open();
  input('base-url', baseURL);
  task = find('拉取模型').onClick();
  settings.reset();
  assert.equal(signal.aborted, true);
  finish([]);
  await task;
  assert.equal(find('form'), undefined);
});

test('服务出错时不回显异常正文，浏览器禁用存储时仍支持手动配置', async (t) => {
  const { create, find, input, submit, local, session } = setup(t, async () => { throw new Error(apiKey); });
  local.setItem = session.setItem = () => { throw new Error('blocked'); };
  const settings = create();
  settings.open();
  input('base-url', baseURL);
  input('api-key', apiKey);
  await find('拉取模型').onClick();
  assert.match(find('agent-settings-notice').text, /手动/);
  assert.equal(find('agent-settings-notice').text.includes(apiKey), false);
  input('model', model);
  find('checkbox').onChange({ currentTarget: { checked: true } });
  submit();
  assert.equal(settings.get(), null);
  find('checkbox').onChange({ currentTarget: { checked: false } });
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
  find('checkbox').onChange({ currentTarget: { checked: true } });
  await find('拉取模型').onClick();
  for (const [language, title] of [['en', 'Model settings'], ['ja', 'モデル設定'], ['ko', '모델 설정']]) {
    await setLocale(language);
    settings.refreshLanguage();
    assert.equal(find('h2').text, title);
    assert.equal(find('agent-model').value, '模型设置');
    assert.equal(find('select').children[1].text, '模型设置');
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
  select.onChange({ currentTarget: { value: provider } });
}

const ping = { provider: 'pingstream', baseURL: 'https://api.pingstream.online' };
const primary = { id: 'a'.repeat(22), name: '写作', model: 'claude-sonnet-4-6', ...ping };
const secondary = { id: 'b'.repeat(22), name: '速记', model: 'claude-haiku-4-5', ...ping };
const choose = (item) => '切换到「' + item.model + '」';
const edit = (item) => '编辑「' + item.model + '」';
function withoutEndpoints(form) {
  for (const node of nodes(form)) {
    for (const text of [node.text, node.title, node['aria-label'], node.value]) {
      assert.doesNotMatch(String(text ?? ''), /https?:\/\/|example\.com|pingstream\.online|服务器|转发/i);
    }
  }
}
const connection = ({ id, provider, baseURL, model }) => ({ profileId: id, provider, baseURL, model, sessionTag: account.sessionTag });
function linked(active, profiles = [primary, secondary]) {
  return { sessionTag: account.sessionTag, linked: true, configured: Boolean(active), profiles, ...(active && connection(active)) };
}

function protocol(find, value) {
  const control = find('agent-profile-protocol');
  control.onChange({ currentTarget: { value } });
}

const gateway = { provider: 'openai', baseURL: 'https://models.example.com/team/v1', model: 'org/model:fast' };
const east = { ...gateway, id: 'e'.repeat(22) };
const west = { ...gateway, id: 'w'.repeat(22), baseURL: 'https://west.example.com/v1' };

test('同名模型隐藏服务地址，以协议和序号区分，切换和编辑仍指向对应配置', async (t) => {
  const saves = [], queries = [];
  const { create, find, submit, local, session } = setup(t, async (config) => {
    queries.push(config);
    return [gateway.model];
  }, async (change) => {
    saves.push(change);
    return linked(change.action === 'profile-select' ? west : east, [east, west]);
  });
  const settings = create();
  settings.setAccount(linked(east, [{ ...east, name: '旧别名', apiKey }, west]));
  settings.open();
  assert.equal(find('agent-provider').children[0].text, 'Alinko 账号');
  const first = { model: east.model + ' · OpenAI #1' };
  const second = { model: west.model + ' · OpenAI #2' };
  assert.equal(find(choose(first))['aria-pressed'], true);
  assert.equal(find(choose(second))['aria-pressed'], false);
  withoutEndpoints(find('form'));
  assert.ok(!nodes(find('form')).some((node) => node.text?.includes('旧别名')));
  await find(choose(second)).onClick();
  assert.deepEqual(settings.get(), connection(west));
  settings.open();
  find(edit(first)).onClick();
  assert.equal(find('agent-profile-url').value, east.baseURL);
  assert.equal(find('agent-profile-protocol').value, east.provider);
  assert.equal(find('agent-profile-key').value, '');
  assert.equal(find('agent-profile-name'), undefined);
  await find('拉取模型').onClick();
  assert.deepEqual(queries, [connection(east)]);
  await submit();
  assert.deepEqual(saves.map(({ action, input }) => ({ action, input })), [
    { action: 'profile-select', input: { id: west.id } }, { action: 'profile-save', input: east },
  ]);
  assert.deepEqual(settings.get(), connection(east));
  assert.equal(local.size + session.size, 0);
});

test('模型和地址都相同时仅在列表补充协议和序号，新增时能区分同地址的不同密钥', (t) => {
  const { create, find } = setup(t);
  const settings = create();
  const copy = { ...east, id: 'c'.repeat(22) };
  const alternative = { ...east, provider: 'anthropic', id: 'a'.repeat(22) };
  settings.setAccount(linked(east, [east, copy, alternative]));
  settings.open();
  for (const label of ['OpenAI #1', 'OpenAI #2', 'Anthropic']) {
    assert.ok(find('切换到「' + east.model + ' · ' + label + '」'));
  }
  find('新增配置').onClick();
  const options = find('agent-key-source').children.slice(1);
  assert.deepEqual(options.map((p) => p.value), [east.id, copy.id]);
  assert.notEqual(options[0].text, options[1].text);
});

test('新增配置只列同地址同协议的密钥，变更地址或协议后清空输入并中止旧请求', async (t) => {
  const same = { ...east, model: 'other', id: 's'.repeat(22) };
  const anthropic = { ...east, provider: 'anthropic', id: 'a'.repeat(22) };
  const profiles = [east, west, same, anthropic];
  const saves = [], previews = [], queries = [];
  let finish;
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    previews.push({ path, body: JSON.parse(init.body), signal: init.signal });
    if (previews.length === 1) return new Promise((resolve) => { finish = resolve; });
    return Response.json({ data: [{ id: gateway.model }] });
  });
  const { create, find, input, submit, local, session } = setup(t, async (config) => {
    queries.push(config);
    return [gateway.model];
  }, async ({ input }) => {
    saves.push(input);
    return linked(anthropic, profiles);
  });
  const settings = create();
  settings.setAccount(linked(east, profiles));
  settings.open({ manage: true, create: true });
  const options = () => find('agent-key-source').children.map((node) => node.value);
  assert.deepEqual(options(), ['', east.id, same.id]);
  assert.equal(find('agent-key-source').value, east.id);
  input('profile-url', west.baseURL + '/chat/completions');
  assert.deepEqual(options(), ['', west.id]);
  assert.equal(find('agent-key-source').value, '');
  input('profile-key', 'new-api-key');
  const pending = find('拉取模型').onClick();
  input('profile-url', east.baseURL);
  assert.equal(previews[0].signal.aborted, true);
  assert.equal(find('agent-profile-key').value, '');
  finish(Response.json({ data: [{ id: 'stale' }] }));
  await pending;
  assert.equal(find('agent-model-choices').hidden, true);
  input('profile-key', 'discard-this-key');
  protocol(find, 'anthropic');
  assert.deepEqual(options(), ['', anthropic.id]);
  assert.equal(find('agent-key-source').value, '');
  assert.equal(find('agent-profile-key').value, '');
  input('profile-url', east.baseURL + '/messages/');
  await find('拉取模型').onClick();
  assert.deepEqual(previews.map(({ path, body }) => ({ path, body })), [
    { path: '/api/agent/custom/preview-models', body: { baseURL: west.baseURL, provider: 'openai', apiKey: 'new-api-key' } },
    { path: '/api/agent/custom/preview-models', body: { baseURL: east.baseURL, provider: 'anthropic', apiKey: '' } },
  ]);
  assert.equal(queries.length, 0);
  input('model', gateway.model);
  await submit();
  assert.deepEqual(saves, [{ ...gateway, provider: 'anthropic', apiKey: '' }]);
  assert.equal(local.size + session.size, 0);
});

test('编辑已有模型切换协议时不沿用原配置 ID 试拉，保存时显式清空旧服务密钥', async (t) => {
  const previews = [], saves = [], queries = [];
  const moved = { ...east, id: 'z'.repeat(22), provider: 'anthropic' };
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    previews.push({ path, data: JSON.parse(init.body) });
    return Response.json({ data: [{ id: east.model }] });
  });
  const { create, find, submit } = setup(t, async (config) => {
    queries.push(config);
    return [east.model];
  }, async ({ input }) => {
    saves.push(input);
    return linked(moved, [moved]);
  });
  const settings = create();
  settings.setAccount(linked(east, [east]));
  settings.open();
  find(edit(east)).onClick();
  protocol(find, 'anthropic');
  await find('拉取模型').onClick();
  assert.equal(queries.length, 0);
  assert.deepEqual(previews, [{ path: '/api/agent/custom/preview-models',
    data: { baseURL: east.baseURL, provider: 'anthropic', apiKey: '' } }]);
  await submit();
  assert.deepEqual(saves, [{ ...east, provider: 'anthropic', apiKey: '' }]);
  assert.deepEqual(settings.get(), connection(moved));
});

test('关联空账号直接新增，删除最后一项后不会自动改用另一个直连服务', async (t) => {
  const calls = [];
  const { create, find, input, submit } = setup(t, undefined, async (request) => {
    calls.push(request);
    return request.action === 'profile-save' ? linked(primary, [primary]) : linked(null, []);
  });
  const settings = create();
  settings.setAccount(linked(null, []));
  settings.open();
  assert.equal(find('agent-profile-name'), undefined);
  assert.equal(find('agent-profile-url').value, '');
  assert.equal(find('agent-model').value, '');
  assert.equal(find('agent-profile-protocol').value, 'openai');
  assert.equal(find('agent-profile-key').value, '');
  await submit();
  assert.equal(calls.length, 0);
  switchTo(find, 'local');
  input('base-url', baseURL);
  input('model', model);
  input('api-key', apiKey);
  await submit();
  settings.open({ manage: true, create: true });
  input('profile-url', ping.baseURL);
  protocol(find, 'anthropic');
  input('profile-key', 'mock-pingstream-key');
  input('model', primary.model);
  await submit();
  assert.deepEqual(calls[0].input, { ...ping, model: primary.model, apiKey: 'mock-pingstream-key' });
  settings.open();
  find(edit(primary)).onClick();
  find('删除配置').onClick();
  await submit();
  assert.equal(settings.get(), null);
  assert.equal(find('agent-profile-key').value, '');
  assert.equal(find('agent-provider').disabled, false);
  switchTo(find, 'local');
  assert.equal(find('agent-model').value, model);
});

test('配置列表标出当前项，点击切换，新增可复用指定密钥且只传配置 ID', async (t) => {
  const saves = [], queries = [];
  const added = { id: 'c'.repeat(22), model: 'claude-opus-4-6', ...ping };
  const { create, find, submit, local, session } = setup(t, async (config) => {
    queries.push(config);
    return [added.model];
  }, async (payload) => {
    saves.push(payload);
    return payload.action === 'profile-select' ? linked(secondary) : linked(added, [primary, secondary, added]);
  });
  const settings = create();
  settings.setAccount({ ...linked(primary, [{ ...primary, apiKey }, secondary]), apiKey });
  settings.open();
  assert.equal(find(choose(primary))['aria-pressed'], true);
  const pick = find(choose(secondary));
  assert.equal(pick['aria-pressed'], false);
  assert.equal(find('agent-profile-key'), undefined);
  await pick.onClick();
  assert.equal(find('form'), undefined);
  assert.deepEqual(settings.get(), connection(secondary));

  settings.open();
  find('新增配置').onClick();
  assert.equal(find('agent-profile-url').value, ping.baseURL);
  assert.equal(find('agent-profile-protocol').value, 'anthropic');
  assert.equal(find('agent-model').value, '');
  assert.equal(find('agent-profile-name'), undefined);
  assert.equal(find('agent-key-source').value, secondary.id);
  find('agent-key-source').onChange({ currentTarget: { value: primary.id } });
  await find('拉取模型').onClick();
  assert.equal(queries[0].profileId, primary.id);
  assert.equal(queries[0].apiKey, undefined);
  const choices = find('agent-model-choices');
  choices.onChange({ currentTarget: { value: added.model } });
  await submit();
  assert.deepEqual(saves, [
    { action: 'profile-select', input: { id: secondary.id }, sessionTag: account.sessionTag },
    { action: 'profile-save', input: { ...ping, model: added.model, copyFrom: primary.id }, sessionTag: account.sessionTag },
  ]);
  assert.deepEqual(settings.get(), connection(added));
  assert.equal(local.size + session.size, 0);
});

test('编辑留空保留原密钥，取消删除不发请求，确认后回到列表并展示回退配置', async (t) => {
  const saves = [];
  const revised = { ...primary, model: 'claude-opus-4-6' };
  const { create, find, input, submit, local, session } = setup(t, undefined, async (payload) => {
    saves.push(payload);
    return payload.action === 'profile-save' ? linked(revised, [revised, secondary]) : linked(secondary, [secondary]);
  });
  const settings = create();
  settings.setAccount(linked(primary));
  settings.open();
  find(edit(primary)).onClick();
  assert.equal(find('agent-profile-name'), undefined);
  assert.equal(find('agent-profile-url').value, primary.baseURL);
  assert.equal(find('agent-model').value, primary.model);
  assert.equal(find('agent-profile-key').value, '');
  input('model', revised.model);
  await submit();
  assert.deepEqual(saves, [{ action: 'profile-save', input: { ...ping, id: primary.id, model: revised.model }, sessionTag: account.sessionTag }]);
  settings.open();
  find(edit(revised)).onClick();
  find('删除配置').onClick();
  assert.equal(find('submit').text, '确认删除');
  assert.ok(nodes(find('form')).some((node) => node.text?.includes('删除后将使用「' + secondary.model + '」')));
  withoutEndpoints(find('form'));
  find('取消').onClick();
  assert.equal(saves.length, 1);
  assert.equal(find('agent-model').value, revised.model);
  find('删除配置').onClick();
  await submit();
  assert.deepEqual(saves[1], { action: 'profile-delete', input: { id: primary.id }, sessionTag: account.sessionTag });
  assert.equal(find(edit(revised)), undefined);
  assert.equal(find(choose(secondary))['aria-pressed'], true);
  assert.equal(settings.get().profileId, secondary.id);
  assert.equal(local.size + session.size, 0);
});

test('账号配置试拉与已保存配置按状态区分密钥、路径、限流和服务故障，绝不回显响应正文', async (t) => {
  let status;
  t.mock.method(globalThis, 'fetch', async () => new Response(apiKey, { status }));
  const { create, find, input } = setup(t, async () => { throw Object.assign(new Error(apiKey), { status }); });
  const settings = create();
  settings.setAccount(linked(primary, [primary]));
  settings.open({ manage: true });
  find(edit(primary)).onClick();
  for (const key of ['', apiKey]) {
    input('profile-key', key);
    for (const [code, expected] of [[401, /拒绝访问/], [404, /版本路径/], [429, /限流/], [502, /暂时不可用/]]) {
      status = code;
      await find('拉取模型').onClick();
      const notice = find('agent-settings-notice').text;
      assert.match(notice, expected);
      assert.equal(notice.includes(apiKey), false);
      assert.equal(settings.get().profileId, primary.id);
    }
  }
});

test('首次配置使用新密钥试拉，保存前不激活，提交后不回填或写入浏览器存储', async (t) => {
  const previews = [], saves = [];
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    previews.push({ path, init });
    return Response.json({ data: [{ id: secondary.model }, { id: primary.model }, { id: primary.model }] });
  });
  const { create, find, input, submit, local, session } = setup(t, undefined, async (payload) => {
    saves.push(payload);
    return linked(primary, [primary]);
  });
  const settings = create();
  settings.setAccount(linked(null, []));
  settings.open({ manage: true, create: true });
  assert.equal(find('agent-model').value, '');
  input('profile-url', ping.baseURL);
  protocol(find, 'anthropic');
  input('profile-key', 'tiny');
  await find('拉取模型').onClick();
  assert.equal(previews.length, 0);
  input('profile-key', apiKey);
  await find('拉取模型').onClick();
  const [{ path, init }] = previews;
  assert.equal(path, '/api/agent/pingstream/preview-models');
  assert.equal(init.method, 'POST');
  assert.equal(init.credentials, 'same-origin');
  assert.equal(init.redirect, 'error');
  assert.deepEqual(init.headers, { 'Content-Type': 'application/json', 'X-Quicker-Session': account.sessionTag });
  assert.deepEqual(JSON.parse(init.body), { apiKey });
  assert.deepEqual(find('agent-model-choices').children.slice(1).map((item) => item.text), [secondary.model, primary.model]);
  assert.equal(settings.get(), null);
  assert.equal(saves.length, 0);
  input('model', primary.model);
  await submit();
  assert.deepEqual(saves, [{ action: 'profile-save', sessionTag: account.sessionTag,
    input: { ...ping, model: primary.model, apiKey } }]);
  assert.deepEqual(settings.get(), connection(primary));
  settings.open();
  find(edit(primary)).onClick();
  assert.equal(find('agent-profile-key').value, '');
  assert.equal(local.size + session.size, 0);
});

test('取消新增清空临时密钥并中断试拉，切换账号时忽略旧配置的延迟保存回执', async (t) => {
  let pendingSignal, finishPreview, finishSave, writes = 0;
  t.mock.method(globalThis, 'fetch', (_, init) => {
    pendingSignal = init.signal;
    return new Promise((resolve) => { finishPreview = resolve; });
  });
  const { create, find, input, submit, local, session } = setup(t, undefined, async () => {
    writes++;
    return new Promise((resolve) => { finishSave = resolve; });
  });
  const settings = create();
  settings.setAccount(linked(primary));
  settings.open({ manage: true, create: true });
  input('key-source', '');
  input('profile-key', apiKey);
  const request = find('拉取模型').onClick();
  find('取消').onClick();
  assert.equal(find('agent-profile-key'), undefined);
  assert.equal(pendingSignal.aborted, true);
  finishPreview(Response.json({ data: [{ id: 'stale' }] }));
  await request;
  assert.equal(find('agent-model-choices').hidden, true);
  assert.equal(writes, 0);
  find(edit(primary)).onClick();
  input('model', 'claude-opus-4-6');
  const save = submit();
  await submit();
  assert.equal(writes, 1);
  settings.setAccount({ ...linked(secondary, [secondary]), sessionTag: 'other-session' });
  settings.open();
  finishSave(linked(primary));
  await save;
  assert.equal(find(edit(primary)), undefined);
  assert.equal(settings.get().profileId, secondary.id);
  assert.equal(settings.get().sessionTag, 'other-session');
  assert.equal(local.size + session.size, 0);
});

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
  find('checkbox').onChange({ currentTarget: { checked: true } });
  await submit();
  const snapshot = () => [[...local], [...session]];
  const stored = snapshot();
  settings.setAccount({ ...account, apiKey: 'ignored-test-key' });
  assert.equal(changes(), 2);
  assert.deepEqual(settings.get(), account);
  settings.open();
  assert.equal(find('agent-provider').value, 'pingstream');
  assert.equal(find('agent-account-url'), undefined);
  withoutEndpoints(find('form'));
  assert.match(find('agent-provider').children[0].text, /Alinko · PingStream/);
  assert.match(find('agent-settings-info').text, /已关联的 Alinko 账号.*加密.*PingStream/);
  assert.equal(find('agent-api-key'), undefined);
  assert.equal(find('agent-model').value, account.model);
  await find('拉取模型').onClick();
  assert.deepEqual(calls.pop(), account);
  const choices = find('agent-model-choices');
  choices.onChange({ currentTarget: { value: 'another-model' } });
  switchTo(find, 'local');
  assert.equal(find('agent-model-choices').hidden, true);
  assert.equal(find('agent-model').value, model);
  assert.equal(find('agent-api-key').value, '');
  assert.equal(find('checkbox').checked, true);
  await find('拉取模型').onClick();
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
  let query = find('拉取模型').onClick();
  switchTo(find, 'local');
  assert.equal(signal.aborted, true);
  finish(['stale']);
  await query;
  assert.equal(find('agent-model-choices').hidden, true);
  switchTo(find, 'pingstream');
  query = find('拉取模型').onClick();
  settings.setAccount(null);
  assert.equal(signal.aborted, true);
  finish(['stale']);
  await query;
  assert.equal(find('form'), undefined);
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
  await find('拉取模型').onClick();
  assert.match(find('agent-settings-notice').text, /无法获取.*模型列表/);
  assert.equal(find('agent-settings-notice').text.includes(apiKey), false);
  input('model', '  ');
  await submit();
  assert.equal(saves, 0);
  input('model', 'new-model');
  await submit();
  assert.match(find('agent-settings-notice').text, /未能保存/);
  assert.equal(find('agent-settings-notice').text.includes(apiKey), false);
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
  await find('拉取模型').onClick();
  for (const [lang, encryption] of [['en', 'encrypted'], ['ja', '暗号化'], ['ko', '암호화'], ['zh-CN', '加密']]) {
    await setLocale(lang);
    settings.refreshLanguage();
    assert.ok(find('agent-settings-info').text.includes(encryption));
    assert.match(find('agent-settings-info').text, /Alinko.*PingStream/);
    withoutEndpoints(find('form'));
    assert.match(find('agent-provider').children[0].text, /Alinko · PingStream/);
    assert.equal(find('agent-provider').value, 'pingstream');
    assert.equal(find('agent-model').value, '模型服务');
    assert.equal(find('agent-model-choices').children[1].text, '模型服务');
    assert.deepEqual(settings.get(), account);
  }
});
