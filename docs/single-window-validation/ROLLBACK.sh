#!/bin/sh
set -eu
record_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
target_dir=${1:-$(dirname "$record_dir")}
test -d "$target_dir"
cp "$record_dir/baseline/single-window-demo.html" "$target_dir/single-window-demo.html"
cp "$record_dir/baseline/single-window-workspace-proposal.md" "$target_dir/single-window-workspace-proposal.md"
python3 - "$record_dir/baseline" "$target_dir" <<'PY'
import hashlib, pathlib, sys
base,target=map(pathlib.Path,sys.argv[1:])
for name in ('single-window-demo.html','single-window-workspace-proposal.md'):
    assert (base/name).read_bytes()==(target/name).read_bytes(), name
print('ROLLBACK PASS: original HTML and proposal restored byte-for-byte')
print('SHA256 '+hashlib.sha256((target/'single-window-demo.html').read_bytes()).hexdigest())
PY
