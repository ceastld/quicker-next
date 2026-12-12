import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const [quicker, docs, fontawesome] = process.argv.slice(2);
if (!quicker || !docs || !fontawesome) {
  throw new Error('Usage: node tools/import-viewer-assets.mjs <Quicker root> <docs.getquicker.net root> <extracted Font Awesome Free package>');
}

const assets = new URL('../public/assets/', import.meta.url);
const readJson = async (path) => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
const save = (path, value) => writeFile(new URL(path, assets), JSON.stringify(value) + '\n');
await mkdir(assets, { recursive: true });

const steps = await readJson(join(docs, 'data/step-render/catalog.json'));
const modules = await readJson(join(docs, 'data/xaction/catalog.json'));
const runners = new Map(Object.entries(steps.runners).map(([key, value]) => [key.toLowerCase(), value]));
const fields = (entries = []) => entries.filter((entry) => typeof entry.key === 'string')
  .map(({ key, name, type, description, defaultValue, required, defaultHighlightType }) =>
  ({ key, name, type, description, defaultValue, required, defaultHighlightType }));
for (const module of modules.modules) {
  const key = module.key.toLowerCase();
  runners.set(key, {
    name: module.name,
    description: module.description,
    stepType: module.stepType,
    ...runners.get(key),
    helpLink: module.helpLink,
    inputDefinitions: fields(module.inputs),
    outputDefinitions: fields(module.outputs),
  });
}
await save('step-catalog.json', Object.fromEntries(runners));

const icons = await readJson(join(fontawesome, 'metadata/icon-families.json'));
const glyphs = Object.create(null);
const compact = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
for (const [name, icon] of Object.entries(icons)) {
  const styles = icon.familyStylesByLicense?.free.map((value) => value.style) ?? [];
  if (!styles.length || !icon.unicode) continue;
  const glyph = [parseInt(icon.unicode, 16), ...styles];
  glyphs[compact(name)] = glyph;
  for (const alias of icon.aliases?.names ?? []) glyphs[compact(alias)] ??= glyph;
}
await save('fa-glyphs.json', glyphs);
for (const name of ['fa-solid-900.woff2', 'fa-regular-400.woff2', 'fa-brands-400.woff2']) {
  await copyFile(join(fontawesome, 'webfonts', name), new URL(name, assets));
}
await copyFile(join(fontawesome, 'LICENSE.txt'), new URL('fontawesome-LICENSE.txt', assets));
await copyFile(join(quicker, 'QuickerPc/Quicker.Utilities/Images/Icons/qk-icons.json'), new URL('qk-icons.json', assets));
const resources = [];
for (const directory of ['Steps', 'Var']) {
  const from = join(quicker, 'QuickerPc/Quicker/Assets', directory);
  await mkdir(new URL(directory + '/', assets), { recursive: true });
  for (const file of (await readdir(from)).filter((name) => /^[\w-]+\.png$/i.test(name))) {
    const path = directory + '/' + file;
    resources.push(path);
    await copyFile(join(from, file), new URL(path, assets));
  }
}
await save('resource-icons.json', resources);
