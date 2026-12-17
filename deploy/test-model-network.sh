#!/usr/bin/env bash
# 在生产机以服务账号复现自定义模型的本机地址检查。不访问外网，不读取实例数据。
set -euo pipefail
unit=quicker-web-sync.service
families=$(systemctl show "$unit" -p RestrictAddressFamilies --value)
user=$(systemctl show "$unit" -p User --value)
[[ "$user" == quicker-web-sync && -n "$families" ]]
systemd-run --quiet --wait --pipe -p "User=$user" -p NoNewPrivileges=yes \
  -p "RestrictAddressFamilies=$families" /opt/quicker-web-sync/runtime/bin/node -e '
    const interfaces = require("node:os").networkInterfaces();
    require("node:assert").ok(Object.values(interfaces).flat().some(row => row.internal));
    console.log("模型转发可以校验本机地址");
  '
