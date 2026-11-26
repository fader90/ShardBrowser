#!/bin/sh
set -eu
record_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
target_dir=${1:-$(dirname "$record_dir")}
test -d "$target_dir"
python3 - "$record_dir" "$target_dir" <<'PY'
import hashlib
import json
import pathlib
import shutil
import sys

record, target = map(pathlib.Path, sys.argv[1:])
manifest = json.loads((record / 'baseline-hashes.json').read_text())
for name, digest in manifest.items():
    relative = pathlib.Path(name)
    assert not relative.is_absolute() and '..' not in relative.parts
    source = record / 'baseline' / relative
    assert hashlib.sha256(source.read_bytes()).hexdigest() == digest, name
for name, digest in manifest.items():
    destination = target / name
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(record / 'baseline' / name, destination)
    assert hashlib.sha256(destination.read_bytes()).hexdigest() == digest, name
print('ROLLBACK PASS: 7 previous-version files restored byte-for-byte')
print('SHA256 ' + hashlib.sha256((target / 'single-window-demo.html').read_bytes()).hexdigest())
PY
