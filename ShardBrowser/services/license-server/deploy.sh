#!/usr/bin/env sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
state_dir=${NIUNIU_LICENSE_STATE_DIR:-/var/lib/niuniu-license-owner}
mkdir -p "$state_dir"
state_dir=$(CDPATH= cd -- "$state_dir" && pwd)
key_path="$state_dir/license-private.pem"
env_path="$state_dir/server.env"

chmod 700 "$state_dir"

# Migrate the old layout once. Later package updates leave this state directory intact.
if [ ! -f "$key_path" ] && [ -f "$project_dir/owner/license-private.pem" ]; then
  cp "$project_dir/owner/license-private.pem" "$key_path"
fi
if [ ! -f "$env_path" ] && [ -f "$project_dir/.env" ]; then
  cp "$project_dir/.env" "$env_path"
fi

if [ ! -f "$key_path" ]; then
  printf '%s\n' "缺少授权私钥：请首次部署时将配套 license-private.pem 放入 $key_path" >&2
  exit 1
fi

if [ ! -f "$env_path" ]; then
  umask 077
  admin_token=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
  cat > "$env_path" <<EOF
ADMIN_TOKEN=$admin_token
LICENSE_PRIVATE_KEY_FILE=$key_path
PUBLISH_ADDRESS=127.0.0.1
EOF
fi

# Normalize a migrated env file without changing its admin token or bind address.
tmp_env=$(mktemp "$state_dir/.server.env.XXXXXX")
awk -v key="$key_path" '
  BEGIN { key_seen = 0 }
  /^LICENSE_PRIVATE_KEY_FILE=/ { print "LICENSE_PRIVATE_KEY_FILE=" key; key_seen = 1; next }
  { print }
  END {
    if (!key_seen) print "LICENSE_PRIVATE_KEY_FILE=" key
  }
' "$env_path" > "$tmp_env"
chmod 600 "$tmp_env"
mv "$tmp_env" "$env_path"

admin_token=$(awk -F= '$1 == "ADMIN_TOKEN" { print substr($0, index($0, "=") + 1); exit }' "$env_path")
case "$admin_token" in
  replace-with-*|YOUR_*|your-*)
    printf '%s\n' "请先将 ADMIN_TOKEN 换成随机值：$env_path" >&2
    exit 1
    ;;
esac
if [ "${#admin_token}" -lt 32 ]; then
  printf '%s\n' "ADMIN_TOKEN 必须至少 32 个字符：$env_path" >&2
  exit 1
fi

chmod 400 "$key_path"
if [ "$(id -u)" -eq 0 ]; then
  chown 1000:1000 "$key_path"
fi

compose() {
  docker compose --project-directory "$project_dir" --env-file "$env_path" -f "$project_dir/compose.yml" "$@"
}

action=${1:-up}
if [ "$#" -gt 0 ]; then shift; fi
case "$action" in
  up)
    compose up -d --build "$@"
    compose ps
    ;;
  ps|logs|restart|stop)
    compose "$action" "$@"
    ;;
  *)
    printf '%s\n' "用法：sh deploy.sh [up|ps|logs|restart|stop] [参数...]" >&2
    exit 2
    ;;
esac
