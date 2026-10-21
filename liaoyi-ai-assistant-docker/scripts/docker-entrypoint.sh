#!/bin/sh
set -eu

# 仅在启动服务时修复挂载配置；测试/诊断命令不会改动配置目录。
if [ "$(id -u)" = "0" ]; then
  if [ "$#" -ge 2 ] && [ "$1" = "node" ] && [ "$2" = "server.js" ]; then
    node /app/scripts/prepare-config.mjs
    mkdir -p /data
    chown node:node /data
  fi
  # 配置及宿主机数据目录就绪后，服务以node用户运行；Node成为PID 1接收停止信号。
  exec setpriv --reuid=1000 --regid=1000 --init-groups "$@"
fi
exec "$@"
