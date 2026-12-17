import { renderShell } from '../tools/build-web.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { locale, setLocale, t, preferredLanguage, localizedCatalog, sourceLabel, languages } from '../public/i18n.js';
import { displayPath, kinds, makeViewer, variableTypes } from '../public/model.js';
import { openDocument, newAction } from '../public/studio-model.js';
import { compileProposal } from '../public/agent-plan.js';

const read = (file) => readFile(new URL('../public/' + file, import.meta.url), 'utf8');
const catalog = JSON.parse(await read('assets/step-catalog.json'));
const bundles = Object.fromEntries(await Promise.all(['en', 'ja', 'ko'].map(async (code) =>
  [code, JSON.parse(await read('assets/locale-' + code + '.json'))])));
const supported = ['zh-CN', 'en', 'ja', 'ko'];
function serve(t) {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'omit');
    const code = /^\/assets\/locale-(en|ja|ko)\.json$/.exec(url)?.[1];
    assert.ok(code);
    return Response.json(bundles[code]);
  });
  t.after(() => setLocale('zh-CN'));
}

test('四语共用词条，页面和全部目录显示字段都有本地化资源', async () => {
  assert.deepEqual(Object.keys(languages), supported);
  const required = new Set(['步骤 {0} · {1}', '当前流程', '选中的步骤', '移除上下文', '发送', '重新选择']);
  const html = await renderShell();
  assert.doesNotMatch(html, /WandMagic|agent-modes|agent-examples/);
  for (const [, body, attr] of html.matchAll(/>([^<]+)<|(?:title|placeholder|aria-label)="([^"]+)"/g)) {
    const key = (body ?? attr).trim();
    // 语言名称按各自的原文展示，菜单标题由多个译文拼接。
    if (Object.values(languages).includes(key)) continue;
    if (key.startsWith('语言 · ')) required.add('语言');
    else if (key.startsWith('主题 · ')) required.add('主题');
    else required.add(key);
  }
  for (const entry of Object.values(catalog)) {
    required.add(entry.name);
    required.add(entry.description?.trim());
    for (const dir of ['input', 'output']) {
      for (const def of entry[dir + 'Definitions'] ?? []) {
        required.add(def.name);
        required.add(def.description?.trim());
      }
      for (const options of Object.values(entry[dir + 'Enums'] ?? {})) {
        for (const label of Object.values(options)) required.add(label);
      }
    }
  }
  for (const [lang, messages] of Object.entries(bundles)) {
    assert.deepEqual(Object.keys(messages), Object.keys(bundles.en));
    const missing = [...required].filter((label) => /\p{Script=Han}/u.test(label) && !messages[label]?.trim());
    assert.deepEqual(missing, [], lang);
    for (const value of Object.values(messages)) {
      assert.doesNotMatch(value, /quicker automation software|界面文案|自動化ソフトウェアのインターフェース|인터페이스 문구/i);
    }
  }
});

test('模型来源和账号提示不包含部署地点、转发方式或主机地址', async (ctx) => {
  serve(ctx);
  const source = await read('agent.js');
  const disclosure = source.match(/const disclosure = ([^;]+);/)?.[1];
  assert.match(disclosure, /t\('Alinko 账号'\).*t\('本机配置'\)/s);
  assert.doesNotMatch(disclosure, /\.host|baseURL/);
  for (const lang of supported) {
    await setLocale(lang);
    for (const key of ['Alinko 账号', '本机配置', '按服务商要求保留 /v1 等路径。对话和相关动作内容会发送给所选模型服务。', '配置保存在已关联的 Alinko 账号下，密钥加密保存。对话和相关动作内容会发送给 PingStream。']) {
      if (lang !== 'zh-CN') assert.ok(bundles[lang][key]);
      assert.doesNotMatch(t(key), /https?:\/\/|宁波|Ningbo|寧波|닝보|服务器|转发|server|relay|サーバー|서버/i);
    }
  }
});

test('浏览器语言匹配与手动偏好、存储受限、超出范围与加载失败', async (ctx) => {
  assert.equal(preferredLanguage(['zh-Hans', 'en']), 'zh-CN');
  assert.equal(preferredLanguage(['fr', 'ja-JP']), 'ja');
  assert.equal(preferredLanguage(['ko-KR']), 'ko');
  assert.equal(preferredLanguage(['es']), 'zh-CN');
  assert.equal(await setLocale('../other', true), false);
  const calls = [];
  globalThis.localStorage = {
    getItem: () => calls.at(-1)?.[1], setItem: (k, v) => calls.push([k, v]),
  };
  ctx.after(() => { delete globalThis.localStorage; });
  const request = ctx.mock.method(globalThis, 'fetch', async () => Response.json(bundles.ko));
  await setLocale('ko', true);
  assert.equal(preferredLanguage(['en-GB']), 'ko');
  request.mock.mockImplementation(async () => new Response('', { status: 503 }));
  await assert.rejects(setLocale('ja', true));
  assert.equal(locale(), 'ko');
  assert.equal(calls.length, 1);
  globalThis.localStorage.setItem = () => { throw new Error('private'); };
  await setLocale('zh-CN', true);
  assert.equal(locale(), 'zh-CN');
});

test('切换语言只影响显示，不翻译用户名称和参数，不改变任何 v2 文档、枚举或变量绑定', async (ctx) => {
  serve(ctx);
  const raw = newAction(true);
  raw.presentation.title = '保存草稿';
  raw.operationPayload.steps[0].note = '选中的步骤';
  const doc = openDocument(JSON.stringify(raw), { type: 1 }, catalog);
  const original = doc.serialize();
  const expected = { 'zh-CN': '动作', en: 'Action', ja: 'アクション', ko: '동작' };
  for (const lang of [...supported, 'zh-CN']) {
    await setLocale(lang);
    const localized = localizedCatalog(catalog);
    const flow = doc.model(localized).scopes[0];
    assert.equal(kinds[1].name, expected[lang]);
    assert.equal(flow.variables[0].name, '选中文本');
    assert.equal(flow.variables[0].type, variableTypes[0][1]);
    assert.equal(flow.name, '保存草稿');
    assert.equal(flow.steps[0].name, t('获取选中的文本'));
    assert.equal(flow.steps[0].note, '选中的步骤');
    assert.equal(flow.steps[1].branches[1].steps[0].path, '2·否则.1');
    assert.equal(displayPath('2·否则.1'), '2·' + t('否则') + '.1');
    assert.equal(doc.serialize(), original);
    const runner = localized['sys:openurl'];
    assert.equal(sourceLabel(runner.name), '打开网址');
    assert.deepEqual(Object.keys(runner.inputEnums.browser), Object.keys(catalog['sys:openurl'].inputEnums.browser));
    assert.equal(runner.inputDefinitions[0].key, 'url');
    assert.equal(catalog['sys:openurl'].name, '打开网址');
    const unsafe = '$& {1} <script>未保存</script>';
    assert.ok(t('关闭 {0}', unsafe).includes(unsafe));
    const proposal = compileProposal({ title: '保存草稿', steps: [
      { runner: 'sys:notify', inputs: { msg: '当前流程' } },
    ] }, catalog);
    const action = makeViewer({ type: 1 }, { steps: proposal.steps }, localized);
    assert.equal(action.scopes[0].steps[0].inputs.find((x) => x.key === 'msg').value, '当前流程');
  }
});
