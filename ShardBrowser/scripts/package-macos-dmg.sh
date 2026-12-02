#!/usr/bin/env bash

set -Eeuo pipefail

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo_dir="$(cd "$root_dir/.." && pwd)"
cd "$root_dir"

if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "arm64" ]]; then
  echo "DMG 打包入口要求 Apple Silicon macOS。" >&2
  exit 1
fi
for command_name in node npm npx hdiutil ditto shasum; do
  command -v "$command_name" >/dev/null 2>&1 || { echo "缺少命令：$command_name" >&2; exit 1; }
done

if [[ -z "${SHARDX_NATIVE_ENGINE_LOCK:-}" ]]; then
  default_engine_lock="$repo_dir/artifacts/current/native-engine-input/ENGINE-LOCK.json"
  SHARDX_NATIVE_ENGINE_LOCK="$default_engine_lock"
  export SHARDX_NATIVE_ENGINE_LOCK
fi
[[ -f "$SHARDX_NATIVE_ENGINE_LOCK" ]] || { echo "正式包缺少固定内核文件锁：$SHARDX_NATIVE_ENGINE_LOCK" >&2; exit 1; }
SHARDX_NATIVE_ENGINE_LOCK="$(cd "$(dirname "$SHARDX_NATIVE_ENGINE_LOCK")" && pwd)/$(basename "$SHARDX_NATIVE_ENGINE_LOCK")"
export SHARDX_NATIVE_ENGINE_LOCK

target="aarch64-apple-darwin"
target_dir="$(node scripts/shared-build-cache.mjs --ensure --print-target)"
export CARGO_TARGET_DIR="$target_dir"
version="$(node -p 'JSON.parse(require("node:fs").readFileSync("package.json", "utf8")).version')"
app_name="$(node -p 'JSON.parse(require("node:fs").readFileSync("src-tauri/tauri.conf.json", "utf8")).productName + ".app"')"
target_dir="${CARGO_TARGET_DIR:-$root_dir/src-tauri/target}"
[[ "$target_dir" = /* ]] || target_dir="$root_dir/$target_dir"
app_path="$target_dir/$target/release/bundle/macos/$app_name"
output_dir="${SHARDX_MACOS_OUTPUT_DIR:-$repo_dir/artifacts/current/packages/macos/$version}"
mkdir -p "$output_dir"
output_dir="$(cd "$output_dir" && pwd)"
dmg_name="${SHARDX_PACKAGE_PREFIX:-Niu-MouMou}_${version}_macOS-arm64.dmg"
stage="$(mktemp -d "${TMPDIR:-/tmp}/niuniu-dmg-stage.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

npx tauri build --target "$target" --bundles app
[[ -d "$app_path" ]] || { echo "Tauri app bundle missing: $app_path" >&2; exit 1; }
ditto "$app_path" "$stage/$app_name"
node scripts/bundle-native-engine.mjs "$SHARDX_NATIVE_ENGINE_LOCK" "$stage/$app_name/Contents/Resources"
node scripts/verify-macos-release.mjs "$stage/$app_name" "$version"
# Preserve the locked engine's existing signatures and byte hashes.
codesign --force --sign - "$stage/$app_name"
codesign --verify --deep --strict "$stage/$app_name"
hdiutil create -srcfolder "$stage" -volname "${app_name%.app} $version" -fs HFS+ \
  -format UDZO -imagekey zlib-level=9 -ov "$output_dir/$dmg_name"
hdiutil verify "$output_dir/$dmg_name"
(cd "$output_dir" && shasum -a 256 "$dmg_name" > "$dmg_name.sha256")

echo "macOS DMG ready: $output_dir/$dmg_name"
ls -lh "$output_dir/$dmg_name" "$output_dir/$dmg_name.sha256"
