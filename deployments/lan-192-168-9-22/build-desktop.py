from pathlib import Path
import hashlib
import json
import os
import re
import shutil
import subprocess
import time
import zipfile

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / "ShardBrowser"
ARCHIVE = ROOT / "artifacts/branches/192.168.9.22/archive"
EVIDENCE = ARCHIVE / "verification"
ZIP = ARCHIVE / "packages/extension/niuniu-extension-1.7.93.2-lan-192.168.9.22.zip"
ZIP_SHA256 = ZIP.with_suffix(".zip.sha256").read_text().split()[0]
VERSION = "2.1.37"
PLUGIN_VERSION = "1.7.93.2"
OUTPUT_TAG = f"{VERSION}-plugin-{PLUGIN_VERSION}"
WINDOWS_OUT = ARCHIVE / "packages/desktop/windows"
MACOS_OUT = ARCHIVE / "packages/desktop/macos"
NODE_RUNTIME = Path.home() / ".nvm/versions/node/v20.19.5/bin"
RESOURCE_PATHS = [
    Path("src-tauri/browser-extension/shardx-web-assistant"),
    Path("src-tauri/resources/sing-box"),
]


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def tree_hashes(path):
    return {
        str(file.relative_to(path)): sha256(file.read_bytes())
        for file in sorted(path.rglob("*"))
        if file.is_file()
    }


def restore_tree(backup, destination):
    subprocess.run(
        ["rsync", "-a", "--delete", f"{backup}/", f"{destination}/"],
        check=True,
    )


def main():
    assert sha256(ZIP.read_bytes()) == ZIP_SHA256, "Formal extension ZIP SHA-256 changed"
    assert not WINDOWS_OUT.exists(), f"Refusing to overwrite {WINDOWS_OUT}"
    assert not MACOS_OUT.exists(), f"Refusing to overwrite {MACOS_OUT}"
    assert (APP / "package.json").exists()
    assert json.loads((APP / "package.json").read_text())["version"] == VERSION
    assert json.loads((APP / "package-lock.json").read_text())["version"] == VERSION
    assert json.loads((APP / "package-lock.json").read_text())["packages"][""]["version"] == VERSION
    assert f'version = "{VERSION}"' in (APP / "src-tauri/Cargo.toml").read_text()
    lock_text = (APP / "src-tauri/Cargo.lock").read_text()
    lock_package = lock_text.split('name = "niuniu"', 1)[1].split("\n\n", 1)[0]
    assert f'version = "{VERSION}"' in lock_package
    assert json.loads((APP / "src-tauri/tauri.conf.json").read_text())["version"] == VERSION

    input_dir = EVIDENCE / "input/niuniu-extension"
    if input_dir.exists():
        raise FileExistsError(input_dir)
    input_dir.mkdir(parents=True)
    with zipfile.ZipFile(ZIP) as archive:
        assert archive.testzip() is None, "Extension ZIP CRC check failed"
        for name in archive.namelist():
            if name.endswith("/"):
                continue
            if not name.startswith("niuniu-extension/"):
                raise ValueError(f"Unexpected extension ZIP root: {name}")
            relative = Path(name).relative_to("niuniu-extension")
            if relative.is_absolute() or ".." in relative.parts:
                raise ValueError(f"Unsafe extension ZIP path: {name}")
            target = input_dir / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.read(name))
    manifest = json.loads((input_dir / "manifest.json").read_text())
    assert manifest["version"] == PLUGIN_VERSION, manifest["version"]
    for filename, constant in (("background.js", "BACKGROUND_VERSION"), ("content.js", "ASSISTANT_VERSION")):
        source = (input_dir / filename).read_text()
        match = re.search(rf'{constant}\s*=\s*"([^"]+)"', source)
        assert match and match.group(1) == PLUGIN_VERSION, f"{filename} version constant mismatch"
    for script in [manifest["background"]["service_worker"]] + [
        name for entry in manifest.get("content_scripts", []) for name in entry.get("js", []) + entry.get("css", [])
    ]:
        assert (input_dir / script).is_file(), f"Manifest file missing: {script}"

    ext_source = APP / RESOURCE_PATHS[0]
    engine_source = APP / RESOURCE_PATHS[1]
    backups = {}
    original_hashes = {}
    for relative in RESOURCE_PATHS:
        source = APP / relative
        backup = EVIDENCE / "build-input-backup" / relative
        if backup.exists():
            raise FileExistsError(backup)
        backup.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(source, backup)
        backups[relative] = backup
        original_hashes[str(relative)] = tree_hashes(source)

    build_inputs = {
        "extension_zip": str(ZIP),
        "extension_zip_sha256": sha256(ZIP.read_bytes()),
        "extension_source_relative": os.path.relpath(input_dir, APP),
        "node_runtime": str(NODE_RUNTIME),
        "original_extension_version": json.loads((backups[RESOURCE_PATHS[0]] / "manifest.json").read_text())["version"],
        "original_resource_hashes": original_hashes,
    }
    (EVIDENCE / "build-inputs.json").write_text(json.dumps(build_inputs, indent=2) + "\n")

    windows_provenance = ROOT / "artifacts/archive/current/packages/desktop/windows/2.1.35-plugin-1.7.93/BUILD-PROVENANCE.json"
    expected_windows_engine = json.loads(windows_provenance.read_text())["proxy_engine_files"]
    cached_engine = APP / "src-tauri/target/x86_64-pc-windows-gnu/release/resources/sing-box"
    assert tree_hashes(cached_engine) == expected_windows_engine, "Windows sing-box cache provenance mismatch"

    env = os.environ.copy()
    env["PATH"] = f"{NODE_RUNTIME}:{env.get('PATH', '')}"
    env["SHARDX_EXTENSION_SOURCE"] = os.path.relpath(input_dir, APP)
    env["SHARDX_WINDOWS_OUTPUT_DIR"] = str(WINDOWS_OUT)
    env["SHARDX_MACOS_OUTPUT_DIR"] = str(MACOS_OUT)
    env["NIUNIU_BUILD_TARGET"] = "aarch64-apple-darwin"
    EVIDENCE.joinpath("logs").mkdir(parents=True, exist_ok=True)
    results = []

    def run(command, log_name):
        started = time.monotonic()
        log = EVIDENCE / "logs" / log_name
        with log.open("w") as output:
            process = subprocess.run(command, cwd=APP, env=env, stdout=output, stderr=subprocess.STDOUT)
        entry = {
            "command": " ".join(command),
            "exit": process.returncode,
            "seconds": round(time.monotonic() - started, 2),
            "log": str(log),
        }
        results.append(entry)
        (EVIDENCE / "timings.json").write_text(json.dumps(results, indent=2) + "\n")
        print(json.dumps(entry), flush=True)
        if process.returncode:
            print("\n".join(log.read_text(errors="replace").splitlines()[-80:]), flush=True)
            process.check_returncode()
        print("\n".join(log.read_text(errors="replace").splitlines()[-12:]), flush=True)

    try:
        restore_tree(cached_engine, engine_source)
        assert tree_hashes(engine_source) == expected_windows_engine
        run(["npm", "run", "package:win"], "windows-build.log")
        restore_tree(backups[RESOURCE_PATHS[1]], engine_source)
        assert tree_hashes(engine_source) == original_hashes[str(RESOURCE_PATHS[1])]
        run(["npm", "run", "package:dmg"], "macos-build.log")
        mac_binary = APP / "src-tauri/target/aarch64-apple-darwin/release/bundle/macos/niuniu.app/Contents/MacOS/niuniu"
        mac_provenance = MACOS_OUT / f"BUILD-PROVENANCE-{VERSION}.json"
        run(["node", "scripts/build-provenance.mjs", str(mac_binary), str(mac_provenance)], "macos-provenance.log")
        mac_provenance.with_name(mac_provenance.name + ".sha256").write_text(
            f"{sha256(mac_provenance.read_bytes())}  {mac_provenance.name}\n"
        )
    finally:
        for relative in RESOURCE_PATHS:
            restore_tree(backups[relative], APP / relative)
            assert tree_hashes(APP / relative) == original_hashes[str(relative)], f"Failed to restore {relative}"
        assert json.loads((ext_source / "manifest.json").read_text())["version"] == build_inputs["original_extension_version"]
        print("Restored development extension and macOS proxy engine to their original hashes.", flush=True)

    print(f"Build complete: {WINDOWS_OUT} and {MACOS_OUT}", flush=True)


if __name__ == "__main__":
    main()
