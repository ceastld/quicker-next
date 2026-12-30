import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 从 server.mjs 的运行时依赖出发。不要遍历工作区、.data、node_modules 或全部 public 目录。
const runtime = [
  'LICENSE', 'server.mjs', 'account-models.mjs', 'action-deletion.mjs', 'action-manifest.mjs',
  'action-patch.mjs', 'action-service.mjs', 'action-source.mjs', 'action-update.mjs', 'agent-accounts.mjs', 'agent/module-search.mjs',
  'alinko-oidc.mjs', 'cache.mjs', 'compact-clip.mjs', 'custom-model-relay.mjs', 'feedback-client.mjs', 'feedback-service.mjs', 'first-share.mjs', 'manifest-session.mjs',
  'mcp-accounts.mjs', 'mcp-store.mjs', 'mcp.mjs', 'model-endpoint.mjs', 'model-transport.mjs',
  'page-service.mjs', 'panel-operations.mjs', 'panel-service.mjs', 'pingstream.mjs', 'program-changes.mjs',
  'program-service.mjs', 'publishing.mjs', 'quicker.mjs', 'release-verification.mjs', 'scenes.mjs',
  'sessions.mjs', 'vault.mjs',
  'public/agent-contract.js', 'public/agent-intent.js', 'public/agent-plan.js', 'public/assets.js', 'public/i18n.js',
  'public/model.js', 'public/module-search.js', 'public/panel-model.js', 'public/program-api.js', 'public/studio-model.js',
  'public/workspace-api.js', 'public/assets/step-catalog.json',
  // 独立的模型 Worker 和授权回调不经过首页的模块加载器。
  'public/agent-worker.js', 'public/alinko-callback.js', 'public/feedback.html', 'public/feedback.js', 'public/feedback.css',
  'public/assets/agent-LICENSE.txt', 'public/assets/fontawesome-LICENSE.txt',
  'public/assets/locale-en.json', 'public/assets/locale-ja.json', 'public/assets/locale-ko.json',
];

const root = fileURLToPath(new URL('../', import.meta.url));
function read(file) {
  const source = join(root, file);
  if (!lstatSync(source).isFile()) throw new Error('发布包只允许普通文件：' + file);
  return readFileSync(source);
}

// build:web 会为旧标签页保留旧版本。只沿本次 HTML、脚本和样式的引用收集文件。
// 构建工具将 public/assets 中的 JSON 和字体写入资源表，限制其名称以免夹带本地文件。
const asset = /^(?:fa-glyphs|step-catalog|locale-(?:en|ja|ko))-[a-f0-9]{16}\.json$/;
const font = /^fa-(?:home|brands-400|regular-400|solid-900)-[a-f0-9]{16}\.woff2$/;
const bundle = /^[\w-]+-(?:[a-f0-9]{8}|[a-f0-9]{16})\.(?:css|js)$/;

function packageSite(commit, output) {
  if (!/^[a-f0-9]{40}$/.test(commit) || !output?.endsWith('.tar.gz')) {
    throw new Error('用法：node deploy/package.mjs <完整 40 位提交 SHA> <输出路径.tar.gz>');
  }
  for (const folder of ['agent', 'public', 'public/assets', 'public/dist']) {
    if (!lstatSync(join(root, folder)).isDirectory()) throw new Error('发布目录不能是链接：' + folder);
  }
  const target = resolve(output);
  mkdirSync(dirname(target), { recursive: true });
  const stage = mkdtempSync(join(dirname(target), '.quicker-release-'));
  const files = [];
  function add(file, contents) {
    const path = join(stage, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
    files.push(file);
  }
  try {
    const { name, version, type, license, engines } = JSON.parse(read('package.json'));
    add('package.json', JSON.stringify({ name, version, type, license, engines, private: true, scripts: { start: 'node server.mjs' } }) + '\n');
    add('version.json', JSON.stringify({ commit }) + '\n');
    for (const file of runtime) add(file, read(file));

    const dist = new Set(['index.html']);
    for (const name of dist) {
      const file = 'public/dist/' + name;
      const contents = read(file);
      add(file, contents);
      if (!/\.(html|css|js)$/.test(name)) continue;
      for (const [, ref] of contents.toString().matchAll(/["'(](?:\.\/|\/dist\/)([\w-]+\.(?:js|css|json|woff2))["')]/g)) {
        if (!bundle.test(ref) && !asset.test(ref) && !font.test(ref)) throw new Error('未允许的构建资源：' + ref);
        dist.add(ref);
      }
    }
    if (![...dist].some(file => /^app-.*\.js$/.test(file))) throw new Error('缺少网页入口，请先执行 npm run build:web。');
    execFileSync('tar', ['-czf', 'site.tar.gz', '--', ...files], { cwd: stage });
    renameSync(join(stage, 'site.tar.gz'), target);
    console.log('已打包 %s，共 %d 个文件，%d 字节', commit, files.length, statSync(target).size);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

packageSite(process.argv[2], process.argv[3]);
