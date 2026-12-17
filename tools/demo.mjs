import { mockWorkspace } from '../fixtures/workspace.mjs';
import { seedReleaseDemo } from '../fixtures/release-demo.mjs';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli } from '../cli.mjs';

const workspace = await mockWorkspace(Number(process.env.PORT || 5098));
seedReleaseDemo(workspace);
if (process.argv.includes('--resume')) {
  // 在模拟上游的第二个分享制造一次冲突。产物和用户 CLI 在真实失败时拿到的两份文件一致。
  const base = fileURLToPath(new URL('../.data/', import.meta.url));
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, 'resume-'));
  const sample = (name) => fileURLToPath(new URL('../examples/updates/' + name + '.json', import.meta.url));
  const cli = (...args) => runCli(args, { QUICKER_NEXT_SERVER: workspace.origin, QUICKER_ACCOUNT_TOKEN: 'private-upstream-token' });
  const file = join(dir, 'update.json');
  await cli('update-manifest', sample('manifest'), '--clip', sample('clip-version'),
    '--rai', sample('raishot-manifest'), '--out', file);
  const { actions } = JSON.parse(await readFile(file, 'utf8'));
  workspace.options.conflictId = actions[1].sharedActionId;
  try {
    await cli('update', file, '--mode', 'publish', '--confirm', '--progress', join(dir, 'progress.json'));
    throw new Error('未模拟出发布冲突。');
  } catch (error) {
    if (error.status !== 409 || error.progress?.published.length !== 1 || !error.progress.checkpoint) throw error;
  } finally {
    workspace.options.conflictId = null;
  }
  console.log('已模拟发布 1 / 3。在「从依赖清单更新」中同时导入以下目录的两个文件。');
  console.log(dir);
}
console.log('Quicker Next · 本机模拟服务 ' + workspace.origin + '/?view=editor');
console.log('仅用模拟令牌 one-shot 登录。目录与发布结果保存在内存，退出后清空。');
