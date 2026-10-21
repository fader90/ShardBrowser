#!/bin/sh
set -eu

container=${1:-liaoyi-shared-cache}
destination=${2:-/app/ws-ai-docker/data}

case "$destination" in
  /*) ;;
  *) echo "目标数据目录必须是绝对路径。" >&2; exit 2 ;;
esac
if [ -L "$destination" ]; then
  echo "拒绝使用符号链接目标目录：$destination" >&2
  exit 2
fi
parent=$(dirname "$destination")
mkdir -p "$parent"
staging="$destination.migration-$$"
if [ -e "$staging" ]; then
  echo "迁移临时目录已存在，为避免覆盖数据已停止：$staging" >&2
  exit 2
fi
if [ -e "$destination" ] && [ ! -d "$destination" ]; then
  echo "目标路径不是目录：$destination" >&2
  exit 2
fi
if [ -d "$destination" ] && [ -n "$(find "$destination" -mindepth 1 -maxdepth 1 -print -quit)" ]; then
  echo "目标目录非空，为避免覆盖数据已停止：$destination" >&2
  exit 2
fi
if ! docker inspect "$container" >/dev/null 2>&1; then
  echo "找不到原容器 '$container'；请将原容器名作为第一个参数传入。" >&2
  exit 2
fi
if [ -z "$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}}{{end}}{{end}}' "$container")" ]; then
  echo "原容器没有独立 /data 挂载，拒绝猜测或复制容器可写层。" >&2
  exit 2
fi

was_running=false
cleanup() {
  status=$?
  if [ -d "$staging" ]; then rm -rf "$staging"; fi
  if [ "$status" -ne 0 ] && [ "$was_running" = "true" ]; then
    docker start "$container" >/dev/null 2>&1 || true
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if [ "$(docker inspect --format '{{.State.Running}}' "$container")" = "true" ]; then
  was_running=true
  docker stop "$container" >/dev/null
fi

mkdir "$staging"
# Stop first so cache.db and any SQLite WAL/SHM files form a consistent snapshot.
docker cp "$container:/data/." "$staging/"
if [ ! -f "$staging/cache.db" ]; then
  echo "旧 /data 中没有 cache.db；迁移停止，原服务数据保持不变。" >&2
  exit 1
fi

image=$(docker inspect --format '{{.Config.Image}}' "$container")
docker run --rm --network none --user 0:0 \
  -v "$staging:/data" --entrypoint chown "$image" -R 1000:1000 /data
docker run --rm --network none --user 1000:1000 \
  -v "$staging:/data" --entrypoint node "$image" -e '
const Database=require("better-sqlite3");
const db=new Database("/data/cache.db",{readonly:true,fileMustExist:true});
const result=db.pragma("integrity_check");db.close();
if(result.length!==1||result[0].integrity_check!=="ok")throw new Error("SQLite integrity_check未通过");
console.log("SQLite integrity_check: ok");
'

if [ -d "$destination" ]; then rmdir "$destination"; fi
mv "$staging" "$destination"
trap - EXIT HUP INT TERM
echo "聊天、客户及缓存数据库已迁移并验证：$destination/cache.db"
echo "旧容器已停止；原Docker卷保留未删除。现在可按部署说明重建服务。"
