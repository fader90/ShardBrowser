//! Opt-in, immutable engine inputs for native-hosting experiments.
//! A valid file lock proves input integrity, not view-hosting capability.

use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

pub const ENVIRONMENT_KEY: &str = "NIUNIU_ENGINE_LOCK";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum Entry {
    File { size: u64, sha256: String },
    Symlink { target: String },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Lock {
    schema_version: u32,
    platform: String,
    arch: String,
    chromium_version: String,
    engine_build: String,
    engine_root: String,
    executable: String,
    files: BTreeMap<String, Entry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct VerifiedEngine {
    pub lock_path: PathBuf,
    pub lock_sha256: String,
    pub engine_root: PathBuf,
    pub binary_path: PathBuf,
    pub chromium_version: String,
    pub engine_build: String,
    pub binary_sha256: String,
    pub locked_files: usize,
}

pub fn configured() -> bool {
    std::env::var_os(ENVIRONMENT_KEY).is_some()
}

pub fn ensure_updates_allowed() -> Result<()> {
    ensure!(
        !configured(),
        "实验内核已锁定：禁用运行时安装、更新和自动指纹迁移；请显式准备新的独立实验目录"
    );
    Ok(())
}

pub fn load_configured() -> Result<Option<VerifiedEngine>> {
    std::env::var_os(ENVIRONMENT_KEY)
        .map(|path| {
            verify(
                &PathBuf::from(path),
                std::env::consts::OS,
                std::env::consts::ARCH,
            )
        })
        .transpose()
        .context("experimental engine lock rejected; no fallback engine will be used")
}

fn relative_path(value: &str) -> Result<&Path> {
    // The descriptor is portable: reject Windows separators on Unix too.
    ensure!(
        !value.is_empty() && !value.contains(['\\', ':']),
        "invalid relative engine path"
    );
    let path = Path::new(value);
    ensure!(
        path.components()
            .all(|part| matches!(part, Component::Normal(_))),
        "engine path must be relative without traversal"
    );
    Ok(path)
}

// Revalidate the entire inventory every time; reuse only the digest of the
// same unchanged inode. ctime catches in-place writes even if mtime is restored.
// Non-Unix platforms retain full hashing until equivalent change metadata exists.
#[cfg(unix)]
#[derive(Clone, PartialEq, Eq)]
struct FileIdentity { device: u64, inode: u64, size: u64, mode: u32, mtime: (i64, i64), ctime: (i64, i64) }
#[cfg(unix)]
fn file_identity(metadata: &fs::Metadata) -> FileIdentity {
    use std::os::unix::fs::MetadataExt;
    FileIdentity { device: metadata.dev(), inode: metadata.ino(), size: metadata.len(), mode: metadata.mode(),
        mtime: (metadata.mtime(), metadata.mtime_nsec()), ctime: (metadata.ctime(), metadata.ctime_nsec()) }
}
#[cfg(unix)]
fn digest_cache() -> &'static std::sync::Mutex<std::collections::HashMap<PathBuf, (FileIdentity, String)>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<PathBuf, (FileIdentity, String)>>> = std::sync::OnceLock::new();
    CACHE.get_or_init(Default::default)
}

fn file_hash(path: &Path) -> Result<String> {
    let mut file = fs::File::open(path)?;
    #[cfg(unix)]
    let identity = file_identity(&file.metadata()?);
    #[cfg(unix)]
    if let Some((known, digest)) = digest_cache().lock().unwrap_or_else(|e| e.into_inner()).get(path) {
        if known == &identity { return Ok(digest.clone()); }
    }
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    let digest = format!("{:x}", hash.finalize());
    #[cfg(unix)]
    {
        ensure!(file_identity(&file.metadata()?) == identity && file_identity(&fs::metadata(path)?) == identity,
            "locked engine changed while hashing");
        let mut cache = digest_cache().lock().unwrap_or_else(|e| e.into_inner());
        if cache.len() >= 2048 { cache.clear(); }
        cache.insert(path.into(), (identity, digest.clone()));
    }
    Ok(digest)
}

fn inventory(root: &Path) -> Result<BTreeMap<String, Entry>> {
    fn visit(root: &Path, path: &Path, entries: &mut BTreeMap<String, Entry>) -> Result<()> {
        let metadata = fs::symlink_metadata(path)?;
        let key = path
            .strip_prefix(root)?
            .to_str()
            .context("non-UTF-8 engine path")?
            .replace('\\', "/");
        if metadata.file_type().is_symlink() {
            let target = fs::read_link(path)?;
            ensure!(
                !target.is_absolute(),
                "absolute symbolic link in locked engine: {key}"
            );
            ensure!(
                fs::canonicalize(path)?.starts_with(root),
                "symbolic link escapes locked engine: {key}"
            );
            entries.insert(
                key,
                Entry::Symlink {
                    target: target
                        .to_str()
                        .context("non-UTF-8 engine link")?
                        .replace('\\', "/"),
                },
            );
        } else if metadata.is_dir() {
            for child in fs::read_dir(path)? {
                visit(root, &child?.path(), entries)?;
            }
        } else {
            ensure!(metadata.is_file(), "unsupported locked engine entry: {key}");
            entries.insert(
                key,
                Entry::File {
                    size: metadata.len(),
                    sha256: file_hash(path)?,
                },
            );
        }
        Ok(())
    }
    let mut entries = BTreeMap::new();
    visit(root, root, &mut entries)?;
    Ok(entries)
}

fn verify(lock_path: &Path, platform: &str, arch: &str) -> Result<VerifiedEngine> {
    ensure!(
        lock_path.is_absolute(),
        "NIUNIU_ENGINE_LOCK must be an absolute file path"
    );
    let lock_path = fs::canonicalize(lock_path).context("read engine lock path")?;
    ensure!(
        fs::metadata(&lock_path)?.len() <= 8 * 1024 * 1024,
        "engine lock exceeds 8 MiB"
    );
    let lock_bytes = fs::read(&lock_path)?;
    let lock: Lock = serde_json::from_slice(&lock_bytes).context("parse engine lock")?;
    ensure!(lock.schema_version == 1, "unsupported engine lock schema");
    ensure!(
        lock.platform == platform && lock.arch == arch,
        "engine lock platform/architecture mismatch"
    );
    ensure!(
        lock.chromium_version == crate::runtime::CHROMIUM_VERSION,
        "experimental build must retain the fixed Chromium base version"
    );
    ensure!(
        !lock.engine_build.is_empty()
            && lock.engine_build.len() <= 64
            && lock
                .engine_build
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)),
        "invalid experimental build identity"
    );
    ensure!(!lock.files.is_empty(), "engine lock has no file inventory");
    for name in lock.files.keys() {
        relative_path(name)?;
    }
    let parent = lock_path.parent().context("engine lock has no parent")?;
    let root = fs::canonicalize(parent.join(relative_path(&lock.engine_root)?))?;
    ensure!(
        root != parent && root.starts_with(parent) && root.is_dir(),
        "engine copy escapes lock directory"
    );
    let actual = inventory(&root)?;
    ensure!(
        actual == lock.files,
        "locked engine file inventory/hash mismatch"
    );
    let binary = fs::canonicalize(root.join(relative_path(&lock.executable)?))?;
    ensure!(
        binary.starts_with(&root) && binary.is_file(),
        "executable escapes locked engine"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        ensure!(
            fs::metadata(&binary)?.permissions().mode() & 0o111 != 0,
            "locked binary is not executable"
        );
    }
    Ok(VerifiedEngine {
        lock_sha256: format!("{:x}", Sha256::digest(&lock_bytes)),
        lock_path,
        engine_root: root,
        binary_sha256: file_hash(&binary)?,
        binary_path: binary,
        chromium_version: lock.chromium_version,
        engine_build: lock.engine_build,
        locked_files: actual.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("niuniu-engine-lock-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(root.join("engine")).unwrap();
            fs::write(root.join("engine/browser"), b"test engine input").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(
                    root.join("engine/browser"),
                    fs::Permissions::from_mode(0o755),
                )
                .unwrap();
            }
            let fixture = Self(root);
            fixture.write(json!({
                "schemaVersion": 1, "platform": "macos", "arch": "aarch64",
                "chromiumVersion": crate::runtime::CHROMIUM_VERSION, "engineBuild": "4-hosting-test",
                "engineRoot": "engine", "executable": "browser",
                "files": inventory(&fs::canonicalize(fixture.0.join("engine")).unwrap()).unwrap()
            }));
            fixture
        }
        fn path(&self) -> PathBuf {
            self.0.join("ENGINE-LOCK.json")
        }
        fn write(&self, value: Value) {
            fs::write(self.path(), serde_json::to_vec(&value).unwrap()).unwrap();
        }
        fn change(&self, key: &str, value: Value) {
            let mut lock: Value = serde_json::from_slice(&fs::read(self.path()).unwrap()).unwrap();
            lock[key] = value;
            self.write(lock);
        }
        fn verify(&self) -> Result<VerifiedEngine> {
            verify(&self.path(), "macos", "aarch64")
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(unix)]
    #[test]
    fn cached_digest_revalidates_changed_inode_ctime_size_and_contents() {
        let fixture = Fixture::new();
        let path = fixture.0.join("engine/browser");
        let original = file_hash(&path).unwrap();
        assert_eq!(file_hash(&path).unwrap(), original);
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        fs::write(&path, b"changed engine!!!").unwrap();
        fs::File::open(&path).unwrap().set_times(fs::FileTimes::new().set_modified(modified)).unwrap();
        assert_ne!(file_hash(&path).unwrap(), original);
        assert!(verify(&fixture.0.join("ENGINE-LOCK.json"), "macos", "aarch64").is_err());
    }

    #[test]
    fn validates_all_inputs_and_accepts_an_explicit_derived_build() {
        let fixture = Fixture::new();
        let locked = fixture.verify().unwrap();
        assert_eq!(locked.engine_build, "4-hosting-test");
        assert_eq!(locked.locked_files, 1);
        assert_eq!(
            locked.binary_sha256,
            file_hash(&fixture.0.join("engine/browser")).unwrap()
        );
    }

    #[test]
    fn detects_changed_missing_and_unlisted_files() {
        for change in ["modified", "missing", "extra"] {
            let fixture = Fixture::new();
            match change {
                "modified" => {
                    fs::write(fixture.0.join("engine/browser"), b"changed input").unwrap()
                }
                "missing" => fs::remove_file(fixture.0.join("engine/browser")).unwrap(),
                _ => fs::write(fixture.0.join("engine/extra"), b"not locked").unwrap(),
            }
            assert!(fixture
                .verify()
                .unwrap_err()
                .to_string()
                .contains("inventory/hash mismatch"));
        }
    }

    #[test]
    fn rejects_wrong_platform_version_schema_and_build_identity() {
        for (key, value) in [
            ("platform", json!("windows")),
            ("arch", json!("x86_64")),
            ("chromiumVersion", json!("159.0.0.0")),
            ("schemaVersion", json!(2)),
            ("engineBuild", json!("")),
            ("engineBuild", json!("../4")),
            ("available", json!(true)),
        ] {
            let fixture = Fixture::new();
            fixture.change(key, value);
            assert!(fixture.verify().is_err(), "{key}");
        }
    }

    #[test]
    fn rejects_relative_locks_and_path_traversal() {
        assert!(verify(Path::new("ENGINE-LOCK.json"), "macos", "aarch64").is_err());
        for key in ["engineRoot", "executable"] {
            for value in [
                "../engine",
                "/tmp/browser",
                "C:\\engine\\browser",
                "engine/../browser",
            ] {
                let fixture = Fixture::new();
                fixture.change(key, json!(value));
                assert!(fixture.verify().is_err(), "{key}: {value}");
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn preserves_internal_links_and_rejects_external_absolute_or_broken_links() {
        use std::os::unix::fs::symlink;
        for target in ["browser", "../outside", "/tmp", "missing"] {
            let fixture = Fixture::new();
            fs::write(fixture.0.join("outside"), b"live data").unwrap();
            symlink(target, fixture.0.join("engine/link")).unwrap();
            if target == "browser" {
                let tree = inventory(&fs::canonicalize(fixture.0.join("engine")).unwrap()).unwrap();
                fixture.change("files", serde_json::to_value(tree).unwrap());
                assert_eq!(fixture.verify().unwrap().locked_files, 2);
            } else {
                assert!(fixture.verify().is_err(), "{target}");
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn rejects_a_root_alias_outside_the_experiment_and_a_nonexecutable_binary() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let fixture = Fixture::new();
        let other = Fixture::new();
        symlink(other.0.join("engine"), fixture.0.join("alias")).unwrap();
        fixture.change("engineRoot", json!("alias"));
        assert!(fixture
            .verify()
            .unwrap_err()
            .to_string()
            .contains("escapes lock directory"));
        fixture.change("engineRoot", json!("engine"));
        fs::set_permissions(
            fixture.0.join("engine/browser"),
            fs::Permissions::from_mode(0o644),
        )
        .unwrap();
        assert!(fixture
            .verify()
            .unwrap_err()
            .to_string()
            .contains("not executable"));
    }

    #[tokio::test]
    #[ignore = "requires NIUNIU_ENGINE_LOCK to point at a missing or corrupted lock"]
    async fn external_invalid_lock_never_falls_back_or_fetches() {
        assert!(configured(), "an explicit invalid test lock is required");
        assert!(load_configured().is_err());
        assert!(crate::launch::resolve_binary().is_err());
        assert!(crate::runtime::runtime_status().await.is_err());
        assert!(crate::runtime::engine_version().is_none());
        assert!(ensure_updates_allowed().is_err());
        let host = crate::native_host::status();
        assert!(!host.available);
        assert_eq!(host.transport, "engine_lock_invalid");
        println!(
            "invalid-lock: PASS; launch and runtime status rejected; no system-engine fallback"
        );
    }

    #[tokio::test]
    #[ignore = "requires an explicitly prepared real engine and NIUNIU_ENGINE_LOCK"]
    async fn external_lock_resolves_without_updates_or_native_hosting_claims() {
        let locked = load_configured()
            .unwrap()
            .expect("NIUNIU_ENGINE_LOCK is required");
        assert_eq!(crate::launch::resolve_binary().unwrap(), locked.binary_path);
        let status = crate::runtime::runtime_status().await.unwrap();
        assert!(status.installed);
        assert!(!status.update_available);
        assert!(status.remote_browser_etag.is_none());
        assert!(status.engine_lock.is_some());
        assert!(ensure_updates_allowed().is_err());
        assert_eq!(
            crate::runtime::engine_version(),
            Some(locked.chromium_version.clone())
        );
        let host = crate::native_host::status();
        assert!(!host.available);
        assert_eq!(host.engine_build, locked.engine_build);
        assert!(crate::native_host::launch_profile("engine-lock-no-launch")
            .await
            .is_err());
        println!("locked-engine: PASS; isolated binary resolved; remote updates disabled; native hosting unavailable");
    }
}
