import { readFile, readdir, writeFile } from 'node:fs/promises';

// 简体中文原文是稳定的查询键。离线导入的目录译文优先级最低，通用 UI 术语最高。
const folder = new URL('./i18n/', import.meta.url);
const files = (await readdir(folder)).filter((file) => file.endsWith('.tsv'));
const order = ['catalog', 'modules', 'help', 'errors', 'resources', 'studio', 'agent', 'workspace', 'core',
  'alinko', 'ping-settings', 'account-models', 'model-profiles', 'appearance-fields', 'process-picker', 'key-editor', 'parameter-menu',
  'page-management', 'panel-manager', 'panel-errors', 'page-save', 'action-deletion', 'action-manager',
  'agent-home', 'agent-picker', 'step-completion', 'agent-workspace', 'agent-design', 'agent-live', 'agent-chat', 'program-save'];
const byPriority = (file) => order.indexOf(file.slice(0, -4));
const dictionaries = ['en', 'ja', 'ko'].map(() => Object.create(null));
const params = (s) => JSON.stringify(s.match(/\{\d+\}/g)?.sort() ?? []);
for (const file of files.sort((a, b) => byPriority(a) - byPriority(b))) {
  const lines = (await readFile(new URL(file, folder), 'utf8')).split(/\r?\n/);
  const seen = new Set();
  for (const [i, line] of lines.entries()) {
    if (!line) continue;
    const [key, ...translations] = line.split('\t').map((s) => s.replace(/\\([\\nrt])/g, (_, code) => ({ n: '\n', r: '\r', t: '\t', '\\': '\\' })[code]));
    if (!key || translations.length !== 3 || seen.has(key) || translations.some((v) => !v.trim()
      || (file !== 'catalog.tsv' && params(v) !== params(key)))) {
      throw new Error(file + ':' + (i + 1) + ' 请检查重复条目、翻译和占位符 ' + key);
    }
    seen.add(key);
    translations.forEach((value, index) => { dictionaries[index][key] = value; });
  }
}
const languages = ['en', 'ja', 'ko'];
for (const [index, code] of languages.entries()) {
  const data = JSON.stringify(dictionaries[index]) + '\n';
  await writeFile(new URL('../public/assets/locale-' + code + '.json', import.meta.url), data);
  console.log(code, Object.keys(dictionaries[index]).length, '条', Buffer.byteLength(data), '字节');
}
