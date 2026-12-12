import { mockWorkspace } from '../fixtures/workspace.mjs';
import { seedReleaseDemo } from '../fixtures/release-demo.mjs';

const workspace = await mockWorkspace(Number(process.env.PORT || 5098));
seedReleaseDemo(workspace);
console.log('Quicker Next · 本机模拟服务 ' + workspace.origin + '/?view=editor');
console.log('仅用模拟令牌 one-shot 登录。目录与发布结果保存在内存，退出后清空。');
