# Quicker Linux 本地运行内核

在 Quicker Next 网页工作台导出组合动作 JSON，或用 `quicker-next export` 导出带 `itemData` 的文档。运行器读取本地文件，无需登录、联网或启动网页服务。这个版本提供命令行和 Node.js 接口，面板、全局快捷键和云端同步暂未接入。

## 解压试用

以下命令在 Linux x64 发行包所在的目录执行。包内附带 Linux 版 Node.js，适用于能运行该 Node.js 的 glibc 系统。

```sh
tar xzf quicker-linux-x64.tar.gz
cd quicker-linux-x64
./quicker --help
./quicker modules
./quicker run examples/剪贴板网址去重.json --clipboard 'https://q.cn https://q.cn www.demo.com'
printf '  第一行  \n\n  第二行  \n' | ./quicker run examples/清理选中文本.json --selection - --trace
```

第一条动作返回的 `variables.数量` 为 2。第二条的 `events[0].text` 为 `第一行\r\n第二行`。这两种方式使用内存剪贴板或模拟选区，不影响桌面。

用随包提供的目录清单示例验证文件筛选、循环、摘要和表格导出。下面的命令只读取示例目录顶层的 JSON 文件，在 `outputs.清单` 中返回 CSV 文本。

```sh
./quicker run examples/目录文件清单.json --allow-files --inputs '{"目录":"examples","筛选":"*.json"}'
```

在源码仓库根目录可用 Node.js 22+ 直接运行同一入口，无需安装 npm 依赖。

```sh
node linux/cli.mjs run examples/剪贴板网址去重.json --clipboard 'https://q.cn https://q.cn'
node linux/cli.mjs run action.json --param '动作参数' --inputs '{"原文":"示例"}' --library sub.json
```

## 传入动作与读取结果

- `run -` 从标准输入读取动作 JSON。动作、`--clipboard`、`--selection` 中只能有一处使用 `-`。直接传文本时保留换行。
- `--param` 设置 `quicker_in_param`。`--inputs` 接收 JSON 对象或 `@文件名`，按内部变量名给 `isInput` 变量赋值。输入文本按数据处理，不会二次执行其中的表达式。
- `--library` 可重复指定本地公共子程序，按 `%%ID` 或 `%%名称` 解析。内嵌子程序按 ID 或名称解析。支持 `var:变量名` 和无前缀绑定。
- `--action 另一个动作.json` 可重复注册供 `sys:runaction` 同步调用的动作，按 ID 或唯一名称查找。被调用动作收到独立的 `quicker_in_param`，可以用 `sys:stop` 返回结果。所有动作和子程序共用本次超时、调用深度、宿主权限和步骤上限。通过 `GetRunningActionCount` 可查询当前编译实例内的运行次数。
- 成功时标准输出只有一份 JSON。`returnValue` 是停止步骤的返回值，`outputs` 只含 `isOutput` 变量，`variables` 含主作用域的所有变量，`events` 记录文本输出、写剪贴板、通知和日志。`warnings` 记录按步骤设置忽略的错误。结果可能含剪贴板或文件正文，请保护输出。
- 失败时退出码非零，标准错误返回 JSON。步骤错误带 `scope`、`path`、`runner`，路径和网页一致。`--trace` 在标准错误逐行输出执行轨迹。Ctrl+C 取消运行。
- 默认超时 30000 毫秒，步骤和循环迭代合计上限 100000，可通过 `--timeout` 和 `--max-steps` 调整。子程序调用深度默认 32。CLI 在独立工作线程中执行，同步代码阻塞时主线程会终止工作线程。
- 可选 `--state 本地文件.json` 在成功后保存主动作的 `saveState` 变量及状态存取记录。动作状态按动作 ID 隔离，缺少 ID 时用正文摘要。全局状态只在共用同一状态文件时共享。写入使用同目录的 `.lock` 文件，运行失败时不提交状态。文件、剪贴板和外部程序已产生的效果无法回滚。状态可能包含敏感信息，请使用私有目录。

## 选择 Linux 系统能力

默认仅在内存中处理桌面输入输出，未提供的选区或剪贴板读取会报告错误。以下参数只应用于已检查的可信动作。运行器不提供操作系统沙箱。

| 参数 | 打开的能力 |
| --- | --- |
| `--desktop` | 用真实桌面替代模拟选区、剪贴板、文本发送与通知。X11 使用 `xclip` 和 `xdotool`，读取 PRIMARY 选区，粘贴会改写剪贴板并发送 Ctrl+V。Wayland 使用 `wl-paste` 和 `wl-copy`，需合成器支持 PRIMARY，暂不向活动窗口注入按键。通知使用 `notify-send`。 |
| `--allow-files` | 允许读取、写入、移动、删除文件和访问 SQLite 数据库。相对路径以调用者工作目录为准。文件枚举不跟随子目录中的符号链接。 |
| `--allow-network` | 允许 HTTP 和 HTTPS 请求，包含本机和内网地址。下载、上传本地文件或保存响应文件还需要 `--allow-files`。 |
| `--allow-process` | 允许查询进程，通过 `xdg-open` 打开网址，以及用当前用户权限启动任意程序或脚本。程序本身能直接访问文件和网络，不受前两项开关约束。普通 `run` 步骤在指定 `waitExit` 或绑定进程输出、退出码时等待结束，否则启动后返回 PID。 |

## 兼容范围

复用网页的 `public/model.js` 和 `public/assets/step-catalog.json`。支持 xAction、独立子程序、字符串载荷和旧版 Data，不会运行查看器已经截断的内容。`./quicker modules` 列出 Linux 已接入的步骤、名称和输出键。每个步骤只支持下述常用模式，具体模式决定哪些输出会被写入。

| 类别 | 已接入的步骤键，省略 sys: |
| --- | --- |
| 流程 | comment、delay、group、if、simpleif、each、repeat、break、continue、stop、subprogram、runaction |
| 变量和数据 | assign、compute、numcompare、strcompare、newguid、randomnum、numberprocess、listoperations、dictoperations、jsonextract、statestorage、tableoperation、dboperation |
| 时间和文本 | getcurrenttime、computetime、regexextract、strreplace、splitstring、joinlist、formatstring、stringprocess、textcounter、charinfo、color、enc |
| 文件和目录 | readfile、writetextfile、checkpathexists、fileoperation、pathextraction、getfolderpath、gentempfilepath |
| 网络 | http、download、openurl |
| 系统与脚本 | getsysinfo、checkprocessexists、run、runscript、jsscript、pythonscript |
| 剪贴板和输出 | getclipboardtext、getselectedtext、waitclipboardchange、writeclipboard、outputtext、notify、log |

- 变量支持文本、整数、小数、布尔、日期时间、列表、词典、表格、枚举、对象和任意类型。单线程顺序执行。支持禁用、步骤后延迟、`stopIfFail`、步骤组 `skipErr`、子程序返回和 `forcestop`。
- `$$共 {数量} 条` 做文本插值。`$={原文}.Trim().Length > 0 ? {原文}.Trim() : "空"` 使用受限表达式语法。支持算术、比较、布尔短路、三元、空值合并、索引、部分字符串和 Math 方法。数字遵循 JavaScript 数值语义。表达式不支持任意 C#、反射或 JavaScript 执行。
- 正则使用 JavaScript RegExp，JSON 路径支持字段、下标和 `[*]`。格式化支持 `{0}` 到 `{4}`。字符信息返回首个 Unicode 码点。颜色支持十六进制、RGB 和 RGBA 文本。`enc` 支持摘要、HMAC 及 AES-CBC，输入可选文本、十六进制或 Base64。
- `getcurrenttime` 支持当前时间、日期变量、ISO 文本、指定数字格式和 Unix 秒或毫秒时间戳。使用系统本地时区，`useUtc` 可切换至 UTC。日期变量在 JSON 中以 ISO 时间串输出。`computetime` 支持取日期、加减时间和计算时间差。
- 表格用对象数组表示。支持 CSV 和 JSON 导入、增删改、筛选、排序和导出。筛选支持形如 `[数量] >= 2` 的单列比较。`dboperation` 使用 Node 内置 SQLite，连接字符串填数据库路径或 `Data Source=路径`，每步打开一次连接，执行单条语句。支持 `Query`、`Execute`、`ExecuteScalar`，参数可用词典或数组。建议使用包内 Node.js。
- `fileoperation` 支持创建目录和空文件、复制、移动、改名、删除文件或空目录。枚举可用 `*.txt`、`.png;.jpg` 或 `regex:` 模式。`checkpathexists` 仅在绑定对应输出时计算文件 MD5、SHA-1 和 SHA-256。常用目录按 XDG 环境变量和主目录解析。
- `http` 支持 JSON、Text、FORM 和 BinaryFile 请求体。文本响应上限 16 MiB，返回状态码供动作判断，包括 4xx 和 5xx。大文件可用 `download` 流式下载，接收完成才替换目标文件。暂不支持关闭证书检查、SSE 回调或强制代理。
- `runscript` 同步运行 UTF-8 脚本，Linux 的 `type` 可填 `sh`、`bash`、`node`、`python3` 或 `CUSTOM`。`jsscript` 通过包内 Node.js 调用 `exec()`，可使用 `quickerGetVar` 和 `quickerSetVar`，返回 0 表示成功。`pythonscript` 需要本机 Python 3，可用 `quicker.context.GetVarValue` 和 `quicker.context.SetVarValue` 操作变量。两者通过 JSON 传递数据，仅在脚本成功后写回已声明变量。
- 剪贴板等待仅比较纯文本变化。暂不支持并行分支、后台动作、图片及图形面板。

## 嵌入和开发

在仓库或解压目录根部的 ES 模块中调用。单次执行可使用 `runAction(source, options)`。频繁调用可复用编译结果和状态，单实例限制在同一编译结果内生效。

```js
import { readFile } from 'node:fs/promises';
import { compileAction, createMemoryHost } from './linux/runtime.mjs';

const run = compileAction(await readFile('examples/剪贴板网址去重.json', 'utf8'));
const host = createMemoryHost({ clipboard: 'https://q.cn https://q.cn' });
const result = await run({ host, timeoutMs: 3000, onStep: ({ path }) => console.error(path) });
console.log(result.variables.数量, host.readClipboard());
```

`compileAction` 的第二个参数可传 `library` 子程序数组、`actions` 动作数组与共享 `state` Map。运行时可传 `signal`、`maxDepth`、`maxSteps`、`param` 和 `inputs`。嵌入模式在调用进程内协作取消。需要强制超时时使用 CLI。使用 `linux/host.mjs` 导出的 `createLinuxHost({ allowNetwork: true, allowFiles: true })` 可为可信动作提供指定系统能力。

在源码根目录用 `npm run test:linux` 验证。打包时在 Linux 上执行 `node tools/build-linux.mjs /path/to/node-distribution`，参数为带 `bin/node` 和 `LICENSE` 的 Linux Node.js 22+ 发行目录。默认使用当前 Node.js 的发行目录。打包脚本运行内置示例后，在 `.data/` 下生成对应架构的压缩包与 SHA-256 文件。
