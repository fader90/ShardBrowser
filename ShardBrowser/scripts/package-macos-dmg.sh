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

target="aarch64-apple-darwin"
target_dir="$(node scripts/shared-build-cache.mjs --ensure --print-target)"
export CARGO_TARGET_DIR="$target_dir"
version="$(node -p 'JSON.parse(require("node:fs").readFileSync("package.json", "utf8")).version')"
app_name="$(node -p 'JSON.parse(require("node:fs").readFileSync("src-tauri/tauri.conf.json", "utf8")).productName + ".app"')"
target_dir="${CARGO_TARGET_DIR:-$root_dir/src-tauri/target}"
[[ "$target_dir" = /* ]] || target_dir="$root_dir/$target_dir"
app_path="$target_dir/$target/release/bundle/macos/$app_name"
output_dir="${SHARDX_MACOS_OUTPUT_DIR:-$repo_dir/artifacts/archive/current/packages/desktop/macos}"
mkdir -p "$output_dir"
output_dir="$(cd "$output_dir" && pwd)"
dmg_name="${SHARDX_PACKAGE_PREFIX:-niuniu}_${version}_aarch64.dmg"
stage="$(mktemp -d "${TMPDIR:-/tmp}/niuniu-dmg-stage.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

npx tauri build --target "$target" --bundles app
[[ -d "$app_path" ]] || { echo "Tauri app bundle missing: $app_path" >&2; exit 1; }
ditto "$app_path" "$stage/$app_name"
if [[ -n "${SHARDX_NATIVE_ENGINE_LOCK:-}" ]]; then
  node -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],JSON.stringify({engineLock:fs.realpathSync(process.env.SHARDX_NATIVE_ENGINE_LOCK),enableNativeHost:true},null,2)+"\n")' \
    "$stage/$app_name/Contents/Resources/native-host-preview.json"
  codesign --force --deep --sign - "$stage/$app_name"
  ditto "$stage/$app_name" "$output_dir/$app_name"
fi
hdiutil create -srcfolder "$stage" -volname "niuniu $version" -fs HFS+ \
  -format UDZO -imagekey zlib-level=9 -ov "$output_dir/$dmg_name"
hdiutil verify "$output_dir/$dmg_name"
(cd "$output_dir" && shasum -a 256 "$dmg_name" > "$dmg_name.sha256")

echo "macOS DMG ready: $output_dir/$dmg_name"
ls -lh "$output_dir/$dmg_name" "$output_dir/$dmg_name.sha256"
