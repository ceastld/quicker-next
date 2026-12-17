# 用 Agent 编写 Quicker 动作

Quicker Next 提供 Streamable HTTP 接口。外部 Agent 可以查询模块、校验提议、写入独立的动作草稿并返回编辑器链接。经授权后，还可保存到账号、更新已有动作和发布分享。MCP 不提供动作执行。

## 连接

1. 在侧栏选择 **MCP 工作台**，或打开当前站点的 `/?view=mcp`。登录 Quicker 后进入「API 密钥」，给连接起名，点「创建密钥」。立即复制并妥善保存密钥，离开该页后无法再查看明文。
2. 在 Agent 的 MCP 设置里选择 **Streamable HTTP**，填入「接入配置」中显示的完整 URL。自托管时使用站点的 HTTPS 源加 `/mcp`。本机开发默认是 `http://127.0.0.1:5088/mcp`。
3. 客户端有 **Bearer Token** 字段时直接填密钥。使用自定义请求头时，将 `Authorization` 设为 `Bearer <API_KEY>`。请把密钥放进客户端的机密配置，不要放在 URL、聊天消息、动作参数或 Git 文件里。只支持 OAuth 登录的客户端无法直接使用这种密钥。
4. 重连后应看到14 个工具。可以对 Agent 说「用 Quicker Next 写一个动作，读取选中文本，去掉首尾空白并复制到剪贴板。先校验，再交给我在线编辑链接。」

「接入配置」提供 Codex、JSON、HTTP 三种配置示例。Codex 用户可复制配置，将实际密钥通过环境变量 `QUICKER_NEXT_MCP_KEY` 提供给启动客户端的进程。以下示例用于本地服务。

```toml
[mcp_servers.quicker_next]
url = "http://127.0.0.1:5088/mcp"
bearer_token_env_var = "QUICKER_NEXT_MCP_KEY"
```

## 从草稿到账号和分享

新密钥默认只有草稿权限。登录后到「MCP 工作台 → API 密钥 → 我的密钥」，在要用的密钥旁选择「账号读写」或「账号读写与发布」，再点「确认授权」。独立签发的密钥没有对应账号，需要换成在网站登录后创建的密钥。选择「仅草稿」并取消授权可保留密钥和草稿。

- 账号读写允许 Agent 查询、读取和修改该账号可编辑的动作。发布权限另允许它新建分享、改变分享范围和发布新版。只对可信客户端授权。确认由 Agent 向用户征求，服务端只校验凭据、版本和确认参数，无法判断对话中谁点了同意。
- 「随本次登录」只在当前网页会话内有效，退出登录、会话到期或服务重启会清除权限。保持登录最长 90 天，不勾选或上游未给出明确有效期时最长 8 小时。
- 选择「最长 30 天」或「最长 90 天」可独立授权，退出网页或重启服务后仍然有效。新建密钥时可以直接设置，已隐藏的密钥需重新粘贴一次。服务端用原始 MCP 密钥和实例主密钥共同派生加密密钥，单独加密保存 Quicker 访问令牌、账号 ID 和会员标记，不保存密码、网页登录 Cookie 或 MCP 密钥原文。只有持有此密钥的请求才能解密。
- 账号权限以所选期限、密钥到期和 Quicker 授权到期中最早的时间为准。上游强制登出时该授权失效。要提前停止独立授权，请切回「仅草稿」并取消授权或撤销密钥。重新授权和重启后需要重新预览。
- `get_account_access` 返回 `scope`、管理链接和已授权时的到期时间。`days` 为 0 表示随本次登录，30 或 90 表示独立授权。范围分别为 `draft`、`save`、`publish`。每把密钥同时最多保留一个保存预览和一个发布预览，各自有效 3 分钟。

| 目标 | Agent 应调用的工具 |
| --- | --- |
| 新建 | `write_action` 返回草稿的 `id` 和 `revision`。将它们作为 `draftId` 和 `draftRevision` 传给 `prepare_save`。 |
| 查找账号动作 | `list_account_actions` 可传 `query`，用返回的 `nextOffset` 继续分页。用 `get_account_action({actionId})` 读取正文和最新 `etag`。 |
| 更新 | `prepare_save` 除草稿参数外还要传目标 `actionId` 和 `etag`。这会替换标题、说明、主步骤和变量，保留图标、子程序和分享绑定。也可只传 `actionId`、`etag` 及改好的完整 `content` 字符串，保留原生 JSON 大整数精度。 |
| 保存并核对 | 展示预览，用户同意后调用 `save_action({ticket, confirmed:true})`。返回账号动作 `actionId` 和 `etag`，不会发布。 |
| 核对分享 | `get_publication({actionId})` 返回账号版本标识、分享 ID、分享修订号、可见范围和依赖。未发布时修订号为 0。 |
| 预览首发或更新 | `prepare_publish` 必传 `actionId`、`etag`、`expectedRevision` 和 `isPublic`。首次发布时填 0，公开分享需图标和说明。更新时填当前分享修订号与 `changeLog`。可另传 `title` 和 `description` 修改分享信息。 |
| 发布 | 另行确认分享范围和版本，再调用 `publish_action({ticket, confirmed:true})`。有公共子程序时，先列出依赖，经用户同意再加 `includeDependencies:true`。返回分享链接和修订号。 |

首次发布后会下载制品核验，并将分享 ID 绑定到账号动作。此时账号版本会变化，再编辑时重新读取 `etag`。更新原分享保持链接不变。账号或分享版本冲突时重新读取和预览。返回 `unconfirmed` 或出现网络错误时先用动作 ID 核对账号和分享，避免再次首发。发布回执丢失时可以在预览有效期内用同一份参数重试，保持幂等。分享是否通过审核以 Quicker 服务为准。

例如可以让 Agent「把刚才的草稿保存到我的账号，先展示变更。等我确认保存后，准备一个非公开分享，再让我单独确认范围。下次修改时更新同一条分享。」

## 编写与修改

| 工具 | 参数和结果 |
| --- | --- |
| `search_modules` | 按 `query` 搜索步骤模块。将结果的 `key` 用作 `runner`。 |
| `describe_module` | 用 `runner` 查询输入、输出、枚举和使用条件。 |
| `validate_action` | 校验 `plan`，返回风险提示，不保存。 |
| `write_action` | 新建时传 `plan`。更新时同时传 `id`、`revision` 和完整的 `plan`。成功后返回编辑器链接 `editorUrl`。 |
| `list_actions` | 列出当前密钥的草稿、版本和链接。 |
| `get_action` | 用 `id` 取得最新提议。加 `includeNative: true` 可取原生动作 JSON。 |

`describe_module` 返回的 `when` 表示参数适用的模式，`|` 分隔可选值。`required: true` 只在该参数适用时生效。`requiredWhen` 表示仅在指定模式下必填。例如 `sys:writeclipboard` 在 `type=text` 时需要 `text`，在 `type=html` 时需要 `html`，可附带 `text` 作为纯文本备选。

`validate_action` 和 `write_action` 返回的 `steps` 是动作中定义的步骤总数，包含条件本身和所有分支。以下参数可用于这两个工具。

```json
{
  "plan": {
    "title": "显示选中的文字",
    "variables": [{ "name": "原文", "type": "Text" }],
    "steps": [
      { "runner": "sys:getselectedtext", "outputs": { "output": "原文" } },
      { "runner": "sys:notify", "inputs": { "msg": { "var": "原文" } } }
    ]
  }
}
```

参数常量使用字符串。变量先声明再引用，输出写变量名。每个提议最多 80 个步骤、8 层嵌套和 40 个变量，提议正文限制为 128 KiB，反向代理还需容纳 JSON-RPC 外层字段。发生版本冲突时先调用 `get_action`，看清变动后再提交。新建请求超时后先查列表，避免重复创建。

编辑链接只含草稿 ID。使用签发密钥的账号登录，或在「动作草稿」选择「使用已有密钥打开草稿」。编辑器打开的是副本，修改副本不会反向覆盖 MCP 草稿。请先检查脚本、网络和文件操作，再导出或确认保存到账号。云端保存与发布是两个单独的操作。

## 密钥与自托管

- 每个账号最多 5 把密钥，每把拥有独立的 30 个草稿名额。每分钟最多 120 次 MCP 请求。密钥自创建起有效 90 天，过期或撤销会清理该密钥的草稿，请及时导出。
- 在「动作草稿」可按名称搜索、按密钥筛选和删除单个草稿。在「API 密钥」可撤销账号密钥。单独签发的密钥可在「使用已有密钥打开草稿」中读取列表后撤销。注销网页会话不会撤销 MCP 密钥。
- 正常启动使用 `.data/mcp/` 保存 SQLite 数据库和本实例的加密主密钥。服务端保存令牌摘要，草稿正文加密，名称和时间等管理信息可见。保护整个目录及备份，不要随代码分发。变更站点源后原密钥无法用于新源。
- 反向代理应保留原始 Host、Authorization 和 MCP 请求头，关闭共享缓存，避免记录请求正文与鉴权头。MCP 请求不可附带网站 Cookie。网站管理接口需要同源请求和登录会话标签。
- 使用 `npm run demo` 可在本机用模拟账号测试。模拟数据和密钥仅驻留内存。执行 `node --test test/mcp.test.mjs` 验证授权、协议、草稿、重启和隔离。
