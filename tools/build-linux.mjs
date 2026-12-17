import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'linux') throw new Error('请在 Linux 或 WSL 中运行打包命令');
const repo = fileURLToPath(new URL('../', import.meta.url));
const nodeRoot = resolve(process.argv[2] ?? dirname(dirname(process.execPath)));
const node = join(nodeRoot, 'bin/node');
const [platform, arch, major] = execFileSync(node, ['-p',
  '[process.platform, process.arch, process.versions.node.split(".")[0]].join(" ")'], { encoding: 'utf8' }).trim().split(' ');
if (platform !== 'linux' || Number(major) < 22) throw new Error('需要 Linux Node.js 22+ 发行目录，包含 bin/node 和 LICENSE');
const name = 'quicker-linux-' + arch;
const output = join(repo, '.data', name + '.tar.gz');
const staging = await mkdtemp(join(tmpdir(), 'quicker-build-'));
const root = join(staging, name);
try {
  // 明确列出运行时依赖，避免打包服务端、账号数据或本地测试文件。
  const files = [
    'linux/README.md', 'linux/cli.mjs', 'linux/runtime.mjs', 'linux/program.mjs', 'linux/expression.mjs',
    'linux/values.mjs', 'linux/runners.mjs', 'linux/collections.mjs', 'linux/text.mjs', 'linux/host.mjs',
    'linux/dates.mjs', 'linux/data.mjs', 'linux/table.mjs', 'linux/system.mjs', 'linux/files.mjs',
    'linux/network.mjs', 'linux/scripts.mjs',
    'public/model.js', 'public/i18n.js', 'public/assets.js', 'public/assets/step-catalog.json',
    'examples/剪贴板网址去重.json', 'examples/清理选中文本.json', 'examples/目录文件清单.json',
  ];
  for (const file of files) {
    const dest = join(root, file);
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(join(repo, file), dest);
    await chmod(dest, 0o644);
  }
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n');
  await mkdir(join(root, 'bin'));
  await copyFile(node, join(root, 'bin/node'));
  await chmod(join(root, 'bin/node'), 0o755);
  await copyFile(join(nodeRoot, 'LICENSE'), join(root, 'LICENSE.node'));
  await chmod(join(root, 'LICENSE.node'), 0o644);
  const launcher = [
    '#!/bin/sh', 'set -eu', 'root=$(dirname "$(readlink -f "$0")")',
    'exec "$root/bin/node" "$root/linux/cli.mjs" "$@"', '',
  ].join('\n');
  await writeFile(join(root, 'quicker'), launcher, { mode: 0o755 });
  const result = JSON.parse(execFileSync(join(root, 'quicker'), [
    'run', 'examples/剪贴板网址去重.json', '--clipboard', 'https://q.cn https://q.cn',
  ], { cwd: root, encoding: 'utf8' }));
  if (result.variables.数量 !== 1) throw new Error('打包前示例验证失败');
  await mkdir(dirname(output), { recursive: true });
  execFileSync('tar', ['--owner=0', '--group=0', '-C', staging, '-czf', output, name]);
  const hash = createHash('sha256').update(await readFile(output)).digest('hex');
  await writeFile(output + '.sha256', hash + '  ' + name + '.tar.gz\n');
  console.log(output, hash);
} finally {
  await rm(staging, { recursive: true, force: true });
}
