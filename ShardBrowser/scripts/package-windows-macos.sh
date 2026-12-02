#!/usr/bin/env bash

set -Eeuo pipefail

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo_dir="$(cd "$root_dir/.." && pwd)"
export PATH="$HOME/.cargo/bin:$PATH"
cd "$root_dir"

if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "arm64" ]]; then
  echo "此入口固定用于 Apple Silicon Mac 本地交叉构建 Windows x64；Windows 原生构建请使用 npm run package:win:local。" >&2
  exit 1
fi

for command_name in node npm npx cargo cargo-zigbuild rustup zig x86_64-w64-mingw32-gcc x86_64-w64-mingw32-windres nasm zip unzip shasum file; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "缺少命令：$command_name" >&2
    exit 1
  fi
done

target="x86_64-pc-windows-gnu"
target_dir="$(node scripts/shared-build-cache.mjs --ensure --print-target)"
export CARGO_TARGET_DIR="$target_dir"
version="$(node -p 'JSON.parse(require("node:fs").readFileSync("package.json", "utf8")).version')"
artifact="${SHARDX_PACKAGE_PREFIX:-niuniu}-$version-windows-x64"
exe_name="$artifact.exe"
output_dir="${SHARDX_WINDOWS_OUTPUT_DIR:-$repo_dir/artifacts/current/packages/windows/$version}"
output_dir="$(mkdir -p "$output_dir" && cd "$output_dir" && pwd)"
target_dir="${CARGO_TARGET_DIR:-$root_dir/src-tauri/target}"
[[ "$target_dir" = /* ]] || target_dir="$root_dir/$target_dir"
release_dir="$target_dir/$target/release"
binary="$release_dir/niuniu.exe"
loader="$release_dir/WebView2Loader.dll"
stage="$(mktemp -d "${TMPDIR:-/tmp}/niuniu-win-package.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

rustup target list --installed | rg -qx "$target" || rustup target add "$target"
export NIUNIU_PROXY_ENGINE_PLATFORM=windows
export NIUNIU_PROXY_ENGINE_ARCH=amd64
export NIUNIU_BUILD_TARGET="$target"
# Bindgen also needs the target C headers. Zig links the final binary, while
# BoringSSL's build script otherwise asks host libclang for Windows stdlib.h.
mingw_sysroot="$(x86_64-w64-mingw32-gcc -print-sysroot)"
export BINDGEN_EXTRA_CLANG_ARGS_x86_64_pc_windows_gnu="--sysroot=$mingw_sysroot -isystem $mingw_sysroot/x86_64-w64-mingw32/include ${BINDGEN_EXTRA_CLANG_ARGS_x86_64_pc_windows_gnu:-}"
npx tauri build --runner cargo-zigbuild --target "$target" --no-bundle

[[ -f "$binary" ]] || { echo "构建产物缺失：$binary" >&2; exit 1; }
[[ -f "$loader" ]] || {
  loader="$(find "$HOME/.cargo/registry/src" -type f -path '*/webview2-com-sys-*/x64/WebView2Loader.dll' -print | sort -V | tail -n 1)"
  [[ -n "$loader" && -f "$loader" ]] || { echo "缺少 x64 WebView2Loader.dll" >&2; exit 1; }
}

cp "$binary" "$stage/$exe_name"
cp "$loader" "$stage/WebView2Loader.dll"
if [[ -n "${SHARDX_NATIVE_ENGINE_LOCK:-}" ]]; then
  node scripts/bundle-native-engine.mjs "$SHARDX_NATIVE_ENGINE_LOCK" "$stage"
fi
file "$stage/$exe_name" | rg -q 'PE32\+ executable.*x86-64' || {
  echo "Windows EXE 架构检查失败：$(file "$stage/$exe_name")" >&2
  exit 1
}
file "$stage/WebView2Loader.dll" | rg -q 'PE32\+ executable \(DLL\).*x86-64' || {
  echo "WebView2Loader.dll 架构检查失败：$(file "$stage/WebView2Loader.dll")" >&2
  exit 1
}

node scripts/build-provenance.mjs "$stage/$exe_name" "$stage/BUILD-PROVENANCE.json"
(cd "$stage" && find . -type f ! -name SHA256SUMS.txt -print0 | sort -z | xargs -0 shasum -a 256 > SHA256SUMS.txt)
zip_path="$stage/$artifact.zip"
package_files=(BUILD-PROVENANCE.json SHA256SUMS.txt WebView2Loader.dll "$exe_name")
if [[ -d "$stage/native-engine" ]]; then
  package_files+=(native-engine native-host-preview.json)
fi
(cd "$stage" && zip -q -r -X -1 "$zip_path" "${package_files[@]}")
unzip -t "$zip_path" >/dev/null
(cd "$stage" && shasum -a 256 -c SHA256SUMS.txt)

for name in "$exe_name" WebView2Loader.dll BUILD-PROVENANCE.json SHA256SUMS.txt "$artifact.zip"; do
  cp "$stage/$name" "$output_dir/$name"
done
if [[ -d "$stage/native-engine" ]]; then
  # A versioned package directory has one immutable native-engine input.
  test ! -e "$output_dir/native-engine" || { echo "Native engine output already exists: $output_dir/native-engine" >&2; exit 1; }
  cp -R "$stage/native-engine" "$output_dir/native-engine"
  cp "$stage/native-host-preview.json" "$output_dir/native-host-preview.json"
fi
(cd "$output_dir" && shasum -a 256 "$artifact.zip" > "$artifact.zip.sha256" && shasum -a 256 "$exe_name" > "$exe_name.sha256")
echo "Windows x64 local package ready: $output_dir/$artifact.zip"
ls -lh "$output_dir/$exe_name" "$output_dir/$artifact.zip"
