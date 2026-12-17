# Quicker Next

Quicker Next 是独立开发的 Quicker 版本。网页工作台和[命令行](#命令行)共用一套 [HTTP API](#http-api)。浏览、编辑已有动作与公共子程序、写回账号和发布兼容动作都不需要运行 Quicker.exe。

在网页工作台中，你可以使用现有 Quicker 账号浏览云端动作、公共子程序、动作页和文本指令，整理面板与动作页，备份或删除个人动作，也可以将兼容的 Quicker 2.x 动作提交到 Quicker 分享。

## 本地运行网页工作台

在本仓库根目录用 Node.js 22 或更高版本运行 `npm start`。站点已包含浏览器资源，无需安装开发依赖或启动桌面客户端。

打开 [本机 Agent 首页](http://127.0.0.1:5088/) 或直接进入 [本机编辑器](http://127.0.0.1:5088/?view=editor)。未登录时可用示例试改步骤、撤销和导出。下文的工作台链接均指向本机默认端口。

开发时先看[代码入口、定向测试与资源生成](AGENTS.md)。网页和服务端都在本仓库修改。

## 命令行

用 Node.js 22+ 在一个终端运行 `node cli.mjs serve` 或 `npm start`，另开终端执行 `node cli.mjs --help`。也可以用 `npm run cli -- list`。脚本请直接调用 `node cli.mjs`，业务命令成功时标准输出为 JSON，出错时标准错误输出 JSON，退出码非零。可选的 `npm link` 会注册 `quicker-next` 命令，旧版 .NET `quicker` 命令保持独立。

**先用模拟账号试跑。** 用 `npm run demo` 启动独立的内存服务，打开 [模拟工作台](http://127.0.0.1:5098/?view=editor)，用临时令牌 `one-shot` 登录。命令行也可单独登录，两个客户端共享模拟数据。服务退出后数据清空。模拟发布只生成演示回执。

```powershell
$env:QUICKER_NEXT_SERVER = 'http://127.0.0.1:5098'
'one-shot' | node cli.mjs login
node cli.mjs whoami
node cli.mjs list --type action
node cli.mjs export "示例动作" --out action.json
# 用编辑器修改 action.json 中的 itemData，例如 operationPayload.text
$plan = node cli.mjs save action.json | ConvertFrom-Json
$plan.preview
# 确认预览后再执行。ticket 绑定会话，三分钟内只能应用一次
node cli.mjs apply $plan.ticket --confirm

node cli.mjs publish "示例动作" --out share.json
# 检查或修改 title、description、changeLog、isPublic，再确认提交
node cli.mjs submit share.json --confirm
node cli.mjs logout
Remove-Item Env:QUICKER_NEXT_SERVER
```

连接正式账号时默认使用本机服务 `http://127.0.0.1:5088`。执行 `node cli.mjs login` 后输入临时令牌，或 `node cli.mjs login --username 账号` 后输入密码。交互输入隐藏，也可从标准输入传入。CLI 不读取浏览器凭据。会话 Cookie 和会话标签按服务地址隔离在 `~/.quicker-next/`（可通过 `QUICKER_NEXT_HOME` 指定私有目录），请保护该目录，使用后执行 `logout`。服务重启或会话失效后需重新登录。

- `list [关键词]` 可按 `--type action|subprogram|page|command` 过滤。导出支持资源键、ID 或完整名称。重名时用资源键。省略 `--out` 输出 JSON，指定文件时不覆盖已有文件。
- `save` 只预览已有动作和公共子程序的正文修改。仅编辑 `itemData`，保留外层字段和原始数字精度。使用本项目的 `quicker-next.program.v1` 文件，旧 CLI 的导出请重新获取。版本冲突时重新导出并合并编辑。
- `publish` 准备当前云端版本的分享文件。每个会话只保留最近一次发布预览。已有分享需要更新日志，公开分享需要说明。提交结果不确定时用同一文件重试，避免重复创建。不要提交导出文件、会话或分享草稿到 Git。
- 如果预览给出 `dependencies`，先核对随动作一起发布的公共子程序及修订号，确认后在分享文件中将 `includeDependencies` 改为 `true`。任一依赖变化都需要重新预览。

### 用示例演练批量更新

先运行 `npm run demo`，另开一个 PowerShell 7 终端执行以下命令。示例 ID 只用于内存服务。可在工作台中用模拟登录令牌 `one-shot` 查看同一批数据，也可以在网页发布预览中点「复制 API 更新模板」取得真实动作对应的请求格式。

```powershell
$env:QUICKER_NEXT_SERVER = 'http://127.0.0.1:5098'
$env:QUICKER_ACCOUNT_TOKEN = 'private-upstream-token'  # 只用于模拟服务
$file = 'examples/updates/clip.json'
$preview = node cli.mjs update $file | ConvertFrom-Json
$preview.items | ForEach-Object { $_.details } | Format-Table
$preview.actions | Select-Object actionId, shareRevision, hostVersion, launcherVersion
# 核对预览后执行一次，两个入口共用的宿主版本只写回一次
node cli.mjs update $file --mode publish --plan $preview.plan --confirm
# 仅预览另一种按变量更新的方式
node cli.mjs update examples/updates/raishot.json
Remove-Item Env:QUICKER_ACCOUNT_TOKEN, Env:QUICKER_NEXT_SERVER
```

可直接修改 [Clip 批量示例](examples/updates/clip.json) 或 [RaiShot 变量示例](examples/updates/raishot.json) 的本地副本。使用真实服务时替换动作、分享 ID 和版本，确认依赖已可下载。模板默认 `preview`，网页复制的模板包含版本校验和填写的更新日志，没有账号令牌、动作正文或分享页文案。

## HTTP API

### 用账号令牌更新 V2 动作

网页服务默认在 `5088` 提供此接口。也可独立运行 `node cli.mjs serve --api-only`，仅在本机 `5089` 端口提供动作更新，不打开网页会话库。此时在调用端设置 `$env:QUICKER_NEXT_SERVER = 'http://127.0.0.1:5089'`。

启动 `npm start` 后，发布脚本直接请求 `POST /api/v1/actions/update`。只需在请求头传 `Authorization: Bearer <账号访问令牌>` 和 `Content-Type: application/json`。如使用临时登录令牌，可改用 `Authorization: QuickerToken <临时令牌>`，每次请求都会重新兑换。此入口不创建登录会话，拒绝 Origin 和 Cookie。令牌从凭据管理器注入，不放在文件、URL 或命令行参数里。

例如，用 PowerShell 7 更新 RaiShot 的已有依赖版本。先将环境变量 `QUICKER_ACCOUNT_TOKEN`、`RAISHOT_ACTION_ID`、`RAISHOT_SHARE_ID` 分别绑定到账号访问令牌、账号内动作 ID、已有分享 ID。

```powershell
$uri = ($env:QUICKER_NEXT_SERVER ?? 'http://127.0.0.1:5088') + '/api/v1/actions/update'
$headers = @{ Authorization = "Bearer $env:QUICKER_ACCOUNT_TOKEN" }
$body = @{
    actions = @(@{
        actionId = $env:RAISHOT_ACTION_ID
        sharedActionId = $env:RAISHOT_SHARE_ID
        requireVariables = @{ package_name = 'cea.rustshot' }
        defaults = @{ package_version = '0.4.18' }
    })
    changeLog = '更新截图程序依赖至 0.4.18'
}
$preview = Invoke-RestMethod -Method Post -Uri $uri -Headers $headers -NoProxy -MaximumRedirection 0 -ContentType 'application/json; charset=utf-8' -Body ($body | ConvertTo-Json -Depth 8)
$preview.items
```

| `mode` | 行为 |
|---|---|
| `preview`（默认） | 只读取。返回条目、修改字段、修订号、分享范围及 `plan` |
| `apply` | 保存并回读核对。只改账号可省略 `sharedActionId` 和 `changeLog` |
| `publish` | 一次请求完成账号写回、回读和逐个更新已有分享。需要每项的 `sharedActionId` 和一份非空 `changeLog` |

核对后可给上面的请求加 `$body.mode = 'publish'` 与 `$body.expectedPlan = $preview.plan` 再提交。也可将同一 JSON 写到 `update.json`，运行 `node cli.mjs update update.json`。CLI 执行写操作还要加 `--confirm`。API 支持直接指定模式，无需事先登录或取得票据。

- `actions` 一次接收 1 至 20 个动作。每项需要 `actionId`，可选 `expectedRevision` 和 `expectedShareRevision`。可选的 `expectedPlan` 绑定请求内容、账号条目和分享版本，变更后返回 409。预览与执行只改模式及校验字段。
- `requireVariables` 校验已有默认值，`defaults` 仅修改已有变量。按键合并变量用 `variables: [{ key, defaultValue, isLocked?, desc?, preserveDefault? }]`，默认值用字符串。`steps` 整体替换 V2 步骤。外观用 `presentation` 的 `title`、`description`、`icon`，右键菜单用 `contextMenuData`。未指定的字段保留。
- Clip 每项可传 `"clipHost":{"version":"0.32.12.0","minimumLauncherVersion":"0.31.14.1","command":"clip toggle","updateGlobals":true}`。校验 Rust 入口和启动器后只更新可达的 CeaCore_Run、ClipHost 的 `rust_version`。允许更新公共子程序会影响同账号下使用它们的其他动作。发布副本将静态 `%%GUID` 调用转成内嵌子程序，账号内仍保留引用。
- 传入分享 ID 就会先校验现有分享。保留分享页文案、图标和可见范围，仅提交原生 2.x 制品。不能通过此接口新建分享。脚本、旧版兼容载荷、受保护和无法解析依赖的发布会在写回前停止。
- 成功返回 `account`、`revisions`（写操作）和 `published`。相同账号内容跳过写入。账号同步和各次发布无法一起回滚。失败时先检查 `progress.account`、`progress.published` 和 `progress.pendingShare`，结果不明时先核对远端版本。相同发布正文和日志会复用幂等键。
- `items[].details` 按子程序列出变量增删改、嵌套步骤数量及外观字段，超过 32 项用 `omitted` 给出剩余项数。已知的数字版本变量另有 `beforeVersion`、`afterVersion`。其余变量不返回默认值。每个分享给出依赖清单和发布正文的 SHA-256 摘要 `artifactHash`。

### 中断后只续发未完成的分享

账号写回已核实、分享提交中断时，API 的错误响应会提供 `progress.recovery`。它只包括未收到成功回执的动作和版本条件，不包含原来的修改指令。可直接将它作为预览请求，补上原来的 `changeLog`。复核后再传 `mode: "publish"` 与本次预览的 `expectedPlan`。若连账号保存结果也未确认，不会提供续发请求。

命令行可在首次执行时通过 `2> partial.json` 把错误响应写到新文件。下例中的 `$file` 是原始请求文件。续发即使读取了 `publish` 模式的文件也默认先预览。

```powershell
$rest = node cli.mjs update $file --resume partial.json | ConvertFrom-Json
if ($LASTEXITCODE -eq 0 -and $rest.plan) {
    $rest.actions
    node cli.mjs update $file --resume partial.json --mode publish --plan $rest.plan --confirm
}
```

续发会核对账号动作修订号、分享修订号、分享信息版本和已写回的发布内容摘要。若回执丢失但远端实际已成功，或其他人修改了依赖，版本不一致会返回 409。此时请核对远端记录，再决定是否需要新的发布。

### 工作台会话接口

命令行可直接执行 `node cli.mjs api /api/catalog` 或 `node cli.mjs api /api/program/prepare --body request.json`。请求体可用 `--body -` 从标准输入读取。除刷新和预览外，POST 命令需显式加 `--confirm`。

自己写客户端时，用 `POST /api/login` 提交 `{"token":"临时令牌"}`，保留返回的会话 Cookie 和 `X-Quicker-Session` 标签，在后续请求中同时发送。POST 需带 `Content-Type: application/json` 和与服务地址一致的 `Origin`。客户端示例见 [共享操作](public/workspace-api.js) 与 [命令行传输](cli.mjs)。

| 操作 | 请求 | 关键字段 |
|---|---|---|
| 刷新目录 | `POST /api/catalog/refresh` | 请求 `{}`，从返回的 `items` 中取得 `key`、`etag` |
| 读正文 | `GET /api/item?view=designer&key=…&etag=…` | `content` 为 JSON 字符串，`truncated` 为真时勿用于编辑 |
| 保存预览 | `POST /api/program/prepare` | 提交 `key`、`etag`、`content`，返回 `ticket` 和 `preview` |
| 账号写回 | `POST /api/program/apply` | 提交 `ticket`、`confirmed: true`，核对回读的 `entry` 和 `content` |
| 分享预览 | `POST /api/publish/prepare` | 提交 `key`、`etag`，返回 `draftId`、分享版本、可见性及正文大小 |
| 发布分享 | `POST /api/publish/submit` | 提交 `draftId`、`title`、`description`、`changeLog`、`isPublic`，返回 `id`、`revision`、`url` |
| 退出 | `POST /api/logout` | 请求 `{}`，撤销当前会话 |

## 使用工作台

1. 默认进入 Agent 首页，直接描述需求或添加现有动作作为上下文。点左侧「编辑器」进入[编辑工作区](http://127.0.0.1:5088/?view=editor)，展开「资源管理」可按动作、子程序、动作页、文本指令筛选。在可编辑的组合动作或子程序上点对话图标或按 Alt+Enter，可以将其添加到 Agent 对话。按 Ctrl+K 可跨分类搜索资源、已打开文档和本机草稿，按 Enter 打开。侧栏「编辑器」旁的加号菜单可创建新文档。未登录时可体验示例。右上角主题菜单可选浅色、深色或跟随系统，默认为跟随系统，选择保存在当前浏览器。
2. 点击「登录」，使用账号密码或临时登录令牌登录后自动同步 Quicker Sync V5 目录。点击「刷新云端目录」可重新同步。
3. 单击云端条目在当前页预览，双击、按 Enter 或编辑后固定标签。通过文档工具栏中的「云端详情」查看原始版本、下载 JSON 或准备发布。
4. 点流程中的加号，或按 /、Ctrl+Space 调出步骤补全框，搜索模块或子程序，用方向键选择，再按 Enter 或 Tab 插入。点「交给 Agent」可把输入的需求和插入位置带到对话中，发送前可以继续编辑。选中步骤按 Ctrl+Enter 可交给 Agent 修改。单击步骤在右栏调整参数，变量选择器可按名称、类型、分组或说明搜索。「新建并绑定变量」会沿用搜索栏中的名称。双击弹窗编辑，右键查看可用操作。按 A 或 B 在当前步骤前后插入，按 F1 查看快捷键。点击「打开」进入对应子程序。变量可移到右侧，点击变量旁的放大镜可查找引用。
5. 切换文档会临时保留选中位置和撤销记录。刷新网页前请用「保存草稿」保存到本机，或「导出」下载编辑后的 JSON。侧栏底部可「导入 JSON」或打开「本机草稿」。登录过期后若仍有未保存的编辑，请先保存或导出，再点「重新登录」。
6. 编辑已有云端动作或公共子程序后，点「保存到云端」，核对变更清单。勾选「保存后打开发布预览」只会在保存成功后进入下一步，发布仍需单独确认。「保存草稿」只保存在浏览器。
7. 在已同步的动作编辑器点「发布动作」，或从「云端详情」点「准备发布」。核对发布来源、分享 ID、正文大小、可见范围和随动作分享的子程序，填写标题、说明与更新日志，查看预览后点「确认提交」。首次分享默认仅链接可见。版本冲突时点「重新预览」，保留自己填写的文案，重新核对最新版本和范围。成功后可复制链接或下一次更新的 API 模板。

## 界面语言

顶部语言菜单提供简体中文、英语、日语和韩语。首次打开按浏览器语言匹配，无法匹配时使用简体中文。手动选择保存在当前浏览器中。语言切换无需重新加载，保留打开的文档、选中步骤、撤销记录和对话。自己的动作、变量名、脚本、表达式和模型历史回复保持原文。

各功能的译文位于 **tools/i18n/**，每行按简体中文、英语、日语和韩语顺序用制表符分隔。更新后运行 **npm run build:i18n** 生成静态语言包。简体中文使用源文案，其他语言只按需下载所选语言包。模块名和常用参数经过人工翻译，部分模块说明和选项由本地 [HY-MT](https://huggingface.co/tencent/HY-MT1.5-1.8B-GGUF) 辅助翻译，运行时无需翻译服务。目录更新后请同步词典，并运行 **node --test test/i18n.test.mjs** 检查遗漏。

## Agent 写动作

打开[Agent 首页](http://127.0.0.1:5088/)或在编辑器左侧点「返回对话」。编辑器顶栏的对话图标可以展开侧栏，继续同一段对话。首页的「最近对话」只保留在当前页面的内存中。刷新、切换账号或更换模型服务地址会清空对话。首次在「配置模型」填写服务商的 Base URL、API 密钥和模型 ID，可以拉取模型列表或手填。服务需支持 OpenAI 兼容的 Chat Completions 和工具调用，并允许来自工作台域名的浏览器跨域请求，包括 Authorization 和 Content-Type 请求头。公网地址需使用 HTTPS，本机服务可以使用 HTTP。

- 在对话框直接说明需求。示例按钮只填入文字，不会自动发送。点「添加上下文」可搜索组合动作、子程序、已打开的文档和草稿。选定流程后可再点「添加上下文」选择其中的步骤，包括嵌套步骤。助手根据描述与可用上下文提出方案，在确认按钮旁显示具体写入位置。可以继续追问、停止生成或移除引用。
- 展开步骤查看参数、变量和分支。新建动作会打开一个新文档，从步骤补全框发起的请求只插入到指定位置，普通追加会写入当前流程末尾，替换会一并移除所选步骤的子分支。应用后可用 Ctrl+Z 撤销，保存草稿或导出需手动操作。模型没有执行、保存、同步或发布权限。
- 本机 OpenAI 兼容模式由浏览器直接请求指定服务。地址和模型名保存在此浏览器，密钥默认只留在页面内存中。勾选保留后密钥会进入当前标签页的 sessionStorage，可在设置中忘记。请只使用可信服务和受限密钥。
- 请求包含需求、近期对话及上次方案。未添加上下文时不附带当前文档。引用流程会带上文档和作用域名称、变量名与类型、步骤模块名。引用步骤时还附带选中步骤的部分参数。过滤规则无法识别所有敏感文本，发送前请点「查看上下文」核对。模型可以按需查阅本地模块定义，但不会收到 Quicker 登录信息或整个云端目录。
- [Vercel AI SDK 的 ToolLoopAgent](https://ai-sdk.dev/docs/agents/building-agents) 在独立 Web Worker 内运行，最多调用模型 7 轮。首轮会附上相关模块的参数摘要。最多检索 4 轮，保留最后 3 轮供提交和修正方案。可以用[剪贴板网址去重示例](examples/剪贴板网址去重.json)验证「导入 JSON」和步骤预览。编译时校验模块、参数、变量引用和分支结构，无法保证脚本或表达式可安全运行。请先检查涉及文件、网络、剪贴板和程序启动的步骤，再在桌面端调试。

## 关联 Alinko 账号（可选）

默认关闭账号关联。使用本机模型配置、模拟服务和编辑器都不需要开启此功能。只有部署者已配置账号服务时，以下操作才可用。

登录 Quicker 后打开顶部「Alinko」，或使用[关联入口](http://127.0.0.1:5088/?view=alinko)。点击「前往 Alinko 授权」，在账号中心确认身份后，回到原网页核对显示的账号，再点「确认关联」。若已为当前 Quicker 用户加密暂存配置，本次确认会将其转入 Alinko 账号。已存在的配置不会被自动覆盖。每个账号只能有一个关联，解除关联会保留 Alinko 的模型配置，并阻止原 Quicker 账号继续调用。

账号模式通过工作台服务端请求 PingStream 的 Anthropic Messages 和模型列表。密钥在服务器加密保存，浏览器只获取配置状态和模型名。设置里的模型选择同步到 Alinko 账号。本地直连模式仍可独立使用。网页没有运行 Claude Code 进程，也不会额外调用遥测或反馈服务。

服务端按 Alinko OIDC 的固定发行方和稳定用户 ID 隔离配置，不使用昵称或邮箱自动关联。模型密文保存在实例的 **.data/agent/**，凭据从仓库外的配置文件读取。请分开保管密文备份和加密主密钥。授权回调固定为当前站点的 **/api/agent/alinko/callback**，采用授权码与 PKCE S256，申请 openid 和 profile。普通本地安装不带账号服务配置时仍可使用本机模式。

## 数据与发布范围

- 设计器的输入参数支持原位编辑。点框内箭头或按 Alt+↓ 展开，固定选项和当前作用域的变量共用搜索框。点加号可用搜索词新建并绑定变量，底部可切换表达式或恢复默认。按 Esc 取消选择，保留当前值。

- [动作设计器](http://127.0.0.1:5088/?view=designer)的侧栏和步骤弹窗共用参数编辑器。模拟按键 A 支持按顺序点选，点击「录入按键」后只接收一次组合键，Esc 取消。系统快捷键可手动点选。模拟按键 B 可以在原有 SendKeys 文本的光标处插入按键。颜色、字体、坐标和区域字段可直接预览或填写原值。
- 「选择进程」可搜索场景和动作页关联的程序，选择本机 .exe 时只读取文件名。浏览器无法直接列出运行进程。可以粘贴 Windows 的任务列表，在弹窗内选择进程名或 PID，关闭时丢弃列表。网页不会执行所配置的按键或程序。
- 「运行子程序」按被调用变量的参数显示名、类型、说明、默认值和选项渲染输入与输出。公共子程序按需复用当前版本的正文。缺少定义时显示去掉 `var:` 前缀的变量名。别名只用于显示，导出保留原始绑定键和内部摘要。

- [场景浏览](http://127.0.0.1:5088/?view=scenes)和左侧「动作」目录共用筛选条件。可以组合场景、分组、置顶和关键词，点漏斗切换分组方式与排序。点动作卡片打开设计器，切回「场景浏览」可继续查看。一个动作可以出现在多个场景，动作总数按 ID 去重。
- 网页优先使用 Quicker v2 的新版面板，保留分组顺序、标记颜色和置顶状态。没有新版配置的场景才从旧动作页分组。已放入场景但未指定分组的动作显示在「未分组」，未放入任何场景的动作显示在「未分类」。
- [面板管理](http://127.0.0.1:5088/?view=panels)在左侧资源目录和各场景标题旁均有入口。选择场景，在网格或列表中点选多个动作、Shift 连选或全选筛选结果。可跨组拖放、置顶、移出、添加动作，也可以新建、重命名、删除分组。删除分组会把成员转入未分组。移出面板只移除当前场景的入口。保存前可撤销、重做或放弃。关闭工作台前请逐个保存有改动的面板。未登录时仅修改当前页面中的示例。
- 在面板下拉菜单选择「全部动作」或「未放入面板」，可集中整理未归类的动作。每次可备份或删除最多 50 个动作。ZIP 内是各个动作的云端 JSON 原文，不含本地修改、面板布局或账号设置。建议在删除前先下载并核对备份。
- 「删除云端动作」会影响其他同步设备，网页无法撤销。确认前会检查已同步的动作、子程序、文本指令、面板、动作页和设置，列出需要清理的位置。已发现的依赖、无法核实的动态调用和不兼容的关联位置会阻止删除。名称引用和未同步的本地规则可能无法完全识别。服务器先清理关联位置并回读，再复查依赖并删除动作。两步之间若发生冲突或断线，部分位置可能已经移除，请先刷新核对。
- [动作页](http://127.0.0.1:5088/?view=pages)按关联程序分组。双击动作进入设计器，双击空位或按 F2 选择动作。拖动可交换位置，也可以从左侧资源管理拖入。支持多选、反选、批量移除和整理空位。「保存到云端」只同步现有动作页的动作位置和排列方式，移除位置会保留动作本体。其他设置留在本机草稿。页面名称属于同步元数据，导出的正文只包含原生动作页数据。
- [文本指令](http://127.0.0.1:5088/?view=commands)按分组浏览，触发设置和操作参数可分开编辑。网页只呈现配置，不执行指令或启动本机程序。未随目录同步正文的条目在首次打开后补全分组。

- Sync V5 目录提供动作、公共子程序、动作页和文本指令。账号设置和面板原文不会进入目录或下载接口。账号写入支持已有动作和公共子程序的正文、可核实的 v2 场景面板、动作页布局和明确选择的动作删除。预览和提交时分别校验版本，保存和删除凭据绑定会话、三分钟有效且只能提交一次。写回保留条目身份、共享来源和保护字段。执行和调试仍依赖桌面客户端。
- 目录可显示 Font Awesome Free、Quicker 内置图标、Iconify、Quicker 图标 CDN 和 Icons8 图标。不受支持的图标使用类型图标代替。
- 网页发布支持原生 2.x 动作及可解析的静态 `%%GUID` 子程序调用。发布副本嵌入依赖，账号动作仍保留原引用。动态调用、脚本、旧版兼容载荷、来源限制和独立发布公共子程序仍需桌面端处理。
- 发布使用云端原版动作，写入 Quicker 分享服务。对于首次从发布台创建的分享，发布台会从账号和动作 ID 计算稳定的分享 ID，后续发布时沿用同一目标。桌面端已记录的分享优先使用现有 ID。
- 手动保存的草稿保留在浏览器本地存储中，可在「本机草稿」中删除。安装实例的同步设备标识保存在本地 **.data/device-id**。

## 登录与数据缓存

- 在个人设备上勾选「最长保持登录 7 天」后，同一浏览器可跨服务重启恢复登录。期限取七天与 Quicker 返回的授权有效期中较早的一项。缺少明确授权期限时上限为八小时。取消勾选使用仅驻留在内存中的短会话，最长八小时。重新部署或重启后，短会话需要重新登录。
- 浏览器保存随机的 HttpOnly 会话 Cookie。服务端用该随机值派生独立密钥，将上游返回的授权、用户摘要和数据缓存分别压缩并用 AES-256-GCM 加密到 **.data/sessions/**。密码、一次性登录令牌和发布预览不持久化。退出或收到强制登出时撤销会话，过期记录自动清理。清除浏览器 Cookie 后需重新登录。部署时保留实例的 **.data/** 目录，不要把它打进发布包。设计参考 [OWASP 会话管理](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) 和 [OWASP 加密存储](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)。
- 新会话先分页读取目录，再用首个有效页的服务器时间补齐变化。之后每个可见页面约每分钟检查一次，页面隐藏或离线时暂停。切回页面、网络恢复会补查，同一会话短时间内复用检查结果。失败时逐步延长重试间隔，保留最后成功的目录。停用同步时清空云端目录，代际或基线失效时重新构建。没有时间戳的旧协议只能完整拉取，自动检查间隔延长至十分钟。
- 自动检查使用 Sync V5 的 CheckForUpdates，有变化才发起空上传列表的 Sync，按版本合并新增、更新与删除。只在成功合并后推进同步基线。可见期间每约十分钟、持久会话恢复、手动刷新、准备发布与首次提交前会直接执行版本核验。发布期间若源动作变更，需先打开最新版重新准备。发布回执丢失的重试沿用原请求。
- 场景面板、预览、下载和发布复用同一会话的外置正文，按代际、条目、版本和路径区分。最多保留 24 MiB 外置正文，较久未使用的优先淘汰。页面刷新会重新取压缩目录摘要，同一页面后续只接收差量或无变化标记。静态资源用 ETag 重验证，账号接口禁用 HTTP 缓存。
- 云端发生更新时，进行中的编辑保留原文档、选区和撤销记录。点击「打开新版」另开最新版本。同步时间是最近一次成功检查时间，悬停可查看详情。轮询受网络、编辑弹窗和上游时间戳同步机制影响，无法保证实时到达。

## 运行配置

使用 Nginx 反代时，在本站的 HTTPS server 中设置 `proxy_cache off;`，以免继承共享代理缓存后丢失浏览器的 `If-None-Match`。静态文件由浏览器缓存并向应用重验证，未变时应收到 HTTP 304 和零字节正文。登录、目录、场景和正文接口应始终返回 `Cache-Control: no-store`。

| 环境变量 | 用途 |
| --- | --- |
| PORT | 回环监听端口，默认 5088 |
| QUICKER_CLIENT_VERSION | 传给 Quicker 的客户端版本，默认 2.2.1 |
| QUICKER_WEB_ORIGIN | 经私有 HTTPS 反向代理使用时填浏览器访问的完整源。代理保留原始 Host，后端仍绑定 127.0.0.1。 |
| QUICKER_AGENT_CONFIG | 可选，指定仓库外、仅服务账号可读的 JSON 文件。未设置时不启用账号关联和模型转发。 |
| QUICKER_VIEWER_STAGE | 填 **1** 只在云端目录显示条目和详情。默认开启设计器。上线后也可在首页附加 **?view=catalog** 切回目录模式。 |
| QUICKER_VIEWER_STAGE_FILE | 可选，只读配置文件路径。内容为 **1** 或 **2**。切换后刷新页面即可看到对应阶段。 |

启用账号关联时，配置文件需要以下字段。请勿把真实配置放入源码、静态目录、示例或问题报告。

| 字段 | 用途 |
| --- | --- |
| `issuer` | 兼容 Alinko 授权接口的 OIDC 发行方，例如 `https://account.example.com`。用户授权时浏览器会打开此地址。 |
| `modelOrigin` | 兼容 PingStream 的模型服务源，例如 `https://models.example.com`。服务端在该源下请求 `/v1/models` 和 `/v1/messages`。 |
| `clientId`、`clientSecret` | 由发行方为此工作台分配的应用标识和密钥。 |
| `key` | 独立生成的 32 字节随机主密钥，使用 Base64 编码。 |

两个源都必须使用 HTTPS，仅填写协议、主机和可选端口，不带路径或尾部斜杠。请先核对服务提供方。更换工作台源、发行方或模型服务源后，原绑定和密钥不会自动用于新服务，需要重新关联。

## 查看器资源

模块和字段名称来自 Quicker 文档站的模型目录，用于识别兼容动作。桌面资源图标在本项目中以相近的免费图标显示，动作本身的图标标识保持不变。字体及图标来自自托管的 [Font Awesome Free 6.7.2](https://docs-v6.fontawesome.com/web/setup/packages)。许可信息见 [Font Awesome Free 许可证](public/assets/fontawesome-LICENSE.txt)。

这些资源随站点一起部署。更新资源时，运行 **node tools/import-viewer-assets.mjs**，依次传入文档站源码目录和解压后的 Font Awesome Free npm 包目录。

代码高亮在浏览器本地完成。脚本、表达式、步骤 JSON 和云端源码可跟随主题着色，超过 12 万字符时使用纯文本。Quicker 表达式支持 `$=` 和 `$$`，当前作用域中未找到的变量会标红。高亮不执行脚本，也不修改原文。

站点已包含 PrismJS 语法包和模型 Worker，服务端运行无需额外安装依赖。开发时先运行 **npm ci --ignore-scripts**。更新高亮包执行 **npm run build:syntax**，更新 Agent 或共用的校验模块后执行 **npm run build:agent**。许可信息见 [prism.js](public/prism.js) 和 [Agent 依赖许可](public/assets/agent-LICENSE.txt)。

## 验证

安装开发依赖后运行 **npm test**。测试覆盖模拟账号会话、跨重启恢复、增量及删除、千条目录的差量传输、版本隔离、步骤和变量、动作页位置、图标、按版本下载与发布冲突处理。模型测试使用本地模拟响应，不需要真实密钥。

## 许可证

Quicker Next 的原创代码采用 [GNU 通用公共许可证第 3 版](LICENSE)（`GPL-3.0-only`）。项目按现状提供，不提供担保。第三方字体、图标、语法高亮和模型依赖各自沿用上文列出的许可。Quicker 名称、标识及第三方服务的使用权不属于本代码许可的范围。
