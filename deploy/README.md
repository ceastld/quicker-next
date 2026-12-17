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
