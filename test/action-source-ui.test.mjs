import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { transform } from 'esbuild';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const file = new URL('../public/ManifestReview.jsx', import.meta.url);
const require = createRequire(file);
const { code } = await transform(await readFile(file, 'utf8'), { loader: 'jsx', jsx: 'automatic', format: 'esm' });
const source = code.replace(/from "([^"]+)"/g, (_, spec) => 'from "' + pathToFileURL(require.resolve(spec)).href + '"');
const { SourceFile, Preview } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const render = (Component, props) => renderToStaticMarkup(h(Component, props));

test('源码在本地核对，编译后分别展示原文、可下载的请求和替换范围，所有内容按文本显示', () => {
  const input = { version: '1.2.3', changeLog: '升级至 {{version}}', actions: [{ actionId: 'one' }] };
  const before = render(SourceFile, { input });
  assert.match(before, /源码发送到服务器/);
  assert.doesNotMatch(before, /编译后的更新文件/);
  const compiled = { actions: [{ steps: [{ stepRunnerKey: 'sys:notify', note: '<script>不应执行<\/script>' }] }] };
  const after = render(SourceFile, { input, compiled, warnings: ['检查 <img>'] });
  assert.match(after, /Quicker 2\.x/);
  assert.match(after, /替换标记动作的全部步骤/);
  assert.match(after, /查看动作源码[\s\S]*\{\{version\}\}[\s\S]*查看编译后的更新文件[\s\S]*sys:notify/);
  assert.match(after, /&lt;script&gt;/);
  assert.match(after, /检查 &lt;img&gt;/);
  assert.doesNotMatch(after, /<script>|<img>/);
});

test('源码预览和发布前复核区分步骤、变量与宿主更新，截止版本和跳过项不会混入待发布列表', () => {
  const actions = ['one', 'two', 'three'].map((actionId) => ({ actionId, sharedActionId: 'share-' + actionId }));
  const data = {
    source: { version: '1.2.3.0', actions: [{ actionId: 'two', lastVersion: '1.2.3.0' }] },
    actions, items: actions.map(({ actionId: title }) => ({ title, key: '1:' + title, revision: 4 })), changed: [],
    patches: [{ actionId: 'one', steps: [{}] }, { actionId: 'two', defaults: { v: '1.2.3.0' } },
      { actionId: 'three', clipHost: { version: '1.2.3.0' } }],
    skipped: [{ actionId: 'previous', lastVersion: '1.2.2.0' }], choices: [{ id: 'previous', title: '旧版' }],
  };
  const preview = render(Preview, data);
  assert.match(preview, /替换全部步骤.*仅更新变量默认值.*最后一次更新.*宿主版本 1.2.3.0 · 保留原步骤/);
  assert.match(preview, /已跳过 1 个动作.*旧版.*1.2.2.0/);
  const ready = render(Preview, { ...data, phase: 'ready', skipped: undefined });
  assert.doesNotMatch(ready, /RaiShot|旧版|已跳过/);
  assert.match(ready, /分享.*share-one.*share-two.*share-three/);
});
