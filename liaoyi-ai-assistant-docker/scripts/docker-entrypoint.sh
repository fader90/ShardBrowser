#!/bin/sh
set -eu

# 仅在启动服务时修复挂载配置；测试/诊断命令不会改动配置目录。
if [ "$(id -u)" = "0" ]; then
  if [ "$#" -ge 2 ] && [ "$1" = "node" ] && [ "$2" = "server.js" ]; then
    node /app/scripts/prepare-config.mjs
  fi
  # 配置初始化完成后，服务以 node 用户运行；Node 成为 PID 1 接收停止信号。
  exec setpriv --reuid=1000 --regid=1000 --init-groups "$@"
fi
exec "$@"
