import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';

const result = await build({
  entryPoints: ['agent/worker.mjs'], outfile: 'public/agent-worker.js',
  platform: 'browser', format: 'esm', bundle: true, minify: true,
  target: ['es2022'], legalComments: 'inline', metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  banner: { js: '/* 由 npm run build:agent 生成。依赖许可见 /assets/agent-LICENSE.txt */' },
});
const roots = new Set();
for (const [name, entry] of Object.entries(result.metafile.outputs['public/agent-worker.js'].inputs)) {
  const root = /^node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(name)?.[1];
  if (root && entry.bytesInOutput > 0) roots.add(root);
}
const notices = [];
for (const root of [...roots].sort()) {
  const folder = 'node_modules/' + root + '/';
  const meta = JSON.parse(await readFile(folder + 'package.json', 'utf8'));
  const license = await readFile(folder + 'LICENSE', 'utf8').catch(async () => {
    if (root === '@ai-sdk/provider-utils') return readFile('node_modules/ai/LICENSE', 'utf8');
    return readFile(folder + 'LICENSE.md', 'utf8');
  });
  notices.push(root + ' ' + meta.version + ' (' + meta.license + ')\n' + license.trim());
}
await writeFile('public/assets/agent-LICENSE.txt', notices.join('\n\n') + '\n');
console.log('Agent Worker built:', [...roots].join(', '));
