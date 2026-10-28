#!/usr/bin/env bash

set -Eeuo pipefail
shopt -s nullglob

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root_dir"

workflow="windows-test-build.yml"
release_dir="$(dirname "$root_dir")/artifacts/archive/current"
output_dir="${SHARDX_WINDOWS_OUTPUT_DIR:-$release_dir/packages/desktop/windows}"

for command_name in git gh curl unzip zip python3 shasum tr; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "缺少命令：$command_name" >&2
    exit 1
  fi
done

version="$(python3 -c 'import json; print(json.load(open("package.json"))["version"])')"
artifact_name="niuniu-$version-windows-x64"
exe_name="$artifact_name.exe"

origin_url="$(git remote get-url origin)"
repo="${SHARDX_REPO:-$(gh repo view "$origin_url" --json nameWithOwner --jq .nameWithOwner)}"
branch="${SHARDX_BRANCH:-$(git branch --show-current)}"
cache_branch="${SHARDX_CACHE_BRANCH:-codex/package-niuniu-2.0.4-1724}"
head_sha="$(git rev-parse HEAD)"

# A remote runner builds the pushed commit, so reject unsaved source changes.
if ! git diff --quiet HEAD -- . ':!.serena'; then
  echo "本地仍有未提交的源码修改，远程构建不会包含这些修改。请先提交并推送。" >&2
  exit 1
fi

if [[ -z "$branch" ]]; then
  echo "当前处于 detached HEAD，请通过 SHARDX_BRANCH 指定远程分支。" >&2
  exit 1
fi

remote_sha="$(git ls-remote origin "refs/heads/$branch" | awk '{print $1}')"
if [[ "$remote_sha" != "$head_sha" ]]; then
  echo "远程分支 origin/$branch 尚未包含当前提交 $head_sha，请先提交并推送。" >&2
  exit 1
fi

cache_branch_sha="$(git ls-remote origin "refs/heads/$cache_branch" | awk '{print $1}')"
if [[ -z "$cache_branch_sha" ]]; then
  echo "固定 Windows 缓存分支 origin/$cache_branch 不存在。" >&2
  exit 1
fi

find_reusable_run() {
  gh run list \
    --repo "$repo" \
    --workflow "$workflow" \
    --branch "$branch" \
    --commit "$head_sha" \
    --limit 10 \
    --json databaseId,status,conclusion,headSha \
    --jq '[.[] | select(.headSha == "'"$head_sha"'") | select(.status != "completed" or .conclusion == "success")][0].databaseId // empty'
}

find_cache_branch_run() {
  gh run list \
    --repo "$repo" \
    --workflow "$workflow" \
    --branch "$cache_branch" \
    --event workflow_dispatch \
    --limit 30 \
    --json databaseId,status,conclusion,displayTitle |
    python3 -c '
import json
import sys

expected = f"Windows x64 {sys.argv[1]}"
for run in json.load(sys.stdin):
    if run.get("displayTitle") != expected:
        continue
    if run.get("status") != "completed" or run.get("conclusion") == "success":
        print(run["databaseId"])
        break
' "$head_sha"
}

run_id=""
if [[ "${SHARDX_FORCE_BUILD:-0}" != "1" ]]; then
  run_id="$(find_reusable_run)"
  if [[ -z "$run_id" ]]; then
    run_id="$(find_cache_branch_run)"
  fi
fi

if [[ -n "$run_id" ]]; then
  echo "复用当前提交的构建：$run_id"
else
  previous_cache_run_id="$(find_cache_branch_run)"
  echo "触发 Windows x64 构建：缓存分支 $repo@${cache_branch}，源码提交 $head_sha"
  gh workflow run "$workflow" --repo "$repo" --ref "$cache_branch" \
    -f "source_branch=$branch" \
    -f "source_sha=$head_sha"

  for _ in {1..30}; do
    sleep 2
    run_id="$(find_cache_branch_run)"
    if [[ -n "$run_id" && "$run_id" == "$previous_cache_run_id" ]]; then
      run_id=""
    fi
    [[ -n "$run_id" ]] && break
  done

  if [[ -z "$run_id" ]]; then
    echo "触发成功，但未能定位对应的 Actions 运行。" >&2
    exit 1
  fi
fi

echo "构建运行：https://github.com/$repo/actions/runs/$run_id"
echo "等待 EXE 产物可下载……"
wait_for_checks="${SHARDX_WAIT_FOR_CHECKS:-0}"
if [[ "$wait_for_checks" != "0" && "$wait_for_checks" != "1" ]]; then
  echo "SHARDX_WAIT_FOR_CHECKS 只能是 0 或 1。" >&2
  exit 1
fi

artifact_id=""
while [[ -z "$artifact_id" ]]; do
  artifact_id="$(gh api "repos/$repo/actions/runs/$run_id/artifacts" \
    --jq '.artifacts[] | select(.name == "'"$artifact_name"'") | .id' | head -n 1)"
  [[ -n "$artifact_id" ]] && break

  run_state="$(gh run view "$run_id" --repo "$repo" --json status,conclusion \
    --jq '.status + "\t" + (.conclusion // "")')"
  if [[ "$run_state" == completed$'\t'* ]]; then
    conclusion="${run_state#*$'\t'}"
    echo "构建已结束但没有产物，结果：$conclusion" >&2
    exit 1
  fi
  sleep 10
done

mkdir -p "$output_dir"
zip_path="$output_dir/$artifact_name.zip"
headers_file="$(mktemp)"
stage_dir="$(mktemp -d)"
payload_dir="$stage_dir/package"
partial_zip="$stage_dir/artifact.zip.part"
trap 'rm -f "$headers_file"; rm -rf "$stage_dir"' EXIT

token="$(gh auth token)"
curl -fsS -D "$headers_file" -o /dev/null \
  -H "Authorization: Bearer $token" \
  -H "Accept: application/vnd.github+json" \
  "https://api.github.com/repos/$repo/actions/artifacts/$artifact_id/zip"

location="$(awk 'tolower($0) ~ /^location:/ {
  sub(/\r$/, ""); sub(/^[^:]*:[[:space:]]*/, ""); print; exit
}' "$headers_file")"
if [[ -z "$location" ]]; then
  echo "GitHub 未返回 Artifact 下载地址。" >&2
  exit 1
fi

artifact_host="$(python3 -c 'import sys, urllib.parse; print(urllib.parse.urlparse(sys.argv[1]).hostname)' "$location")"
dns_json="$(curl -fsS --retry 3 \
  "https://dns.google/resolve?name=$artifact_host&type=A" || true)"
real_ips="$(printf '%s' "$dns_json" | python3 -c '
import json
import sys

raw = sys.stdin.read()
if raw:
    for answer in json.loads(raw).get("Answer", []):
        if answer.get("type") == 1:
            print(answer["data"])
' || true)"

rm -f "$partial_zip"
downloaded=0
for ip in $real_ips; do
  echo "通过 Azure 节点 $ip 下载产物……"
  if curl --resolve "$artifact_host:443:$ip" --http1.1 -fL \
      --connect-timeout 20 --retry 2 --retry-all-errors \
      --continue-at - --output "$partial_zip" "$location"; then
    downloaded=1
    break
  fi
done

if [[ "$downloaded" != "1" ]]; then
  echo "真实 IP 直连不可用，尝试系统网络……"
  curl --http1.1 -fL \
    --connect-timeout 20 --retry 8 --retry-all-errors \
    --continue-at - --output "$partial_zip" "$location"
fi

mkdir -p "$payload_dir"
unzip -j "$partial_zip" -d "$payload_dir" >/dev/null
[[ -f "$payload_dir/$exe_name" ]] || {
  echo "Windows artifact is missing $exe_name" >&2
  exit 1
}
[[ -f "$payload_dir/msvcp140.dll" && -f "$payload_dir/vcruntime140.dll" ]] || {
  echo "Windows artifact is missing app-local MSVC runtime DLLs (msvcp140.dll / vcruntime140.dll)." >&2
  exit 1
}
[[ -f "$payload_dir/WebView2Loader.dll" ]] || {
  echo "Windows artifact is missing WebView2Loader.dll." >&2
  exit 1
}
package_sidecars=()
for file in "$payload_dir"/*.dll "$payload_dir"/*.manifest; do
  package_sidecars+=("$(basename "$file")")
done
[[ -f "$payload_dir/SHA256SUMS.txt" && -f "$payload_dir/BUILD-PROVENANCE.json" ]] || {
  echo "Windows artifact is missing its checksum or build provenance manifest." >&2
  exit 1
}

(
  cd "$payload_dir"
  # Older artifacts used Windows CRLF; normalize while checking so they remain
  # downloadable after the workflow starts emitting portable LF manifests.
  tr -d '\r' < SHA256SUMS.txt | shasum -a 256 -c -
)

if [[ "$wait_for_checks" == "1" ]]; then
  echo "EXE 校验通过；等待 Actions 回归测试和编译缓存保存完成……"
  gh run watch "$run_id" --repo "$repo" --exit-status --interval 15
else
  echo "EXE 校验通过；Actions 后置回归测试仍在后台运行："
  echo "https://github.com/$repo/actions/runs/$run_id"
fi

# Require checksums for every executable/runtime file before adding provenance.
python3 - "$payload_dir" "$exe_name" <<'PY'
from pathlib import Path
import hashlib
import json
import sys

directory, filename = Path(sys.argv[1]), sys.argv[2]
manifest = directory / 'SHA256SUMS.txt'
entries = {}
if manifest.exists():
    for line in manifest.read_text().splitlines():
        if line.strip():
            digest, name = line.split('  ', 1)
            entries[name] = digest
provenance = json.loads((directory / 'BUILD-PROVENANCE.json').read_text())
runtime = provenance.get('vc_runtime_files', {})
for file in directory.iterdir():
    if file.name != filename and file.suffix.lower() not in ('.dll', '.manifest'):
        continue
    digest = hashlib.sha256(file.read_bytes()).hexdigest()
    if entries.get(file.name) != digest:
        raise SystemExit(f'Missing or incorrect package checksum for {file.name}')
    if file.name in runtime and runtime.get(file.name) != digest:
        raise SystemExit(f'Missing or incorrect runtime provenance for {file.name}')
    if file.suffix.lower() in ('.dll', '.manifest') and file.name not in runtime and file.name != 'WebView2Loader.dll':
        raise SystemExit(f'Untracked package runtime dependency {file.name}')
entries['BUILD-PROVENANCE.json'] = hashlib.sha256((directory / 'BUILD-PROVENANCE.json').read_bytes()).hexdigest()
temporary = directory / 'SHA256SUMS.txt.part'
temporary.write_text(''.join(f'{digest}  {name}\n' for name, digest in sorted(entries.items())))
temporary.replace(manifest)
PY

package_zip="$stage_dir/$artifact_name.zip"
(
  cd "$payload_dir"
  zip -q -X "$package_zip" \
    "$exe_name" \
    "${package_sidecars[@]}" \
    SHA256SUMS.txt \
    BUILD-PROVENANCE.json
)

# Publish only after validation and ZIP creation succeed.
for file in "$payload_dir"/*; do
  mv -f "$file" "$output_dir/$(basename "$file")"
done
mv -f "$package_zip" "$zip_path"
(
  cd "$output_dir"
  shasum -a 256 "$exe_name" > "$exe_name.sha256"
  shasum -a 256 "$(basename "$zip_path")" > "$(basename "$zip_path").sha256"
)

echo
echo "Windows 便携安装包已就绪：$zip_path"
echo "EXE 与 MSVC 运行库已放在同一目录：$output_dir"
ls -lh "$output_dir/$exe_name" "$output_dir/msvcp140.dll" "$output_dir/vcruntime140.dll" "$zip_path"
