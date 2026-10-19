#!/usr/bin/env sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
default_project_name=${project_dir##*/}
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
COMPOSE_PROJECT_NAME=$default_project_name
EOF
fi

# Keep a configured admin token; replace missing/example values automatically.
admin_token=$(awk -F= '$1 == "ADMIN_TOKEN" { print substr($0, index($0, "=") + 1); exit }' "$env_path")
case "$admin_token" in
  replace-with-*|YOUR_*|your-*) admin_token='' ;;
esac
if [ "${#admin_token}" -lt 32 ]; then
  umask 077
  admin_token=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
fi

# Normalize migrated paths and persist the generated token without changing other settings.
tmp_env=$(mktemp "$state_dir/.server.env.XXXXXX")
awk -v key="$key_path" -v project="$default_project_name" -v token="$admin_token" '
  BEGIN { key_seen = 0; project_seen = 0; token_seen = 0 }
  /^ADMIN_TOKEN=/ { print "ADMIN_TOKEN=" token; token_seen = 1; next }
  /^LICENSE_PRIVATE_KEY_FILE=/ { print "LICENSE_PRIVATE_KEY_FILE=" key; key_seen = 1; next }
  /^COMPOSE_PROJECT_NAME=/ { if ($0 == "COMPOSE_PROJECT_NAME=") print "COMPOSE_PROJECT_NAME=" project; else print; project_seen = 1; next }
  { print }
  END {
    if (!token_seen) print "ADMIN_TOKEN=" token
    if (!key_seen) print "LICENSE_PRIVATE_KEY_FILE=" key
    if (!project_seen) print "COMPOSE_PROJECT_NAME=" project
  }
' "$env_path" > "$tmp_env"
chmod 600 "$tmp_env"
mv "$tmp_env" "$env_path"

compose_project=$(awk -F= '$1 == "COMPOSE_PROJECT_NAME" { print substr($0, index($0, "=") + 1); exit }' "$env_path")

chmod 400 "$key_path"
if [ "$(id -u)" -eq 0 ]; then
  chown 1000:1000 "$key_path"
fi

compose() {
  docker compose --project-directory "$project_dir" --env-file "$env_path" -p "$compose_project" -f "$project_dir/compose.yml" "$@"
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
