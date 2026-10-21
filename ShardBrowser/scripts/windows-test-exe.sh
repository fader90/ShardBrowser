#!/usr/bin/env bash

set -Eeuo pipefail

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root_dir"

workflow="windows-test-build.yml"
release_dir="$(dirname "$root_dir")/artifacts/archive/current"
output_dir="${SHARDX_WINDOWS_OUTPUT_DIR:-$release_dir/packages/desktop/windows}"

for command_name in git gh curl unzip python3 shasum tr; do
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

run_id=""
if [[ "${SHARDX_FORCE_BUILD:-0}" != "1" ]]; then
  run_id="$(find_reusable_run)"
fi

if [[ -n "$run_id" ]]; then
  echo "复用当前提交的构建：$run_id"
else
  echo "触发 Windows x64 构建：$repo@$branch"
  gh workflow run "$workflow" --repo "$repo" --ref "$branch"

  for _ in {1..30}; do
    sleep 2
    run_id="$(find_reusable_run)"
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
partial_zip="$zip_path.part"
headers_file="$(mktemp)"
stage_dir="$(mktemp -d)"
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

mv -f "$partial_zip" "$zip_path"
unzip -j "$zip_path" "$exe_name" SHA256SUMS.txt BUILD-PROVENANCE.json -d "$stage_dir" >/dev/null

(
  cd "$stage_dir"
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

# Publish only after verification, retaining the checksums for the other packages.
mv -f "$stage_dir/$exe_name" "$output_dir/$exe_name"
mv -f "$stage_dir/BUILD-PROVENANCE.json" "$output_dir/BUILD-PROVENANCE.json"
python3 - "$output_dir" "$exe_name" <<'PY'
from pathlib import Path
import hashlib
import sys

directory, filename = Path(sys.argv[1]), sys.argv[2]
manifest = directory / 'SHA256SUMS.txt'
entries = {}
if manifest.exists():
    for line in manifest.read_text().splitlines():
        if line.strip():
            digest, name = line.split('  ', 1)
            entries[name] = digest
entries[filename] = hashlib.sha256((directory / filename).read_bytes()).hexdigest()
entries['BUILD-PROVENANCE.json'] = hashlib.sha256((directory / 'BUILD-PROVENANCE.json').read_bytes()).hexdigest()
temporary = directory / 'SHA256SUMS.txt.part'
temporary.write_text(''.join(f'{digest}  {name}\n' for name, digest in sorted(entries.items())))
temporary.replace(manifest)
PY

echo
echo "Windows EXE 已就绪：$output_dir/$exe_name"
ls -lh "$output_dir/$exe_name"
