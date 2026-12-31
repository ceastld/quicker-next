# 网页工作台发布

[Quicker Next CI](https://github.com/ceastld/quicker-next/actions/workflows/main.yml) 在拉取请求中运行测试和打包检查。推送到 `main` 后，发布任务从同一次运行取回已测试的归档，部署到 [quicker.alinko.cc](https://quicker.alinko.cc/)。在 Actions 页面选择 **Run workflow** 和 `main` 可重试当前版本。发布任务会核对分支最新提交，以及 [线上版本](https://quicker.alinko.cc/version.json) 与入口脚本。

## 构建和验证

使用 Node.js 22.13 或更新的长期支持版，在仓库根目录运行以下命令。

```sh
npm ci --ignore-scripts
npm test
node deploy/package.mjs "$(git rev-parse HEAD)" site.tar.gz
bash -n deploy/install.sh
bash -n deploy/test-model-network.sh
/usr/bin/python3 -B -m unittest discover -s deploy
```

`npm test` 先构建前端。打包脚本只复制运行依赖和本次页面引用的文件，通过独立端口验证发布包的测试使用临时目录。服务端直接执行 `node server.mjs`。解包测试时使用隔离的数据目录，勿用临时站点地址打开线上会话。

## 首次配置

1. 在仓库的 GitHub Environments 中创建 `production`，部署分支只允许 `main`。配置三个环境机密。每次轮换使用独立的 Ed25519 密钥对，公钥注释为 `quicker-next-ci`。不要使用管理员或其他项目的密钥。
2. 中转机需要 OpenSSH、Tailscale、socat 和 Python 3。将 `install.sh` 和公钥复制到只允许管理员写入的目录。以管理员身份运行 `bash install.sh relay <生产机的 Tailscale IPv4> <公钥文件>`。账号 `quicker-tunnel` 只能把标准输入输出转到指定生产机的 SSH 端口。
3. 生产机已有 `quicker-web-sync.service`、`/opt/quicker-web-sync/current` 软链接和 `/var/lib/quicker-web-sync` 实例目录。安装系统 Python 3、PyJWT、cryptography 和 sudo。将本目录中的 shell 和 Python 文件连同公钥复制到管理员专用目录。审查后运行 `bash install.sh origin <中转机的 Tailscale IPv4> <公钥文件>`。账号 `quicker-publish` 仅允许从中转机运行固定的验签和切换程序。
4. 修改 `activate.py`、`identity.py` 或主机权限时需在主机上重新审查和安装，网页发布包不会更新这些文件。

| 环境机密 | 内容 |
| --- | --- |
| `QUICKER_CI_KEY` | 专用发布私钥 |
| `QUICKER_RELAY_HOST` | 中转机公网主机名或 IP |
| `QUICKER_HOST_KEYS` | 两行已核验的 SSH 主机公钥，别名分别为 `quicker-relay` 和 `quicker-origin` |

## 自定义模型的本机地址检查

Linux 上的 `os.networkInterfaces()` 需要 `AF_NETLINK`。服务原有的地址族白名单只允许 `AF_UNIX AF_INET AF_INET6` 时，自定义模型会在连接之前失败。管理员在生产机审查后为工作台服务追加以下配置。保留原有白名单及普通用户身份，无需授予网络管理能力。

```sh
install -D -m 0644 model-network.conf /etc/systemd/system/quicker-web-sync.service.d/model-network.conf
systemctl daemon-reload
bash test-model-network.sh
```

测试以服务用户和生效的地址族限制检查本机接口，不使用模型密钥。下次发布重启服务后，在模型设置中用「拉取模型」核验。回退时仅移除此配置片段，重新加载并重启工作台服务。

## 切换与回退

发布任务使用 GitHub OIDC，将身份令牌绑定到当前线上提交和归档的 SHA-256。服务器检查仓库、分支、工作流、生产环境、触发来源与签名后，在互斥锁内确认当前版本。首次接入前的站点没有版本文件，首次发布使用 `bootstrap` 标记。

发布程序在新的 `releases/ci-*` 目录解包，复用上一版的静态分块，链接已有的 `.data`，切换 `current` 后重启服务。健康检查验证提交号、首页和匿名会话。失败时自动切回上一版。重启后未勾选保持登录的用户需重新登录。

若要人工回退，先在生产机持有 `/opt/quicker-web-sync/ci/deploy.lock` 的排他锁，核对上一版目录及数据链接，将 `current` 原子切回该目录并重启 `quicker-web-sync.service`，再核对线上版本。修复后从 `main` 重新发布。历史版本保存在 `releases/`，定期核对磁盘用量并保留当前和可回退的版本。

## 用户反馈中转（可选）
在同一个 Quicker Next Node.js 服务中运行，不依赖浏览器、QQ 邮箱或额外进程。默认未启用，不影响原工作台、MCP 和发布 API。
生产配置使用现有 `quicker-web-sync.service` 安全环境配置（不要将明文密钥放入仓库）：
- `QUICKER_FEEDBACK_OWNER`：本人 Quicker 账号 ID 或登录用户名（非昵称）。
- `QUICKER_FEEDBACK_KEY`：至少 32 字符的独立自动化密钥。生成随机值，勿与 Quicker 登录令牌或 MCP 密钥混用。
- 可选 `QUICKER_FEEDBACK_WEBHOOK_URL`、`QUICKER_FEEDBACK_WEBHOOK_SECRET`：管理员指定的 HTTPS 接收地址和至少 32 字符签名密钥。Webhook 只含事件编号和序号，不转发内容；使用时间戳和 HMAC-SHA256 验签。
- 可选 `QUICKER_FEEDBACK_ALLOW_REPLY=1`：启用经过明确确认、原帖回读、请求编号去重的公开话题回复。默认只读。

通过当前登录且已校验 `X-Quicker-Session` 的同源 POST `/api/feedback/enable`（`{"confirmed":true,"baseline":169893}`）启用自己账号；或使用独立密钥调用 POST `/api/v1/feedback/enroll`（`{"confirmed":true,"token":"新鲜的临时登录令牌","baseline":169893}`），服务器直接通过现有 Quicker 正常认证。不要从浏览器提取 Cookie 或通过聊天转移令牌。首次上游只读校验成功后才保存加密授权。省略 baseline 时建立当前通知基线，不重放历史。授权最长 90 天且不能超过上游登录有效期；过期需重新授权。启用至多一分钟后开始轮询。

自动化接口需 `Authorization: Bearer <独立密钥>`，不接受浏览器 Cookie：
- GET `/api/v1/feedback/status`、`/api/v1/feedback/events?after=0`。
- GET `/api/v1/feedback/topic?eventId=notification:...`：仅已收取事件关联的原话题。
- POST `/api/v1/feedback/ack`，`{"eventId":"notification:..."}`：处理成功后确认，不清空原网站通知。
- POST `/api/v1/feedback/reply`，`{"eventId":"notification:...","requestId":"唯一请求编号至少16字符","content":"明确确认的回复","confirmed":true}`。仅在启用回复权限且核对原帖后提交；未确认回执绝不自动重试。
- POST `/api/v1/feedback/archive`，`{"eventId":"notification:...","confirmed":true}`：仅归档已确认回复、无待处理事件且有管理权限的动作话题；归档前后读取真实状态，重复调用不会取消归档。
- POST `/api/v1/feedback/disable`，`{"confirmed":true}`，撤销服务器保存的账号授权。

通知通过真实 HTTP 读取 `/Member/Notifications?p=N`；留言列表通过 `/Member/Msg`，目前上游返回服务端 HTML，无浏览器渲染。通知 ID 持久去重，分页失败不推进水位；留言列表只提供会话 ID/预览，检测不同的新未读预览，连续完全相同的留言仍需后续详情或 SignalR 协议确认。公开话题回复使用 `/site/CreateAnswer` 与真实评论目标映射后的 `/site/AddQuestionComment`，不自动发布测试文本。

服务将数据库和加密密钥保存在现有持久化 `.data/feedback/` 中，原有发布打包流程自动包含模块。上线前必须验证真实账号的无副作用读取；用户确认前不启用自动回复。不公开状态或用户反馈。
