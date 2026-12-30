# Quicker Next

[打开在线工作台](https://quicker.alinko.cc/) · [进入动作编辑器](https://quicker.alinko.cc/?view=editor) · [接入 MCP](MCP.md)

Quicker Next 是独立的 Quicker 网页工作台。网页工作台和[命令行](#命令行)共用一套 [HTTP API](#http-api)。浏览、编辑已有动作与公共子程序、写回账号和发布兼容动作都不需要运行 Quicker.exe。

在网页工作台中，你可以使用现有 Quicker 账号浏览云端动作、公共子程序、动作页和文本指令，整理面板与动作页，备份或删除个人动作，也可以将兼容的 Quicker 2.x 动作提交到 Quicker 分享。

## Linux 本地动作运行器

[Quicker Linux](linux/README.md) 可在本机直接解释执行 Web 导出的组合动作，支持无界面运行和嵌入调用。用 Node.js 22+ 执行 `node linux/cli.mjs run examples/剪贴板网址去重.json --clipboard "https://q.cn https://q.cn"` 即可试用。运行器独立于网页和 HTTP 服务，默认使用内存剪贴板。

## 通过 MCP 编写动作

在侧栏打开 **MCP 工作台**，在「API 密钥」创建密钥，在「接入配置」复制服务地址和客户端配置。支持 Streamable HTTP 和 Bearer 鉴权的 Agent 可以查模块、生成与修改动作草稿，并返回可直接打开的编辑器链接。登录后可按密钥授权账号读写和发布，Agent 可分别预览并确认保存、首次分享和更新已有分享。详见 [MCP 接入、工具与权限](MCP.md)。

## 本地运行网页工作台

推荐使用 Node.js 22.13 或更新的长期支持版。在仓库根目录运行 `npm ci --ignore-scripts`，再运行 `npm start`。启动时自动构建 React 工作台，无需启动桌面客户端。

打开 [本机 Agent 首页](http://127.0.0.1:5088/) 或直接进入 [本机编辑器](http://127.0.0.1:5088/?view=editor)。未登录时可用示例试改步骤、撤销和导出。下文的线上链接会打开正式站点。

开发时先看[代码入口、定向测试与资源生成](AGENTS.md)。网页和服务端都在本仓库修改。桌面仓库 `../quickerorg/Quicker/` 仅供核对数据格式、交互行为和内置资源。

## 命令行

在一个终端运行 `npm start`，另开终端执行 `node cli.mjs --help`。如果已运行 `npm run build:web` 生成前端资源，也可以用 `node cli.mjs serve` 启动站点。也可以用 `npm run cli -- list`。脚本请直接调用 `node cli.mjs`，业务命令成功时标准输出为 JSON，出错时标准错误输出 JSON，退出码非零。可选的 `npm link` 会注册 `quicker-next` 命令，旧版 .NET `quicker` 命令保持独立。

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

### 用一份源码更新多个动作

在[源码示例](examples/updates/source.json)里改一次 `version`，共用模板的动作就会使用新版本。每个动作单独指定账号 ID 和参数。Quicker Next 会把模板编译成 V2 的 `stepRunnerKey`、`inputParams`、`outputParams` 及分支，核对每个已有分享的来源、版本和依赖。**网页和 CLI 发布仅生成 Quicker 2.x 制品**。需要同时支持 1.x 时，在 Next 预览或保存到账号，随后用 Quicker V2 桌面端发布两种制品。

在网页侧栏直接打开 **批量更新与发布 → 导入模板 / 清单**，选择源码 JSON，无需先打开某个动作。也支持从任一待更新动作的「发布动作 → 更新分享 → 导入动作源码」进入。先在本地查看文件，点「编译并预览」才发送到服务器。核对编译后的完整 JSON、每个动作的变更、跳过项和公共子程序，再确认保存到账号。回读通过后，核对分享范围与更新日志，勾选确认并发布。中断时可在当前窗口重新核对剩余项。原有的「从依赖清单更新」仍只接受依赖配置和受限的更新文件。

也可以用 PowerShell 7 试跑。示例中的两个 ID 对应 `npm run demo` 的模拟账号。

```powershell
# 离线查看编译结果，无需登录
node cli.mjs compile examples/updates/source.json
$env:QUICKER_NEXT_SERVER = 'http://127.0.0.1:5098'
$env:QUICKER_ACCOUNT_TOKEN = 'private-upstream-token'  # 仅限模拟服务
node cli.mjs update-source examples/updates/source.json --out update.json
if ($LASTEXITCODE -ne 0) { throw '编译预览失败，请核对目标与版本' }
Get-Content -Raw update.json
# 核对后才执行。文件使用新名称，防止覆盖上次预览和进度
node cli.mjs update update.json --mode publish --confirm --progress progress.json
Remove-Item Env:QUICKER_ACCOUNT_TOKEN, Env:QUICKER_NEXT_SERVER
```

`compile` 只在本地编译。`update-source` 在线预览并补齐分享 ID、三项修订条件和计划摘要。两条命令都接受 `-` 标准输入，默认返回含 `request`、`warnings`、`skipped` 的报告，`--out` 单独保存其中的 `request`。发布时使用**在线预览**导出的文件。仅写回账号可将上述 `publish` 改成 `apply`。若命令行发布中断，按[普通动作更新的续发流程](#中断后只续发未完成的分享)处理。

#### 自定义步骤和版本

- 顶层写 `mode: "compile"`、三段或四段数字版本 `version`、更新日志 `changeLog` 和 1 至 20 个 `actions`。每项填写小写的账号 `actionId`。可传 `sharedActionId`，省略时须有可核实的绑定。需要指定最后更新版本的动作加 `lastVersion`，段数和 `version` 一致。截止版仍参与发布，之后跳过，保留原分享。下架需要单独处理。
- 单个动作可直接写 `steps`。多个动作共用主流程时，把 `steps` 和可选的 `variables` 放在 `templates.main` 中，每个动作用 `"template": "main"` 引用，用 `args` 传字符串参数。模板名可自定义。`{{version}}` 来自顶层，`{{command}}` 等取自当前动作的参数。只展开一次，保留 Quicker 的 `{变量名}` 表达式。也可用自己的脚本生成这份 JSON，通过管道传给 CLI。服务器不运行生成脚本。
- **步骤会整体替换**。每步写 `runner` 和可选的 `inputs`、`outputs`、`ifSteps`、`elseSteps`、`note`。字面量和表达式写成字符串，输入绑定写成 `{"var":"结果"}`，输出绑定直接写变量名。子程序用 `sys:subprogram`，公共引用写 `"subProgram":"%%子程序GUID"`，参数名使用 `var:` 前缀。单个动作最多 80 步、8 层分支。
- 声明变量用 `{"name":"结果","type":"Text"}`，也可指定 `defaultValue` 和 `description`。同名变量按类型核对并合并，省略默认值时保留账号现值。只需更新已有变量时，用 `"defaults":{"package_version":"{{version}}"}` 代替步骤。省略的动作外观、菜单和分享信息保持原样。

例如，可以在本地脚本里用函数描述步骤，直接将生成的 JSON 交给 `node cli.mjs compile -` 或 `node cli.mjs update-source - --out update.json`。

```js
const notify = (msg) => ({ runner: 'sys:notify', inputs: { msg } });
const main = { steps: [notify('{{title}} · {{version}}')] };
const action = (actionId, title) => ({ actionId, template: 'main', args: { title } });
console.log(JSON.stringify({
  mode: 'compile', version: '1.2.0', changeLog: '更新提示至 {{version}}',
  templates: { main },
  actions: [
    action('00000000-0000-4000-8000-000000000101', '示例一'),
    action('00000000-0000-4000-8000-000000000102', '示例二'),
  ],
}));
```

#### EaClip 主动作和快捷入口

[生成脚本](examples/updates/eaclip.ps1)从本机 quicker-workspace 的登记表读取账号动作和分享 ID，只输出源码。以下版本仅供演示，实际更新前请核对宿主已可安装。生成文件含账号 ID，请保存在仓库之外或忽略目录内。

```powershell
$workspace = '../quicker/quicker-workspace'
New-Item -ItemType Directory -Force .data | Out-Null
$version = '0.34.12.0'
$last = '0.34.12.0'  # 后续保持不变，或按动作分别编辑生成文件中的 lastVersion
./examples/updates/eaclip.ps1 -WorkspaceRoot $workspace -Version $version -LastShortcutVersion $last `
    -ChangeLog '更新剪贴板宿主至 {{version}}。' | Set-Content -Encoding utf8 .data/eaclip-source.json
node cli.mjs compile .data/eaclip-source.json
```

不传 `-LastShortcutVersion` 时只生成主动作。独立入口 `clipHost.entry = "standalone"` 核对第 305 版的启动结构，只升级 `rust_version`，保留启动器版本和空的否则分支。传入截止版会另列超级菜单、重开、剪贴板粘贴第二项、选中收藏、CeaBox、书签菜单、窗口菜单、文本菜单和文件菜单。老版本不在此组。

九项快捷入口使用 `clipHost.entry = "compact"`，`shortcut` 取登记表中的入口名，例如超级菜单用 `{"clipHost":{"entry":"compact","shortcut":"super-menu"}}`。**首次转换会替换启动步骤**，让每个动作独立启动 EaClip，无需在分享中嵌入 CeaCore_Run 和 ClipHost，也不会修改这两个公共子程序。请用「编译并预览」或 `update-source` 核对哪些动作将转换。转换后再次更新时，服务会先校验独立启动结构，再只升级 `rust_version`。超过 `lastVersion` 的入口会跳过，已有分享不会自动下架。普通 EaClip 应用升级无需重发动作。

旧源码仍可使用 `clipHost.entry = "shortcut"` 沿用公共子程序。该模式核对 Rust 命令、启动器下限和更新授权，每批只写回一次共用的 CeaCore_Run 和 ClipHost。**修改公共子程序会影响该账号下所有引用者**，包括未参与本次发布的动作。

### 从 Clip 和 RaiShot 依赖清单更新

在「发布动作 → 更新分享」中点「从依赖清单更新」。为当前动作选择入口，也可以添加同账号的其他动作。载入依赖清单，填写更新日志，再点「预览更新」。网页会列出修改前后的版本、受影响的资源和每个分享的可见范围。下载的 `update.json` 供 CLI 或 HTTP 客户端使用。预检不会修改已打开的分享草稿，也不会保存或发布。

**在网页完成更新**

1. 核对动作、入口、版本和公共子程序。选「确认保存到账号」只写回变更，两个 Clip 入口共用的子程序只写一次。版本相同时点「核对待发布内容」，不会写账号。
2. 回读通过后检查每个分享的可见范围、更新日志和将嵌入的公共子程序。勾选确认后点「确认发布」。此步只发布已核对的内容，关闭窗口不会撤销已保存的修改。更新清单沿用远端分享信息，外层发布窗口中尚未提交的标题、说明及可见性修改不会随批次提交。
3. 浏览器未收到响应时点「查询处理结果」。若中途停止，先核对结果未确认的分享，再点「重新核对剩余分享」。复核时和最终确认时，都会检查已有回执对应的远端分享和修订号。发现版本变化或来源不匹配会停止，并保留处理进度。只提交剩余分享。
4. 切到命令行时，下载更新文件和处理记录。用 `node cli.mjs update update.json --resume progress.json` 只读预览剩余项。处理记录不含票据、令牌和更新日志。原更新文件含更新日志，两份文件都应妥善保存。

**把命令行预检交给网页确认**

在同一账号里，从文件列出的任一动作打开「发布动作 → 从依赖清单更新 → 导入文件」，选择 `update-manifest` 或网页导出的 `update.json`。网页先在本地显示目标、版本、原始日志和计划摘要。核对来源并重新勾选适用的变更选项，点击「复核更新文件」。通过后再分别确认保存和发布。

此入口只接受带完整计划和三个版本条件的 Clip、RaiShot 依赖更新，禁止夹带步骤、外观或其他变量修改。文件顺序和日志原文参与核对。若文件被改动、云端版本已变化或计划不匹配，请重新预览生成文件。计划摘要不能证明文件来源。

**换浏览器或重启服务后续发**

在「导入文件」中**同时选择**原 `update.json` 和最新 `progress.json`。核对本地显示的目标、回执和日志，点「重新核对剩余分享」。网页会核对全部账号动作和公共子程序的修订号、已发分享的最新修订，以及剩余分享的来源、范围、正文和依赖。检查通过后只显示剩余项，勾选确认再发布。这个流程不会再次保存账号。再次中断时请下载最新记录。

新版清单部分发布后，进度文件的 `publishedChecks` 还会保存已发项的正文摘要、公开状态和来源绑定情况。续发预览和确认时，服务会用当前账号动作和公共子程序重建发布正文，核对摘要和公开状态，并检查原有的分享来源绑定是否仍在。此步骤不会从分享页下载正文。发现不一致时先核对远端，避免重复发布。

可在空闲端口运行 `npm run demo -- --resume`。终端会输出一个新目录，内含这两份文件。演示中剪贴板已发布，超级菜单在第二项模拟冲突，截图尚未提交。用 `one-shot` 登录本次模拟服务，从任一入口导入两份文件。模拟账号独立存在于该进程中，重启演示会重置数据。

网页的同源会话接口位于 `/api/publish/manifest/`，均为 POST，需要会话 cookie 和 `X-Quicker-Session`。每个会话只保留最近一批，凭据有效期 10 分钟。重启服务、退出账号或成功载入新批次后，旧凭据失效。自动化脚本可直接使用下方令牌接口。

| 路径后缀 | 请求 | 结果 |
|---|---|---|
| `prepare` | `mode: "manifest"` 的清单 | 只读预览和保存票据 |
| `review` | `update.json` 原文，含 `mode: "preview"`、`actions`、`changeLog`、`expectedPlan` | 只读复核，匹配后返回原计划与新保存票据 |
| `resume` | `{ "request": 更新文件内容, "progress": 处理记录的 progress 对象 }` | 只读复核，返回 `ready` 和新发布票据，没有保存票据 |
| `apply` | `{ "ticket": "保存票据", "confirmed": true }` | 保存并核对，返回 `ready` 和新发布票据 |
| `publish` | `{ "ticket": "发布票据", "confirmed": true }` | 逐项提交，全部成功返回 `done` |
| `status` | `{ "ticket": "上一步使用的票据" }` | 读取最近结果，失败时返回 `stopped` 与实际进度 |
| `recheck` | `{ "ticket": "中断步骤使用的票据" }` | 核实已完成项的分享修订，复核未完成项，返回 `ready` 和新票据，需再次确认发布 |

在新启动的 `npm run demo` 模拟服务上试用时，可选 [Clip 宿主清单](examples/updates/clip-version.json) 和 [RaiShot 依赖清单](examples/updates/raishot-manifest.json)。命令行可以在同一个模拟服务上复现网页结果。

```powershell
& {
    $previous = $env:QUICKER_ACCOUNT_TOKEN
    $demo = 'http://127.0.0.1:5098'
    try {
        $env:QUICKER_ACCOUNT_TOKEN = 'private-upstream-token'  # 仅用于模拟服务
        node cli.mjs update-manifest examples/updates/manifest.json --clip examples/updates/clip-version.json --rai examples/updates/raishot-manifest.json --server $demo --out update.json
        if ($LASTEXITCODE -ne 0) { throw '预览失败或输出文件已存在' }
        node cli.mjs update update.json --server $demo
    } finally { $env:QUICKER_ACCOUNT_TOKEN = $previous }
}
```

**重复发版时复用动作配置**

网页预览通过后点「导出配置」。`targets.json` 保存动作 ID、分享 ID、入口和本次使用的依赖选项，省略版本、计划、更新日志和登录信息。下次从其中任一动作打开「导入文件」，选择 `targets.json`。网页会核对当前账号目录和已有分享，保留配置中的顺序。需要重选依赖、勾选选项并填写本次日志。导入后预览仍会逐项核对远端绑定。

在发版脚本里，可直接沿用构建步骤给出的目录和包版本。以下示例使用 PowerShell 7，假定 `$clipRepo` 和 `$raiRepo` 指向两个仓库，`$clipPublication` 是包含 `publication.json` 的宿主依赖目录，`$raiPackage` 是 RaiShot 的 `package-quicker.ps1` 返回对象。输出文件名须未被占用。

~~~powershell
$clipFile = Join-Path $PWD 'clip.next.json'
$raiFile = Join-Path $PWD 'raishot.next.json'
& "$clipRepo/host/scripts/Export-NextPackage.ps1" -PublicationDirectory $clipPublication -NextPackageOut $clipFile
& "$raiRepo/quicker/Publish-Dependency.ps1" -PreparedZip $raiPackage.zip_path -PackageVersion $raiPackage.package_version -NextPackageOut $raiFile
node cli.mjs update-manifest targets.json --package $clipFile --package $raiFile --notes release.md --out update.json
if ($LASTEXITCODE -eq 0) { node cli.mjs update update.json }
~~~

两个导出脚本只在本地校验依赖并导出 JSON。网页可在对应项目的清单选择框中直接载入这两份文件。CLI 预览会按配置中的 `allowGlobals` 和 `raiseMinimum` 计算影响范围，写回仍需单独确认。用 `--notes` 读取 UTF-8 文本或 `-` 标准输入时，配置中的 `changeLog` 应省略或留空。保存前请独立确认发行来源和依赖可用性。

Clip 的正式发布工作流在官方依赖分发和 GitHub Release 都成功后，会生成 `rust-windows-next-<版本>-attempt-<次数>` 附件。解压后可直接选 `clip-x64.json` 或 `clip-arm64.json`，也可同时传入同版本的两个架构。只上传镜像、草稿或演练时没有这份附件。

也可复用[配置示例](examples/updates/manifest.json)。先换成自己的动作 ID 和更新日志，按需保留项目及选项。只选一个项目时删去另一项的开关。清单可以直接内嵌到配置，也可通过文件参数提供。

- `clipboard` 和 `menu` 对应 Clip 剪贴板和超级菜单。传入一个或两个 `--clip version.json`，来自依赖 ZIP 旁的 x64 或 ARM64 宿主清单。两架构须同版本。显式设置 `allowGlobals`，只有允许影响其他引用同一公共子程序的动作时才用 `true`。
- `raishot` 对应截图。传入 `--rai manifest.json`，选用 Windows x64 的 `cea.rustshot` 依赖包内清单，包版本与产品版本须一致。确认将动作的最低版本设为该包版本时才设置 `raiseMinimum: true`。
- 上游已校验包并导出 JSON 时，可重复传 `--package 文件`，每份文件只含 `{"clip":[…]}` 或 `{"rai":{…}}`。文件参数支持一次标准输入 `-`。Next 只核对声明、账号动作和分享，包内文件、摘要来源、签名与下载可用性需要另行验证。

程序也可用下方令牌接口，将配置和依赖对象一并作为 `mode: "manifest"` 的 JSON 发送。响应中的 `request` 就是 CLI 导出的只读请求，含三项版本条件和 `expectedPlan`。核对后用 `node cli.mjs update update.json --mode publish --confirm` 才会写回和发布。不要直接发布清单配置。遇到 409 先核实账号和已有分享的变化。清单模式会拦截依赖降级。

## HTTP API

### 首次分享与补绑

网页的「发布动作」、会话命令 `publish` 和 `submit`、令牌接口都能将**账号内已有的动作**首次分享到 Quicker。分享生成链接，随后校验 V2 制品并把分享 ID 写回原动作。公开分享不会自动提交动作库收录审核。仅制作分享副本，不修改公共子程序。

令牌接口为 `POST /api/v1/actions/first-share`。服务和认证方式与[更新接口](#用账号令牌更新-v2-动作)相同。CLI 从 `QUICKER_ACCOUNT_TOKEN` 读取账号访问令牌。请求文件 `share.json` 只需指定账号动作 ID 和可见范围。以下为示例 ID，使用前换成自己的动作 ID。

```json
{
  "actionId": "d88f373c-9067-45f8-8dd7-82c3857e192e",
  "isPublic": false
}
```

可选字段 `title`、`description` 默认沿用账号动作的标题和说明。`isPublic: true` 需要有效图标和非空说明。先运行 `node cli.mjs first-share share.json`，保留返回的 `sharedActionId` 和 `plan`，核对标题、范围、依赖及制品摘要。按 `operation` 选择下一步。

| 预览结果 | 下一步 |
|---|---|
| `publish` | 核对无误后运行 `node cli.mjs first-share share.json --mode publish --plan <plan> --confirm`。有公共子程序时先核对 `dependencies`，同意嵌入这些正文后在请求里加 `"includeDependencies": true`。 |
| `bind` | 分享已存在。把原 `sharedActionId` 加入请求，重新预览，再运行 `node cli.mjs first-share share.json --mode bind --plan <新plan> --confirm`。只写账号绑定，分享版本和公开范围不变。 |
| `bound` | 已绑定。运行 `node cli.mjs update-template <actionId> --out update.json` 生成后续更新请求。 |

HTTP 默认 `mode` 为 `preview`。确认时提交原请求和 `mode`（`publish` 或 `bind`），用 `expectedPlan` 传入预览返回的 `plan`。首次创建不能指定分享 ID。**已有链接、旧版网页分享或上次回执丢失时**，请从一开始就带上链接中 `code` 对应的 `sharedActionId` 和原 `isPublic`，这样只核对指定的已有分享。版本或正文不符时先核实差异，不能强制覆盖。

成功回执含 `url`、`revision`（分享修订）、`catalogRevision`（账号修订）和 `binding`。`saved` 表示绑定已回读验证。若为 `unconfirmed`，分享可能已成功，保留链接并按上表重新核对，勿再次首发。CLI 此时返回非零退出码，错误 JSON 的 `firstShare` 保留定位信息。令牌接口不接受浏览器会话，不保存账号令牌。

### 用账号令牌更新 V2 动作

网页服务默认在 `5088` 提供分享和更新接口。也可独立运行 `node cli.mjs serve --api-only`，仅在本机 `5089` 端口提供这两个接口，不打开网页会话库。此时在调用端设置 `$env:QUICKER_NEXT_SERVER = 'http://127.0.0.1:5089'`。

启动 `npm start` 后，发布脚本直接请求 `POST /api/v1/actions/update`。只需在请求头传 `Authorization: Bearer <账号访问令牌>` 和 `Content-Type: application/json`。如使用临时登录令牌，可改用 `Authorization: QuickerToken <临时令牌>`，每次请求都会重新兑换。此入口不创建登录会话，拒绝 Origin 和 Cookie。令牌从凭据管理器注入，不放在文件、URL 或命令行参数里。

**从已有分享生成更新文件**。以下 PowerShell 7 示例仅用于 `npm run demo`，按顺序覆盖模拟目录中的 Clip 两个入口和 RaiShot。真实账号请用自己的服务、令牌和动作 ID。

```powershell
& {
    $demo = 'http://127.0.0.1:5098'
    $previous = $env:QUICKER_ACCOUNT_TOKEN
    try {
        $env:QUICKER_ACCOUNT_TOKEN = 'private-upstream-token'
        node cli.mjs update-template 00000000-0000-4000-8000-000000000101 00000000-0000-4000-8000-000000000102 00000000-0000-4000-8000-000000000103 --server $demo --out targets.json
        if ($LASTEXITCODE -eq 0) { node cli.mjs update targets.json --server $demo }
    } finally { $env:QUICKER_ACCOUNT_TOKEN = $previous }
}
```

命令按指定的 1 至 20 个动作 ID 核对目录、正文、依赖和已有分享，不按名称匹配，不建立网页会话。`--out` 不覆盖现有文件。不传 `--out` 时直接输出一份 `mode: "preview"` 的 JSON。HTTP 调用方可向同一接口发送 `{"mode":"template","actions":[{"actionId":"00000000-0000-4000-8000-000000000103"}]}`，取响应里的 `request`。如果账号动作没有分享绑定，CLI 用 `动作ID=分享ID`，HTTP 请求在该项中同时传入已核对的 `sharedActionId`。此模式不能携带修改指令、更新日志或计划。

模板保留账号修订、分享修订和分享元数据版本，不包含令牌、正文和写入指令。将 [Clip 宿主参数](examples/updates/clip.json) 或 [RaiShot 依赖参数](examples/updates/raishot.json) 加到对应项，填写更新日志，重新预览后再确认写入。网页的已有分享预览也可复制带三个版本条件的请求。刚提交成功时，回执没有新的元数据版本，成功页只复制已确认的修订，重新预览可取得最新元数据版本。

账号绑定与远端原始动作至少要能核对一处，双方都有记录时必须一致。已有分享首次提交前会再核对来源、修订与元数据。计划摘要已加入分享来源，升级后请重新预览，旧的 `expectedPlan` 可能失效。账号写回和逐项提交分享仍是独立步骤。如果提交前复核失败，响应会保留未完成目标，但不会把尚未提交的项标记为 `pendingShare`。已发请求丢失回执时，交互页面会用原幂等键和正文重试。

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
| `template` | 只读取指定动作与已有分享，返回可编辑的预览请求 `request` |
| `compile` | [从源码编译并预览](#用一份源码更新多个动作)，返回标准更新请求 `request`、风险提示 `warnings` 和跳过项 `skipped` |
| `manifest` | [按清单预览](#从-clip-和-raishot-依赖清单更新)，返回变化、计划与绑定版本的标准预览请求 `request` |
| `preview`（默认） | 只读取。返回条目、修改字段、修订号、分享范围及 `plan` |
| `apply` | 保存并回读核对。只改账号可省略 `sharedActionId` 和 `changeLog` |
| `publish` | 一次请求完成账号写回、回读和逐个更新已有分享。需要每项的 `sharedActionId` 和一份非空 `changeLog` |

核对后可给上面的请求加 `$body.mode = 'publish'` 与 `$body.expectedPlan = $preview.plan` 再提交。也可将同一 JSON 写到 `update.json`，运行 `node cli.mjs update update.json`。CLI 执行写操作还要加 `--confirm`。API 支持直接指定模式，无需事先登录或取得票据。

- `actions` 一次接收 1 至 20 个动作。每项需要 `actionId`。预览和执行时可加 `expectedRevision`、`expectedShareRevision` 与 `expectedMetadataVersion`。可选的 `expectedPlan` 绑定请求内容、账号条目和分享版本，变更后返回 409。预览与执行只改模式及校验字段。
- `requireVariables` 校验已有默认值，`defaults` 仅修改已有变量。按键合并变量用 `variables: [{ key, defaultValue, isLocked?, desc?, preserveDefault?, keepHigherVersion? }]`，默认值用字符串。`steps` 整体替换 V2 步骤。外观用 `presentation` 的 `title`、`description`、`icon`，右键菜单用 `contextMenuData`。未指定的字段保留。
- 同步源码时，用 `preserveDefault: true` 保留用户偏好。用 `keepHigherVersion: true` 保留账号与源码中较高的版本，要求双方都是相同段数的三段或四段数字版本。两种选项互斥。例如，RaiShot 的动作源码仍要求 0.4.18 时，完整同步会把 0.4.9 升至 0.4.18，保留已单独升级到 0.4.20 的值。
- Clip 每项可传 `"clipHost":{"version":"0.32.12.0","minimumLauncherVersion":"0.31.14.1","command":"clip toggle","updateGlobals":true}`。校验 Rust 入口和启动器后只更新可达的 CeaCore_Run、ClipHost 的 `rust_version`。允许更新公共子程序会影响同账号下使用它们的其他动作。发布副本将静态 `%%GUID` 调用转成内嵌子程序，账号内仍保留引用。
- Clip 官方发布脚本在每个 `clipHost` 中额外传 `"upgradeOnly": true`。任一宿主版本高于目标时，整批停止。同版允许复核。两个入口共用子程序时，整个批次必须采用相同策略。普通手动更新省略此项仍可回退。依赖清单入口已强制检查升级，保持原来的清单格式。
- 传入分享 ID 就会先校验现有分享。保留分享页文案、图标和可见范围，仅提交原生 2.x 制品。不能通过此接口新建分享。脚本、旧版兼容载荷、受保护和无法解析依赖的发布会在写回前停止。
- 成功返回 `account`、`revisions`（写操作）和 `published`。相同账号内容跳过写入。账号同步和各次发布无法一起回滚。失败时先检查 `progress.account`、`progress.published` 和 `progress.pendingShare`，结果不明时先核对远端版本。相同发布正文和日志会复用幂等键。
- `items[].details` 按子程序列出变量增删改、嵌套步骤数量及外观字段，超过 32 项用 `omitted` 给出剩余项数。已知的数字版本变量另有 `beforeVersion`、`afterVersion`。其余变量不返回默认值。每个分享给出依赖清单和发布正文的 SHA-256 摘要 `artifactHash`。

### 中断后只续发未完成的分享

**依赖清单更新**使用 `update-manifest` 或网页导出的 `update.json`。例如，先用 CLI 保存，再切到网页，或继续用 CLI。

```powershell
node cli.mjs update update.json --mode apply --confirm --progress progress.json
if ($LASTEXITCODE -ne 0) { throw '保存未完成，请检查进度' }
# 账号保存并回读后，核对已完成的回执和剩余分享
$review = node cli.mjs update update.json --resume progress.json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$review.plan) { throw '请核对中断原因和远端版本' }
$review.actions
```

核对剩余的分享和更新日志后，可单独执行发布。

```powershell
node cli.mjs update update.json --resume progress.json --mode publish --plan $review.plan --confirm --progress result.json
```

`--progress` 在发出请求前独占新文件。保存成功或部分发布时，记录会保留已确认回执和剩余队列。若只看到 `status: unconfirmed`，说明没有可用进度，请先核对远端。记录含动作和分享 ID，不含会话凭据、账号令牌、正文和更新日志。

没有 `checkpoint` 的旧记录不能用于清单续发。带有效 `checkpoint` 且原本没有 `publishedChecks` 的旧记录仍可使用。对已发项只能核实账号修订、分享修订和当前可用的来源信息，请自行确认发布正文和公开状态。请保留完整记录，删除新版记录中的核对信息会导致续发失败。

如果用 `update-template` 补齐了符合依赖清单格式的更新请求，原文件里没有 `expectedPlan`，而首次通过 `--plan` 提供了摘要，CLI 会在含 `checkpoint` 的处理记录外层保存 `originalPlan`。保留原文件和完整记录，在 CLI 中用 `--resume` 复核。每次续发都要把本次预览返回的 `plan` 交给 `--plan`，不要复用初次的摘要。

令牌 API 仍用 `POST /api/v1/actions/update`。发送 `{ "mode": "preview", "resume": { "request": 原更新文件内容, "progress": 处理记录的 progress 对象 } }`。发布时改用 `mode: "publish"`，在顶层提供本次预览返回的 `expectedPlan`（取 `plan` 值）。不可用 `apply` 续发。返回的 `published` 包含此前已确认的分享。`checkpoint` 用来核对文件和云端数据的一致性，请只使用可信来源的文件。

**普通动作更新**按下述方式保留原有的续发流程。

源码批次可以在原网页窗口重新核对剩余项。关闭窗口前请下载更新文件和处理记录。切到命令行时用 `node cli.mjs update update.json --resume progress.json` 预览剩余分享，按下方示例传入新计划。请保留原日志和已完成的回执。

账号写回已核实、分享提交中断时，API 的错误响应会提供 `progress.recovery`。它只包括未收到成功回执的动作和版本条件，不包含原来的修改指令。可直接将它作为预览请求，补上原来的 `changeLog`。复核后再传 `mode: "publish"` 与本次预览的 `expectedPlan`。若连账号保存结果也未确认，不会提供续发请求。

命令行可在首次执行时通过 `2> partial.json` 把错误响应写到新文件。下例中的 `$file` 是原始请求文件。续发即使读取了 `publish` 模式的文件也默认先预览。普通更新的旧进度只记录上次尝试中的目标和修订，无法还原全部历史回执或校验最初的日志，请保留原始请求并人工比对。

```powershell
$rest = node cli.mjs update $file --resume partial.json | ConvertFrom-Json
if ($LASTEXITCODE -eq 0 -and $rest.plan) {
    $rest.actions
    node cli.mjs update $file --resume partial.json --mode publish --plan $rest.plan --confirm
}
```

续发会核对账号动作修订号、分享修订号、分享信息版本和已写回的发布内容摘要。若回执丢失但远端实际已成功，或其他人修改了依赖，版本不一致会返回 409。带计划或版本条件的批次还要求收到高于预览修订的新回执，遇到旧回执立即停止。完全未指定条件的幂等重试仍可取回当前修订的回执。此时请核对远端记录，再决定是否需要新的发布。

### 工作台会话接口

命令行可直接执行 `node cli.mjs api /api/catalog` 或 `node cli.mjs api /api/program/prepare --body request.json`。请求体可用 `--body -` 从标准输入读取。除刷新和预览外，POST 命令需显式加 `--confirm`。

自己写客户端时，用 `POST /api/login` 提交 `{"token":"临时令牌"}`，保留返回的会话 Cookie 和 `X-Quicker-Session` 标签，在后续请求中同时发送。POST 需带 `Content-Type: application/json` 和与服务地址一致的 `Origin`。客户端示例见 [共享操作](public/workspace-api.js) 与 [命令行传输](cli.mjs)。

| 操作 | 请求 | 关键字段 |
|---|---|---|
| 刷新目录 | `POST /api/catalog/refresh` | 请求 `{}`，从返回的 `items` 中取得 `key`、`etag` |
| 读正文 | `GET /api/item?view=designer&key=…&etag=…` | `content` 为 JSON 字符串，`truncated` 为真时勿用于编辑 |
| 保存预览 | `POST /api/program/prepare` | 首次保存提交 `create: true` 和 `content`（设计器新建组合动作的 JSON 字符串），更新提交 `key`、`etag`、`content`。返回 `ticket` 和 `preview` |
| 账号写回 | `POST /api/program/apply` | 提交 `ticket`、`confirmed: true`，核对回读的 `entry` 和 `content` |
| 分享预览 | `POST /api/publish/prepare` | 提交 `key`、`etag`，返回 `draftId`、分享版本、可见性及正文大小 |
| 依赖更新预览 | `POST /api/publish/manifest/prepare` | 只接受 `manifest` 模式和当前会话标签，不占用发布草稿 |
| 发布分享 | `POST /api/publish/submit` | 提交 `draftId`、`title`、`description`、`changeLog`、`isPublic`，返回 `id`、`revision`、`url`。网页与 CLI 还传 `bindFirstShare: true`，新建分享时核验并返回绑定结果 |
| 退出 | `POST /api/logout` | 请求 `{}`，撤销当前会话 |

## 使用工作台

1. 默认进入 Agent 首页，直接描述需求或添加现有动作作为上下文。点左侧「编辑器」进入[编辑工作区](https://quicker.alinko.cc/?view=editor)，展开「资源管理」可在动作、子程序和动作页之间切换。在可编辑的组合动作或子程序上点对话图标或按 Alt+Enter，可以将其添加到 Agent 对话。按 Ctrl+K 可跨分类搜索资源、已打开文档和本机草稿，按 Enter 打开。侧栏「编辑器」旁的加号菜单可创建新文档。未登录时可体验示例。右上角主题菜单可选浅色、深色或跟随系统，默认为跟随系统，选择保存在当前浏览器。
2. 点击「登录」，使用账号密码或临时登录令牌登录后自动同步 Quicker Sync V5 目录。点击「刷新云端目录」可重新同步。
3. 单击云端条目在当前页预览，双击、按 Enter 或编辑后固定标签。通过文档工具栏中的「云端详情」查看原始版本、下载 JSON 或准备发布。关闭当前标签会切换到相邻标签。关完所有标签后，可直接搜索资源和草稿、新建动作或导入 JSON。
4. 点流程中的加号，或按 /、Ctrl+Space 调出步骤补全框，搜索模块或子程序，用方向键选择，再按 Enter 或 Tab 插入。点「交给 Agent」可把输入的需求和插入位置带到对话中，发送前可以继续编辑。选中步骤按 Ctrl+Enter 可交给 Agent 修改。单击步骤在右栏调整参数，变量选择器可按名称、类型、分组或说明搜索。「新建并绑定变量」会沿用搜索栏中的名称。双击弹窗编辑，右键查看可用操作。按 A 或 B 在当前步骤前后插入，按 F1 查看快捷键。点击「打开」进入对应子程序。变量可移到右侧，点击变量旁的放大镜可查找引用。
5. 切换文档会临时保留选中位置和撤销记录。刷新网页前请用「保存草稿」保存到本机，或「导出」下载编辑后的 JSON。侧栏底部可「导入 JSON」或打开「本机草稿」。登录过期后若仍有未保存的编辑，请先保存或导出，再点「重新登录」。
6. 在设计器新建组合动作，或在 Agent 预览中点「创建并打开」，再点「保存到账号」。核对 Quicker 账号、标题和步骤后点「确认保存」。首次保存沿用动作 ID，回读成功后可在同一标签继续修改，后续保存更新同一条目。动作默认只保存在个人账号，未加入面板，也未公开分享。
   - 「保存草稿」（Ctrl+S）只保存到浏览器。本机新建的组合动作草稿重新打开后也能保存到账号。导入的 JSON 不支持直接作为新动作写入。
   - 已有账号动作的本机草稿也可继续写回。请使用原账号，确保云端仍是草稿对应的版本，并先关闭单独打开的云端原版标签。
   - 修改已有云端动作或公共子程序后，同样点「保存到账号」核对变更。勾选「保存后打开发布预览」会在保存成功后进入下一步，发布仍需单独确认。
7. 在已同步的动作编辑器点「发布动作」，或从「云端详情」点「准备发布」。核对发布来源、分享 ID、正文大小、可见范围和随动作分享的子程序，填写标题、说明与更新日志，查看预览后点「确认提交」。首次分享默认仅链接可见。版本冲突时点「重新预览」，保留自己填写的文案，重新核对最新版本和范围。成功后可复制链接或下一次更新的 API 模板。

## 界面语言

顶部语言菜单提供简体中文、英语、日语和韩语。首次打开按浏览器语言匹配，无法匹配时使用简体中文。手动选择保存在当前浏览器中。语言切换无需重新加载，保留打开的文档、选中步骤、撤销记录和对话。自己的动作、变量名、脚本、表达式和模型历史回复保持原文。

各功能的译文位于 **tools/i18n/**，每行按简体中文、英语、日语和韩语顺序用制表符分隔。更新后运行 **npm run build:i18n** 生成静态语言包。简体中文使用源文案，其他语言只按需下载所选语言包。模块名和常用参数经过人工翻译，部分模块说明和选项由本地 [HY-MT](https://huggingface.co/tencent/HY-MT1.5-1.8B-GGUF) 辅助翻译，运行时无需翻译服务。目录更新后请同步词典，并运行 **node --test test/i18n.test.mjs** 检查遗漏。

## Agent 对话与写动作专家

打开[Agent 首页](https://quicker.alinko.cc/)即可提问、润色文字或讨论代码。编辑器顶栏的对话图标可以展开侧栏，继续同一段对话。首页的「最近对话」只保留在当前页面的内存中。刷新、切换账号或更换模型服务地址会清空对话。

- 默认是普通对话。模型只收到消息、近期对话和你主动添加的参考资料。普通对话无需模型支持工具调用，回复里的代码或 JSON 只作为文本显示。
- 点「添加」选择「写动作专家」，也可以输入 `@写动作 把剪贴板里的网址去重`，或直接说「帮我写一个去重剪贴板网址的 Quicker 动作」。发送前可点专家标签上的叉改为普通对话。专家按条调用，明确要求继续改方案时会再次选中。
- 说「随便写个动作我看看效果」会直接交给专家，默认建议一个只弹通知的示例，确认后才创建。普通聊天和明确的编写请求都不额外分类。只有可能涉及自动化又拿不准的请求，会先用当前模型做一次简短判断，仅发送本条消息，不附带历史、文档或模块目录。移除专家后本条只进行对话。
- 在输入框中键入 `@` 或点底部的 `@` 按钮，可按名称筛选专家、组合动作、子程序、已打开的文档和草稿。打开流程后还可以搜索步骤。用 ↑ ↓ 选择，按 Enter 或 Tab 添加，按 Esc 收起。选择只替换光标前的引用词，保留其余正文，不会自动发送。
- 点「添加」也可以浏览可用的上下文。添加参考资料后仍可正常问答。从设计器的插入点或选中步骤发起修改时，自动带上专家和编辑目标。
- 写动作需模型支持工具调用。专家根据描述和可用上下文提出方案，在确认按钮旁显示具体写入位置。可以继续追问、停止生成或移除引用。使用本机配置时，服务需支持 OpenAI 兼容的 Chat Completions 并允许工作台跨域请求，包括 Authorization 和 Content-Type 请求头。公网地址需使用 HTTPS，本机服务可以使用 HTTP。
- 编写时如果模型只回复进度就结束，专家会在剩余轮次内再请求一次完整方案。如果首轮正常结束却没有文字或工具调用，专家会改用不带工具的普通请求，让同一模型直接返回方案并在本地校验。断流、取消或服务明确拒绝时不自动重发。
- 如果模型明确拒绝或两次正常响应都没有方案，只有明确允许自由演示的独立新建请求（如「随便写个动作」「写个动作，随便写」）在没有调用过工具时才会显示标注为「本地示例」的通知动作。服务拒绝会记录在工作过程中。指定了功能或修改目标的请求会保留原需求并提示失败。看到方案卡后，可以展开检查步骤和参数，也可以说「帮我优化一下这个流程」继续修改。确认后才会应用到编辑器。
- 编写时「工作过程」默认展开，先显示可用模块数量和匹配到的候选模块。模型的公开说明会逐段出现，搜索结果、参数查阅和校验记录随进度更新。展开模块可以查看参数名。生成方案后仍可回看过程，手动收起后不会自动展开。支持流式输出的直连接口和账号转发都使用 SSE。首次请求若明确被接口拒绝（400 或 422）且没有接收到内容，网页会尝试一次普通响应。中途断开不会自动重发。
- 校验失败时按模块当前模式提示允许的输入和输出。连续三次遇到相同错误会停止，原需求保留在输入框。同一对话原样重发时会带上次错误的步骤位置、模块和字段信息，点击「查看上下文」可以核对。模型把 C# 的结果写成通用 output 且绑定明确时，网页会标明更正到普通模式的 rtn 或低权限模式的 resp。
- 方案可放大阅读，每一步显示用途和变量传递。手动验证示例由模型提供，网页只检查结构，未运行桌面动作。可用[清理选中文本示例](examples/清理选中文本.json)导入试阅。
- 展开步骤查看参数、变量和分支。新建动作会打开一个新文档，从步骤补全框发起的请求只插入到指定位置，普通追加会写入当前流程末尾，替换会一并移除所选步骤的子分支。应用后可用 Ctrl+Z 撤销。保存到账号、保存草稿或导出需手动操作。模型没有执行、保存、同步或发布权限。
- 本机 OpenAI 兼容模式由浏览器直接请求指定服务。地址和模型名保存在此浏览器，密钥默认只留在页面内存中。勾选保留后密钥会进入当前标签页的 sessionStorage，可在设置中忘记。请只使用可信服务和受限密钥。
- 写动作请求包含需求、近期对话及上次方案。未添加上下文时不附带当前文档。引用流程会带上文档和作用域名称、变量名与类型、步骤模块名。引用步骤时还附带选中步骤的部分参数。过滤规则无法识别所有敏感文本，发送前请点「查看上下文」核对。专家可以按需查阅本地模块定义，但不会收到 Quicker 登录信息或整个云端目录。
- [Vercel AI SDK 的 ToolLoopAgent](https://ai-sdk.dev/docs/agents/building-agents) 在独立 Web Worker 内运行，最多调用模型 7 轮。首轮会附上相关模块的参数摘要。最多检索 4 轮，保留最后 3 轮供提交和修正方案。可以用[剪贴板网址去重示例](examples/剪贴板网址去重.json)验证「导入 JSON」和步骤预览。编译时校验模块、参数、变量引用和分支结构，无法保证脚本或表达式可安全运行。请先检查涉及文件、网络、剪贴板和程序启动的步骤，再在桌面端调试。

## 关联 Alinko 账号

登录 Quicker 后打开顶部「Alinko」，或使用[关联入口](https://quicker.alinko.cc/?view=alinko)。点击「前往 Alinko 授权」，在账号中心确认身份后，回到原网页核对显示的账号，再点「确认关联」。若已为当前 Quicker 用户加密暂存配置，本次确认会将其转入 Alinko 账号。已存在的配置不会被自动覆盖。每个账号只能有一个关联，解除关联会保留 Alinko 的模型配置，并阻止原 Quicker 账号继续调用。

每个 Alinko 账号可保存最多 20 组 **Base URL 和模型 ID**。输入框旁显示当前模型 ID。点击它可打开「模型设置」，同名模型用协议和序号区分。只有新增或编辑配置时才显示服务地址。原有 PingStream 配置可以直接使用。

- 点击「新增配置」，填写公网 HTTPS 地址并保留服务商要求的路径（如 `/v1`），选择 OpenAI 兼容或 Anthropic 协议，按需填写密钥。点击「拉取模型」选择或手填模型 ID，再点「保存并使用」。试拉模型不会保存新密钥。
- 使用 DeepSeek 官方服务时可填写 `https://api.deepseek.com`，选择 OpenAI 兼容协议。账号转发不会保存或回传模型的推理内容，因此调用工具和短意图分类使用[非思考模式](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)，普通聊天沿用服务默认设置。
- 点击配置行即可切换地址和模型。铅笔按钮可修改配置。地址与协议均相同时，新增可沿用已有密钥，编辑时留空保留原密钥。更换地址或协议后需要重新提供密钥。不同配置的密钥可独立更新。
- 切换服务地址或协议会清空本标签页的对话，避免将历史内容带到新服务。删除需要二次确认。删除当前项会改用列表中剩余的第一项。其他标签页可重新打开设置获取最新列表。

对话、相关动作内容和模型列表请求会发送给所选模型服务。Alinko 账号中的密钥加密保存，浏览器只能读取配置摘要。选择「OpenAI 兼容服务（本机配置）」时，密钥不会自动转入 Alinko。

服务端按 Alinko OIDC 的固定发行方和稳定用户 ID 隔离配置，不使用昵称或邮箱自动关联。模型密文保存在实例的 **.data/agent/**，密钥与 OIDC 应用凭据由 systemd 的 **LoadCredential** 单独提供。请分开保管密文备份和加密主密钥。授权回调固定为当前站点的 **/api/agent/alinko/callback**，采用授权码与 PKCE S256，申请 openid 和 profile。普通本地安装不带账号服务配置时仍可使用本机模式。

## 反馈与 Webhook

侧栏 **反馈与 Webhook** 打开账号专属管理页。授权后可查看最近收取时间、水位、待处理与已处理数量、最近 50 条反馈及已确认回复、Webhook 是否配置和重试状态。未配置 Webhook 时仍可通过独立密钥使用队列 API。服务器管理员配置签名回调；页面不会泄露密钥、回调地址或账号令牌。

## 数据与发布范围

- 设计器的输入参数支持原位编辑。点框内箭头或按 Alt+↓ 展开，固定选项和当前作用域的变量共用搜索框。点加号可用搜索词新建并绑定变量，底部可切换表达式或恢复默认。按 Esc 取消选择，保留当前值。

- [动作设计器](https://quicker.alinko.cc/?view=designer)的侧栏和步骤弹窗共用参数编辑器。模拟按键 A 支持按顺序点选，点击「录入按键」后只接收一次组合键，Esc 取消。系统快捷键可手动点选。模拟按键 B 可以在原有 SendKeys 文本的光标处插入按键。颜色、字体、坐标和区域字段可直接预览或填写原值。
- 「选择进程」可搜索场景和动作页关联的程序，选择本机 .exe 时只读取文件名。浏览器无法直接列出运行进程。可以粘贴 Windows 的任务列表，在弹窗内选择进程名或 PID，关闭时丢弃列表。网页不会执行所配置的按键或程序。
- 「运行子程序」按被调用变量的参数显示名、类型、说明、默认值和选项渲染输入与输出。公共子程序按需复用当前版本的正文。缺少定义时显示去掉 `var:` 前缀的变量名。别名只用于显示，导出保留原始绑定键和内部摘要。
- 在「云端详情 → 流程预览」中，公共子程序只显示名称、类型、调用参数和接收结果的变量。要查看它的内部流程，先选中调用，再点「打开子程序」。内嵌子程序默认收起，可点箭头手动展开。搜索只覆盖当前流程和已展开的内嵌步骤。

- [场景浏览](https://quicker.alinko.cc/?view=scenes)和左侧「动作」目录共用筛选条件。可以组合场景、分组、置顶和关键词，点漏斗切换分组方式与排序。点动作卡片打开设计器，切回「场景浏览」可继续查看。一个动作可以出现在多个场景，动作总数按 ID 去重。
- 网页优先使用 Quicker v2 的新版面板，保留分组顺序、标记颜色和置顶状态。没有新版配置的场景才从旧动作页分组。已放入场景但未指定分组的动作显示在「未分组」，未放入任何场景的动作显示在「未分类」。
- 在左侧动作列表、顶部搜索结果或场景浏览中右键动作，选「在面板中定位」即可跳到对应分组并选中动作。动作详情和设计器的「面板位置」会列出所有入口。点击路径可以定位，点击「移动到…」可以按面板名、程序名或分组名搜索目标。想保留原入口时用「添加到面板」。
- [面板管理](https://quicker.alinko.cc/?view=panels)支持网格和列表，单击多选、Shift 连选或全选筛选结果。可把动作拖到分组或上方的分组按钮。组内可拖动单个动作排序，也可点「上移」「下移」。置顶和普通动作分别排序，保留桌面端的手动布局。删除分组会把成员转入未分组，移出面板只移除当前场景的入口。同一面板的修改可撤销、重做或放弃，关闭工作台前请逐个保存。未登录时仅修改当前页面中的示例。
- 跨面板移动前先保存或放弃来源和目标面板上已有的修改。目标面板已有所选动作时，可在目标面板内调整其分组。确认跨面板移动后会同时提交两个面板，其他场景中的入口不变。若提示无法确认保存结果，请刷新核对两个面板。
- 在面板下拉菜单选择「全部动作」或「未放入面板」，可集中整理未归类的动作。每次可备份或删除最多 50 个动作。ZIP 内是各个动作的云端 JSON 原文，不含本地修改、面板布局或账号设置。建议在删除前先下载并核对备份。
- 「删除云端动作」会影响其他同步设备，网页无法撤销。确认前会检查已同步的动作、子程序、文本指令、面板、动作页和设置，列出需要清理的位置。按变量或表达式动态选择动作时，未匹配到所选动作的调用不会阻止删除。明确的引用、损坏的数据和无法安全清理的关联位置仍会阻止删除。动态调用、名称引用和本机规则可能无法完全识别。确认后先清理关联位置并回读，再复查依赖并删除动作。两步之间若发生冲突或断线，部分位置可能已经移除，请先刷新核对。
- [动作页](https://quicker.alinko.cc/?view=pages)按关联程序分组。双击动作进入设计器，双击空位或按 F2 选择动作。拖动可交换位置，也可以从左侧资源管理拖入。支持多选、反选、批量移除和整理空位。「保存到云端」只同步现有动作页的动作位置和排列方式，移除位置会保留动作本体。其他设置留在本机草稿。页面名称属于同步元数据，导出的正文只包含原生动作页数据。
- 按 Ctrl+K 搜索指令名称或「文本指令」，也可以从[文本指令入口](https://quicker.alinko.cc/?view=commands)直接进入编辑器。触发设置和操作参数可分开编辑。网页只呈现配置，不执行指令或启动本机程序。未随目录同步正文的条目在首次打开后补全分组。

- Sync V5 目录提供动作、公共子程序、动作页和文本指令。账号设置和面板原文不会进入目录或下载接口。账号写入支持已有动作和公共子程序的正文、可核实的 v2 场景面板、动作页布局和明确选择的动作删除。预览和提交时分别校验版本，保存和删除凭据绑定会话、三分钟有效且只能提交一次。写回保留条目身份、共享来源和保护字段。执行和调试仍依赖桌面客户端。
- 目录可显示 Font Awesome Free、Quicker 内置图标、Iconify、Quicker 图标 CDN 和 Icons8 图标。不受支持的图标使用类型图标代替。
- 网页发布支持原生 2.x 动作及可解析的静态 `%%GUID` 子程序调用。发布副本嵌入依赖，账号动作仍保留原引用。动态调用、脚本、旧版兼容载荷、来源限制和独立发布公共子程序仍需桌面端处理。
- 发布使用云端原版动作，写入 Quicker 分享服务。已有绑定优先使用原分享 ID。网页和令牌入口用同步库世代与动作 ID 计算同一首发 ID，网页还会查找旧版按账号 ID 生成的分享。旧版未绑定的分享可以[按原链接补绑](#首次分享与补绑)。
- 手动保存的草稿保留在浏览器本地存储中，可在「本机草稿」中删除。安装实例的同步设备标识保存在本地 **.data/device-id**。

## 登录与数据缓存

MCP 账号权限可以随网页登录，也可以单独授权 30 天或 90 天。独立授权在网页退出后仍可使用，可在「API 密钥」中取消。详见 [MCP 授权](MCP.md#从草稿到账号和分享)。

- 在个人设备上勾选「最长保持登录 90 天」后，同一浏览器可跨服务重启恢复登录。期限取 90 天与 Quicker 返回的授权有效期中较早的一项。缺少明确授权期限时上限为八小时。取消勾选使用仅驻留在内存中的短会话，最长八小时。重新部署或重启后，短会话需要重新登录。
- 浏览器保存随机的 HttpOnly 会话 Cookie。服务端用该随机值派生独立密钥，将上游返回的授权、用户摘要和数据缓存分别压缩并用 AES-256-GCM 加密到 **.data/sessions/**。密码、一次性登录令牌和发布预览不持久化。退出或收到强制登出时撤销会话，过期记录自动清理。清除浏览器 Cookie 后需重新登录。部署时保留实例的 **.data/** 目录，不要把它打进发布包。设计参考 [OWASP 会话管理](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) 和 [OWASP 加密存储](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)。
- 新会话先分页读取目录，再用首个有效页的服务器时间补齐变化。之后每个可见页面约每分钟检查一次，页面隐藏或离线时暂停。切回页面、网络恢复会补查，同一会话短时间内复用检查结果。失败时逐步延长重试间隔，保留最后成功的目录。停用同步时清空云端目录，代际或基线失效时重新构建。没有时间戳的旧协议只能完整拉取，自动检查间隔延长至十分钟。
- 自动检查使用 Sync V5 的 CheckForUpdates，有变化才发起空上传列表的 Sync，按版本合并新增、更新与删除。只在成功合并后推进同步基线。可见期间每约十分钟、持久会话恢复、手动刷新、准备发布与首次提交前会直接执行版本核验。发布期间若源动作变更，需先打开最新版重新准备。发布回执丢失的重试沿用原请求。
- 场景面板、预览、下载和发布复用同一会话的外置正文，按代际、条目、版本和路径区分。最多保留 24 MiB 外置正文，较久未使用的优先淘汰。页面刷新会重新取压缩目录摘要，同一页面后续只接收差量或无变化标记。入口 HTML 用 ETag 重验证，带内容指纹的公共资源直接复用浏览器缓存。账号接口禁用 HTTP 缓存。
- 云端发生更新时，进行中的编辑保留原文档、选区和撤销记录。点击「打开新版」另开最新版本。同步时间是最近一次成功检查时间，悬停可查看详情。轮询受网络、编辑弹窗和上游时间戳同步机制影响，无法保证实时到达。

## 运行配置

网页工作台由 [GitHub Actions](https://github.com/ceastld/quicker-next/actions/workflows/main.yml) 测试和发布。部署配置、版本核验与回退方法见[发布说明](deploy/README.md)。

使用 Nginx 反代时，在本站的 HTTPS server 中设置 `proxy_cache off;`，以免继承共享代理缓存后丢失浏览器的 `If-None-Match`。入口 HTML 未变时应收到 HTTP 304 和零字节正文。`/dist/` 中带指纹的脚本、样式、字体和数据文件缓存一年，内容改变后自动换 URL。登录、目录、场景和正文接口应始终返回 `Cache-Control: no-store`。

| 环境变量 | 用途 |
| --- | --- |
| PORT | 回环监听端口，默认 5088 |
| QUICKER_CLIENT_VERSION | 传给 Quicker 的客户端版本，默认 2.2.1 |
| QUICKER_WEB_ORIGIN | 经私有 HTTPS 反向代理使用时填浏览器访问的完整源。代理保留原始 Host，后端仍绑定 127.0.0.1。 |
| CREDENTIALS_DIRECTORY | 可选，指定服务账号可读的凭据目录。启用 Alinko 账号关联时，从其中的 `alinko-agent` 文件读取 JSON 字段 `clientId`、`clientSecret` 和 `key`。密钥和配置文件应放在仓库外。 |
| QUICKER_VIEWER_STAGE | 填 **1** 只在云端目录显示条目和详情。默认开启设计器。上线后也可在首页附加 **?view=catalog** 切回目录模式。 |
| QUICKER_VIEWER_STAGE_FILE | 可选，只读配置文件路径。内容为 **1** 或 **2**。切换后刷新页面即可看到对应阶段。 |

## 查看器资源

模块和字段名称来自 Quicker 文档站的模型目录，用于识别兼容动作。桌面资源图标在本项目中以相近的免费图标显示，动作本身的图标标识保持不变。字体及图标来自自托管的 [Font Awesome Free 6.7.2](https://docs-v6.fontawesome.com/web/setup/packages)。许可信息见 [Font Awesome Free 许可证](public/assets/fontawesome-LICENSE.txt)。

这些资源随站点一起部署。更新资源时，运行 **node tools/import-viewer-assets.mjs**，依次传入文档站源码目录和解压后的 Font Awesome Free npm 包目录。

代码高亮在浏览器本地完成。脚本、表达式、步骤 JSON 和云端源码可跟随主题着色，超过 12 万字符时使用纯文本。Quicker 表达式支持 `$=` 和 `$$`，当前作用域中未找到的变量会标红。高亮不执行脚本，也不修改原文。

运行 **npm run build:web** 将 React 首屏预渲染到 **public/dist/index.html**，并生成带内容指纹的脚本、样式和资源。**npm start**、**npm run demo** 和 **npm test** 会自动执行这一步。修改页面后重新构建并刷新浏览器即可。编辑器、场景和面板、MCP、模型设置和对话预览按需加载。直接运行 **node server.mjs** 时应先准备构建产物。发布时保留上一版带指纹的文件，供已打开的标签页继续加载。请勿打包 .data 目录。

站点已包含 PrismJS 语法包和模型 Worker，生产服务运行无需额外安装依赖。开发时先运行 **npm ci --ignore-scripts**。更新高亮包执行 **npm run build:syntax**，更新 Agent 或共用的校验模块后执行 **npm run build:agent**。许可信息见 [prism.js](public/prism.js) 和 [Agent 依赖许可](public/assets/agent-LICENSE.txt)。

## 验证

安装开发依赖后运行 **npm test**。测试覆盖模拟账号会话、跨重启恢复、增量及删除、千条目录的差量传输、版本隔离、步骤和变量、动作页位置、图标、按版本下载与发布冲突处理。模型测试使用本地模拟响应，不需要真实密钥。

## 许可证

Quicker Next 的原创代码采用 [GNU 通用公共许可证第 3 版](LICENSE)（`GPL-3.0-only`）。项目按现状提供，不提供担保。第三方字体、图标、语法高亮和模型依赖各自沿用上文列出的许可。Quicker 名称、标识及第三方服务的使用权不属于本代码许可的范围。
