// $CONFIG/shardx-launcher/: settings.json, proxies.json, bookmarks.json, and
// under data_root() — profiles/, user-data/, extensions/, trash/.
//
// data_root() is movable to another disk from Settings; the config files stay
// put, since that is where the new location is recorded.

use anyhow::{Context, Result};
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};

pub fn config_root() -> Result<PathBuf> {
    let base = dirs::config_dir().context("OS config dir unavailable")?;
    preview_directory(&base)
}

pub const PREVIEW_DIRECTORY: &str = "niuniu-single-window";

/// A preview never creates the legacy alias used by the installed launcher.
pub(crate) fn preview_directory(base: &Path) -> Result<PathBuf> {
    let root = base.join(PREVIEW_DIRECTORY);
    ensure_preview_data_root(&root)?;
    std::fs::create_dir_all(&root)?;
    Ok(root)
}

fn resolved_path(path: &Path) -> Result<PathBuf> {
    anyhow::ensure!(path.is_absolute(), "data directory must be absolute");
    let mut clean = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::ParentDir => { clean.pop(); }
            std::path::Component::CurDir => {}
            other => clean.push(other),
        }
    }
    let mut existing = clean.as_path();
    let mut missing = Vec::new();
    while !existing.try_exists()? {
        missing.push(existing.file_name().context("invalid data directory")?.to_owned());
        existing = existing.parent().context("invalid data directory")?;
    }
    let mut resolved = existing.canonicalize()?;
    for component in missing.into_iter().rev() { resolved.push(component); }
    Ok(resolved)
}

fn ensure_separate(candidate: &Path, protected: &[PathBuf]) -> Result<()> {
    let candidate = resolved_path(candidate)?;
    for path in protected {
        let original = resolved_path(path)?;
        anyhow::ensure!(
            !candidate.starts_with(&original) && !original.starts_with(&candidate),
            "preview data directory overlaps an existing installation: {}",
            path.display()
        );
    }
    Ok(())
}

/// Only reads the old installation's custom path, never copies its settings.
pub(crate) fn ensure_preview_data_root(candidate: &Path) -> Result<()> {
    let config = dirs::config_dir().context("OS config dir unavailable")?;
    let mut protected = Vec::new();
    for name in ["niuniu", "shardx-launcher"] {
        let root = config.join(name);
        if let Ok(body) = std::fs::read(root.join("settings.json")) {
            if let Ok(value) = serde_json::from_slice::<serde_json::Value>(&body) {
                if let Some(custom) = value.get("data_root").and_then(|v| v.as_str()) {
                    let path = PathBuf::from(custom);
                    if path.is_absolute() { protected.push(path); }
                }
            }
        }
        protected.push(root);
        if let Some(base) = dirs::data_dir() { protected.push(base.join(name)); }
    }
    ensure_separate(candidate, &protected)
}

/// Keep existing installs on the same files through a branded directory alias.
pub(crate) fn branded_directory(base: &Path, branded: &str, legacy_name: &str) -> Result<PathBuf> {
    let root = base.join(branded);
    if root.try_exists()? {
        anyhow::ensure!(root.is_dir(), "{} is not a directory", root.display());
        return Ok(root);
    }
    std::fs::create_dir_all(base)?;
    let legacy = base.join(legacy_name);
    if legacy.is_dir() {
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&legacy, &root);
        #[cfg(windows)]
        let linked = junction::create(&legacy, &root);
        if let Err(error) = linked {
            let same_directory = matches!((root.canonicalize(), legacy.canonicalize()),
                (Ok(root), Ok(legacy)) if root == legacy);
            if !same_directory {
                return Err(error)
                    .with_context(|| format!("create data directory alias {}", root.display()));
            }
        }
    } else {
        std::fs::create_dir_all(&root)?;
    }
    Ok(root)
}

fn data_root_cell() -> &'static RwLock<Option<PathBuf>> {
    static CELL: OnceLock<RwLock<Option<PathBuf>>> = OnceLock::new();
    CELL.get_or_init(|| RwLock::new(None))
}

/// Point the heavy directories at `root` (None = back to the config dir).
pub fn set_data_root(root: Option<PathBuf>) {
    if let Ok(mut g) = data_root_cell().write() {
        *g = root;
    }
}

/// Where profiles, user-data, extensions and the trash live.
pub fn data_root() -> Result<PathBuf> {
    let over = data_root_cell().read().ok().and_then(|g| g.clone());
    match over {
        Some(p) => {
            ensure_preview_data_root(&p)?;
            std::fs::create_dir_all(&p)?;
            Ok(p)
        }
        None => config_root(),
    }
}

fn data_sub(name: &str) -> Result<PathBuf> {
    let p = data_root()?.join(name);
    std::fs::create_dir_all(&p)?;
    Ok(p)
}

pub fn profiles_dir() -> Result<PathBuf> {
    data_sub("profiles")
}

pub fn user_data_root() -> Result<PathBuf> {
    data_sub("user-data")
}

/// Unpacked extensions, one directory per id; `--load-extension` points here.
pub fn extensions_dir() -> Result<PathBuf> {
    data_sub("extensions")
}

/// Deleted profiles, one `<id>.zip` + `<id>.json` manifest each.
pub fn trash_dir() -> Result<PathBuf> {
    data_sub("trash")
}

pub fn fingerprints_dir() -> Result<PathBuf> {
    let p = config_root()?.join("fingerprints");
    std::fs::create_dir_all(&p)?;
    Ok(p)
}

/// Cached Widevine CDM, seeded from a host Chrome install (or downloaded from
/// the project's git LFS bucket).  Every freshly-created profile gets a
/// pre-warmed copy so a DRM page doesn't stall on the component updater.
pub fn widevine_cache_dir() -> Result<PathBuf> {
    Ok(config_root()?.join("widevine-cdm"))
}

pub fn proxies_path() -> Result<PathBuf> {
    Ok(config_root()?.join("proxies.json"))
}

pub fn settings_path() -> Result<PathBuf> {
    Ok(config_root()?.join("settings.json"))
}

/// Folder-scoped bookmarks, merged into each profile's Bookmarks on launch.
pub fn bookmarks_path() -> Result<PathBuf> {
    Ok(config_root()?.join("bookmarks.json"))
}

/// Automation projects: one JSON file holding every project's blocks.
pub fn automation_path() -> Result<PathBuf> {
    Ok(config_root()?.join("automation.json"))
}

/// ProxyShard billing-API config (Bearer key). Kept in its own file so the
/// Settings page (which round-trips the whole Settings struct) can never
/// clobber the saved key.
pub fn psapi_path() -> Result<PathBuf> {
    Ok(config_root()?.join("psapi.json"))
}

#[cfg(test)]
mod branding_tests {
    use super::*;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            Self(std::env::temp_dir().join(format!("niuniu-branding-{}", uuid::Uuid::new_v4())))
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn fresh_install_uses_niuniu_directory() {
        let fixture = Fixture::new();
        let root = branded_directory(&fixture.0, "niuniu", "shardx-launcher").unwrap();
        assert_eq!(root, fixture.0.join("niuniu"));
        assert!(root.is_dir());
        assert!(!fixture.0.join("shardx-launcher").exists());
    }

    #[test]
    fn preview_rejects_original_directory_and_nested_or_parent_locations() {
        let fixture = Fixture::new();
        let protected = fixture.0.join("original");
        std::fs::create_dir_all(&protected).unwrap();
        let list = vec![protected.clone()];
        for candidate in [&protected, &protected.join("profiles"), &fixture.0] {
            assert!(ensure_separate(candidate, &list).is_err());
        }
        assert!(ensure_separate(&fixture.0.join("preview"), &list).is_ok());
    }

    #[test]
    fn preview_does_not_alias_or_modify_existing_brand_directories() {
        let fixture = Fixture::new();
        for name in ["niuniu", "shardx-launcher"] {
            std::fs::create_dir_all(fixture.0.join(name)).unwrap();
            std::fs::write(fixture.0.join(name).join("settings.json"), b"original").unwrap();
        }
        let preview = preview_directory(&fixture.0).unwrap();
        assert_eq!(preview, fixture.0.join(PREVIEW_DIRECTORY));
        assert!(!std::fs::symlink_metadata(&preview).unwrap().file_type().is_symlink());
        std::fs::write(preview.join("settings.json"), b"preview").unwrap();
        for name in ["niuniu", "shardx-launcher"] {
            assert_eq!(std::fs::read(fixture.0.join(name).join("settings.json")).unwrap(), b"original");
        }
    }

    #[cfg(unix)]
    #[test]
    fn preview_rejects_symlink_aliases_to_original_data() {
        let fixture = Fixture::new();
        let original = fixture.0.join("original");
        std::fs::create_dir_all(&original).unwrap();
        let alias = fixture.0.join("alias");
        std::os::unix::fs::symlink(&original, &alias).unwrap();
        assert!(ensure_separate(&alias.join("new"), &[original]).is_err());
    }

    #[test]
    fn legacy_data_remains_shared_and_is_not_moved() {
        let fixture = Fixture::new();
        let legacy = fixture.0.join("shardx-launcher");
        std::fs::create_dir_all(legacy.join("profiles")).unwrap();
        std::fs::write(legacy.join("profiles/existing.json"), b"existing profile").unwrap();
        let root = branded_directory(&fixture.0, "niuniu", "shardx-launcher").unwrap();
        assert_eq!(root.canonicalize().unwrap(), legacy.canonicalize().unwrap());
        assert_eq!(
            std::fs::read(root.join("profiles/existing.json")).unwrap(),
            b"existing profile"
        );
        std::fs::write(root.join("settings.json"), b"saved through niuniu").unwrap();
        assert_eq!(
            std::fs::read(legacy.join("settings.json")).unwrap(),
            b"saved through niuniu"
        );
        assert_eq!(
            branded_directory(&fixture.0, "niuniu", "shardx-launcher").unwrap(),
            root
        );
    }

    #[test]
    fn existing_branded_and_legacy_directories_are_preserved() {
        let fixture = Fixture::new();
        for (name, data) in [("niuniu", b"new"), ("shardx-launcher", b"old")] {
            std::fs::create_dir_all(fixture.0.join(name)).unwrap();
            std::fs::write(fixture.0.join(name).join("settings.json"), data).unwrap();
        }
        assert_eq!(
            branded_directory(&fixture.0, "niuniu", "shardx-launcher").unwrap(),
            fixture.0.join("niuniu")
        );
        assert_eq!(
            std::fs::read(fixture.0.join("niuniu/settings.json")).unwrap(),
            b"new"
        );
        assert_eq!(
            std::fs::read(fixture.0.join("shardx-launcher/settings.json")).unwrap(),
            b"old"
        );
    }
}
