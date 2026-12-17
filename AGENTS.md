# Quicker Next 开发指南

`quicker-next` 是独立版本 Quicker 的主开发仓库。网页、CLI 和 HTTP API 一起维护。功能、修复和回归测试都在这里完成。桌面仓库 `../quickerorg/Quicker/` 仅供按需查阅。

网页使用 React、ES 模块和 CSS，构建时预渲染首屏，CLI 和服务端用 Node.js。开发不依赖本机 Quicker、Headless Host 或 Vite。

## 项目边界

OmniTrigger（Omni）是作者独立开发的自动化产品，定位是替代 Quicker。它的触发、动作执行和日常工作流在自己的仓库开发。

Quicker Next 与其他项目的协作仅限 Quicker 兼容动作的更新、校验和发布。其他产品的运行、编辑、收藏和快捷键功能保持独立，无需安装或启动 Next。

## 统一开发

- 业务逻辑、版本校验和写入确认放服务端。浏览器和 CLI 使用 `public/workspace-api.js` 的共享操作，只各自处理交互、会话传输和输出。新增能力先实现 HTTP 接口，再按需增加命令与网页入口。
- `npm run demo` 启动本机模拟服务。CLI 用 `node cli.mjs --help`，登录、保存、发布示例和 HTTP 约定见 [README](README.md#命令行)。
- 跨端回归用 `node --test test/workspace-api.test.mjs test/workflow.test.mjs`。修改写回逻辑时覆盖过期版本、会话隔离、受保护字段和回读不一致。保存与发布分别确认。

## 开始开发

- 在本目录运行 `git status --short`，保留已有改动。与用户沟通、编写文档和提交说明用中文。本仓库的开发、验证、提交、推送和网站发布均已授权，按任务需要自行执行，无需逐次询问。
- 用 Node.js 22+ 执行 `npm start`，打开 [Agent 首页](http://127.0.0.1:5088/) 或 [编辑器](http://127.0.0.1:5088/?view=editor)。未登录可用示例。首次启动前运行 `npm ci --ignore-scripts`。
- 首次跑测试或生成资源时，若缺少依赖，执行 `npm ci --ignore-scripts`。按改动选测，例如 `node --test test/studio.test.mjs`。跨模块回归用 `npm test`。

## 按任务找代码

页面从 `public/entry.jsx` 挂载，`public/Workbench.jsx` 负责布局，`public/app.js` 协调会话和导航，HTTP 路由在 `server.mjs`。下表的 `.js` 文件都在 `public/`，测试都在 `test/`。

| 功能 | 实现入口 | 相关测试 |
|---|---|---|
| 命令行、云端保存、动作分享 | `cli.mjs`、`workspace-api.js`、`program-service.mjs`、`release.js`、`publishing.mjs` | `workspace-api.test.mjs`、`workflow.test.mjs` |
| V2 首次分享、回读制品与账号补绑 | `first-share.mjs`、`publishing.mjs`、`quicker.mjs`、`program-service.mjs` | `first-share.test.mjs`、`first-share-cli.test.mjs` |
| 令牌更新 V2 动作、发布脚本 | `action-update.mjs`、`action-patch.mjs`、`program-changes.mjs`，请求样例见 `examples/updates/` | `action-update.test.mjs`、`workspace-api.test.mjs` |
| Agent 首页、对话与方案 | `Chat.jsx`、`Sidebar.jsx`、`agent-home.js`、`agent.js`、`agent-plan.js`、`agent/engine.mjs` | `agent-home.test.mjs`、`agent-engine.test.mjs` |
| 资源目录与云端同步 | `Explorer.jsx`、`QuickOpen.jsx`、`sync.js`、`cache.mjs`、`quicker.mjs` | `workspace.test.mjs`、`incremental.test.mjs` |
| 动作、子程序、步骤参数 | `designer.js`、`studio.js`、`studio-model.js`、`parameter-fields.js` | `studio.test.mjs`、`parameter-fields.test.mjs` |
| 场景与面板 | `SceneBrowser.jsx`、`PanelManager.jsx`、`scenes.mjs`、`panel-service.mjs` | `scene-view.test.mjs`、`panel-service.test.mjs` |
| 动作页、删除与发布 | `page-management.js`、`page-service.mjs`、`action-service.mjs`、`publishing.mjs` | `page-service.test.mjs`、`action-service.test.mjs`、`workflow.test.mjs` |

## 改完如何验证

- 网站通过 [GitHub Actions](.github/workflows/main.yml) 在推送到 main 后自动发布。推送后跟进测试、部署，并对照 [线上版本](https://quicker.alinko.cc/version.json) 复测本次操作。发布与回退见 [部署说明](deploy/README.md)。保留可回退的上一版和实例数据，发布包排除本地 `.data/` 以及不相关的在研改动。
- 改页面、样式或浏览器模块后运行 `npm run build:web` 再刷新。`npm start`、`npm run demo` 和 `npm test` 会自动构建。改服务端后重启。界面改动在浏览器走一遍对应操作，检查浅色和深色。
- React 组件从入口或懒加载模块引入，样式分组在 `tools/build-web.mjs` 登记。生产交付包含 `public/dist/`。独立提供的非打包文件须在 `server.mjs` 的 `assets` 表登记。用 `node --test --test-name-pattern="首页引用" test/workflow.test.mjs` 检查首页依赖能否加载。
- 改界面文案时同步 `tools/i18n/*.tsv`，依次执行 `npm run build:i18n` 和 `node --test test/i18n.test.mjs`。
- 改 `agent/worker.mjs` 或其依赖时执行 `npm run build:agent`，更新 Prism 语法包时执行 `npm run build:syntax`。勿手改生成的 `public/agent-worker.js`、`public/prism.js` 和语言包。
- 改数据读写时，用样例验证导入、编辑和导出，保留原字段名、未知字段和变量绑定。核对桌面实现时可查 `../quickerorg/Quicker/docs/README.md` 的「网页开发参考」。
- 默认用模拟账号和模型测试。未经用户明确授权，不在真实账号上写入、删除或发布。不提交 `.data/`、令牌或密钥。云端操作的预览、版本校验和用户确认流程见 [README](README.md)。
