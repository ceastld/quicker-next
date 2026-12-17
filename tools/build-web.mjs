import { rollup } from 'rollup';
import { build, transform } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const require = createRequire(import.meta.url);

export async function renderShell(dir = root) {
  const output = resolve(dir, '../output/web/workbench-' + process.pid + '.cjs');
  await build({
    entryPoints: [join(dir, 'Workbench.jsx')], bundle: true, platform: 'node', packages: 'external',
    jsx: 'automatic', outfile: output,
  });
  delete require.cache[output];
  const { Workbench } = require(output);
  return renderToString(createElement(Workbench));
}

// 只在构建机运行。先写入带指纹的资源，再原子切换 HTML，已打开的标签页仍可加载旧分块。
export async function buildWeb(dir = root) {
  const out = join(dir, 'dist');
  await mkdir(out, { recursive: true });
  const assets = {};
  async function emit(name, bytes) {
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    const file = name.replace(/\.(\w+)$/, '-' + hash + '.$1');
    await writeFile(join(out, file), bytes);
    assets[name] = '/dist/' + file;
  }
  const files = await readdir(join(dir, 'assets'));
  for (const name of files.filter(n => /\.(json|woff2)$/.test(n))) {
    await emit(name, await readFile(join(dir, 'assets', name)));
  }
  for (const [bundle, list] of Object.entries({
    main: ['style', 'viewer', 'explorer', 'scenes', 'syntax', 'agent', 'agent-settings', 'alinko',
      'agent-home', 'agent-picker', 'agent-preview', 'agent-live'],
    editor: ['studio', 'program-save', 'step-dialog', 'step-commands', 'operation-form', 'command-form',
      'panels', 'panel-manager', 'key-editor', 'process-picker', 'appearance-fields', 'release', 'manifest'],
    mcp: ['mcp'],
  })) {
    const styles = await Promise.all(list.map(name => readFile(join(dir, name + '.css'), 'utf8')));
    const css = styles.join('\n').replace(/\/assets\/([\w-]+\.woff2)/g, (_, file) => assets[file]);
    await emit(bundle + '.css', (await transform(css, { loader: 'css', minify: true })).code);
  }
  await emit('theme.js', (await transform(await readFile(join(dir, 'theme.js'), 'utf8'), { minify: true })).code);
  const { metafile, outputFiles } = await build({
    write: false, logOverride: { 'commonjs-variable-in-esm': 'silent' },
    absWorkingDir: dir, entryPoints: ['entry.jsx'], outdir: 'dist', bundle: true, minify: true, splitting: true,
    target: 'es2022', entryNames: '[name]-[hash]', chunkNames: '[name]-[hash]', format: 'esm', jsx: 'automatic',
    define: { __ASSETS__: JSON.stringify(assets) }, metafile: true, legalComments: 'inline',
  });
  const outputs = metafile.outputs;
  const entry = Object.keys(outputs).find(key => outputs[key].entryPoint === 'entry.jsx');
  const eager = new Set([entry]);
  for (const name of eager) {
    for (const item of outputs[name].imports) if (item.kind === 'import-statement') eager.add(item.path);
  }
  // esbuild 会按导入关系拆出很多仅几 KB 的共享块。把首屏依赖合并，动态入口保持独立。
  const modules = new Map(outputFiles.map(file => [basename(file.path), file.text]));
  const startup = new Set([...eager].map(name => basename(name)));
  const bundle = await rollup({
    input: basename(entry),
    plugins: [{
      name: 'web-chunks',
      resolveId: name => basename(name),
      load: name => modules.get(name),
    }],
  });
  const { output } = await bundle.write({
    dir: out, format: 'es', compact: true, entryFileNames: 'app-[hash].js', chunkFileNames: '[name]-[hash].js',
    hashCharacters: 'hex', manualChunks: id => startup.has(id) ? 'app' : undefined,
  });
  await bundle.close();
  const main = output.find(item => item.isEntry);
  const links = [
    '<link rel="preload" as="script" href="' + assets['theme.js'] + '">',
    '<link rel="preload" as="style" href="' + assets['main.css'] + '">',
    ...[main.fileName, ...main.imports].map(name => '<link rel="modulepreload" href="/dist/' + name + '">'),
    ...files.filter(name => /^(fa-glyphs|qk-icons|resource-icons)\.json$/.test(name))
      .map(name => '<link rel="preload" as="fetch" crossorigin href="' + assets[name] + '">'),
    '<link rel="preload" as="font" type="font/woff2" crossorigin href="' + assets['fa-home.woff2'] + '">',
    '<script src="' + assets['theme.js'] + '"></script>',
    '<link rel="stylesheet" href="' + assets['main.css'] + '">',
    '<script type="module" src="/dist/' + main.fileName + '"></script>',
  ];
  const html = (await readFile(join(dir, 'index.html'), 'utf8'))
    .replace('<!--assets-->', links.join('\n  ')).replace('<!--workspace-->', await renderShell(dir));
  const temp = join(out, 'index-' + process.pid + '.tmp');
  await writeFile(temp, html);
  await rename(temp, join(out, 'index.html'));
  return { outputs, eager, html, output };
}

if (import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)) await buildWeb();
