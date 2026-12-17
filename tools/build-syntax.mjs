import { readFile, writeFile } from 'node:fs/promises';

// 仅引入本机语法表，不启用自动扫描 DOM、全局变量或远程加载。
const files = ['core', 'markup', 'clike', 'csharp', 'javascript', 'typescript', 'jsx', 'tsx',
  'json', 'python', 'basic', 'vbnet', 'powershell', 'batch', 'bash', 'ruby'];
const read = (name) => readFile(new URL('../node_modules/prismjs/' + name, import.meta.url), 'utf8');
const license = await read('LICENSE');
const sources = await Promise.all(files.map((name) => read('components/prism-' + name + '.min.js')));
await writeFile(new URL('../public/prism.js', import.meta.url), [
  '/* 由 npm run build:syntax 生成，来自 prismjs。\n' + license + '*/',
  'const window = undefined, global = undefined, WorkerGlobalScope = undefined;',
  ...sources, 'export default Prism;', '',
].join('\n'));
