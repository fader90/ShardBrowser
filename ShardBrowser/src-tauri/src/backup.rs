use crate::{cookies, process, settings, store, trash};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

mod profiles;
pub use profiles::{export_profiles, import_profiles, preview_transfer};

#[derive(Debug, Serialize)]
pub struct ImportReport {
    pub files: usize,
    pub bytes: u64,
    pub portable_cookie_profiles: usize,
    pub integrity_verified: bool,
    pub backup_path: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct WorkspacePreview {
    pub version: u64,
    pub files: usize,
    pub bytes: u64,
    pub config_files: usize,
    pub profiles: usize,
    pub user_data_files: usize,
    pub extensions_files: usize,
    pub trash_files: usize,
    pub portable_cookie_files: usize,
    pub integrity_verified: bool,
    pub scope: String,
    pub profile_entries: Vec<profiles::ProfilePreview>,
    pub archive_sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct WorkspaceManifestFile {
    path: String,
    size: u64,
    sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct WorkspaceManifest {
    format: String,
    version: u64,
    #[serde(default)]
    compression: Option<String>,
    /// Versions 1–3 predate integrity manifests. Version 4 always has this.
    #[serde(default)]
    files: Option<Vec<WorkspaceManifestFile>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    scope: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    profile_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone)]
struct ArchivePlan {
    index: usize,
    rel: PathBuf,
    namespace: String,
    size: u64,
    sha256: Option<String>,
}

#[derive(Debug)]
struct ArchiveValidation {
    version: u64,
    plans: Vec<ArchivePlan>,
    integrity_verified: bool,
    profile_ids: Option<Vec<String>>,
}

const WORKSPACE_VERSION: u64 = 4;
const CONFIG_EXCLUDED_TOP: [&str; 6] = [
    "profiles",
    "user-data",
    "extensions",
    "trash",
    "runtime",
    "widevine-cdm",
];
const DATA_TOP: [&str; 4] = ["profiles", "user-data", "extensions", "trash"];

fn archive_name(archive_root: &str, rel: &Path) -> String {
    if rel.as_os_str().is_empty() || rel == Path::new(".") {
        archive_root.to_string()
    } else {
        format!(
            "{archive_root}/{}",
            rel.to_string_lossy().replace('\\', "/")
        )
    }
}

fn hex_digest(digest: impl AsRef<[u8]>) -> String {
    digest.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

fn record_manifest_file(
    manifest: &mut Vec<WorkspaceManifestFile>,
    path: String,
    size: u64,
    sha256: String,
) -> Result<()> {
    if manifest.iter().any(|entry| entry.path == path) {
        anyhow::bail!("duplicate workspace archive path: {path}");
    }
    manifest.push(WorkspaceManifestFile { path, size, sha256 });
    Ok(())
}

fn add_file<W: Write + std::io::Seek>(
    zip: &mut ZipWriter<W>,
    root: &Path,
    archive_root: &str,
    rel: &Path,
    opts: SimpleFileOptions,
    manifest: &mut Vec<WorkspaceManifestFile>,
) -> Result<u64> {
    let src = root.join(rel);
    let metadata = fs::symlink_metadata(&src).with_context(|| format!("stat {}", src.display()))?;
    if metadata.file_type().is_symlink() {
        anyhow::bail!(
            "workspace source contains a symbolic link: {}",
            src.display()
        );
    }
    if !metadata.file_type().is_file() {
        anyhow::bail!("workspace source is not a regular file: {}", src.display());
    }
    let name = archive_name(archive_root, rel);
    let mut input = File::open(&src).with_context(|| format!("open {}", src.display()))?;
    let mut hasher = Sha256::new();
    let mut bytes = 0;
    let mut buf = [0u8; 64 * 1024];
    zip.start_file(name.clone(), opts)?;
    loop {
        let read = input.read(&mut buf)?;
        if read == 0 {
            break;
        }
        zip.write_all(&buf[..read])?;
        hasher.update(&buf[..read]);
        bytes += read as u64;
    }
    record_manifest_file(manifest, name, bytes, hex_digest(hasher.finalize()))?;
    Ok(bytes)
}

fn sorted_entries(dir: &Path) -> Result<Vec<fs::DirEntry>> {
    let mut entries =
        fs::read_dir(dir)?.collect::<std::result::Result<Vec<_>, std::io::Error>>()?;
    entries.sort_by_key(|entry| entry.file_name());
    Ok(entries)
}

fn add_dir<W: Write + std::io::Seek>(
    zip: &mut ZipWriter<W>,
    root: &Path,
    archive_root: &str,
    rel: &Path,
    opts: SimpleFileOptions,
    excluded_top: &[&str],
    skip: &[&Path],
    manifest: &mut Vec<WorkspaceManifestFile>,
) -> Result<u64> {
    let dir = root.join(rel);
    if !dir.exists() {
        return Ok(0);
    }
    let mut total = 0;
    for entry in sorted_entries(&dir)? {
        let child = rel.join(entry.file_name());
        if rel == Path::new(".")
            && excluded_top
                .iter()
                .any(|name| entry.file_name().to_string_lossy() == *name)
        {
            continue;
        }
        if skip.iter().any(|path| entry.path() == **path) {
            continue;
        }
        let file_type = fs::symlink_metadata(entry.path())?.file_type();
        if file_type.is_symlink() {
            anyhow::bail!(
                "workspace source contains a symbolic link: {}",
                entry.path().display()
            );
        }
        if file_type.is_dir() {
            total += add_dir(
                zip,
                root,
                archive_root,
                &child,
                opts,
                excluded_top,
                skip,
                manifest,
            )?;
        } else if file_type.is_file() {
            total += add_file(zip, root, archive_root, &child, opts, manifest)?;
        } else {
            anyhow::bail!(
                "workspace source is not a regular file or directory: {}",
                entry.path().display()
            );
        }
    }
    Ok(total)
}

fn add_user_data<W: Write + std::io::Seek>(
    zip: &mut ZipWriter<W>,
    root: &Path,
    archive_root: &str,
    opts: SimpleFileOptions,
    skip: &[&Path],
    manifest: &mut Vec<WorkspaceManifestFile>,
) -> Result<u64> {
    if !root.exists() {
        return Ok(0);
    }
    let mut total = 0;
    for entry in sorted_entries(root)? {
        let file_type = fs::symlink_metadata(entry.path())?.file_type();
        if file_type.is_symlink() {
            anyhow::bail!(
                "workspace source contains a symbolic link: {}",
                entry.path().display()
            );
        }
        if !file_type.is_dir() {
            continue;
        }
        let profile_id = entry.file_name();
        let profile_root = entry.path();
        let profile_archive_root = format!("{archive_root}/{}", profile_id.to_string_lossy());
        total += add_filtered_dir(
            zip,
            &profile_root,
            &profile_archive_root,
            Path::new(""),
            opts,
            skip,
            manifest,
        )?;
    }
    Ok(total)
}

fn add_filtered_dir<W: Write + std::io::Seek>(
    zip: &mut ZipWriter<W>,
    root: &Path,
    archive_root: &str,
    rel: &Path,
    opts: SimpleFileOptions,
    skip: &[&Path],
    manifest: &mut Vec<WorkspaceManifestFile>,
) -> Result<u64> {
    let dir = root.join(rel);
    if !dir.exists() {
        return Ok(0);
    }
    let mut total = 0;
    for entry in sorted_entries(&dir)? {
        let child = rel.join(entry.file_name());
        if skip.iter().any(|path| entry.path() == **path)
            || trash::is_ephemeral_user_data_path(&child)
        {
            continue;
        }
        let file_type = fs::symlink_metadata(entry.path())?.file_type();
        if file_type.is_symlink() {
            anyhow::bail!(
                "workspace source contains a symbolic link: {}",
                entry.path().display()
            );
        }
        if file_type.is_dir() {
            total += add_filtered_dir(zip, root, archive_root, &child, opts, skip, manifest)?;
        } else if file_type.is_file() {
            total += add_file(zip, root, archive_root, &child, opts, manifest)?;
        } else {
            anyhow::bail!(
                "workspace source is not a regular file or directory: {}",
                entry.path().display()
            );
        }
    }
    Ok(total)
}

fn add_bytes<W: Write + std::io::Seek>(
    zip: &mut ZipWriter<W>,
    name: String,
    body: &[u8],
    opts: SimpleFileOptions,
    manifest: &mut Vec<WorkspaceManifestFile>,
) -> Result<u64> {
    let digest = Sha256::digest(body);
    zip.start_file(name.clone(), opts)?;
    zip.write_all(body)?;
    record_manifest_file(manifest, name, body.len() as u64, hex_digest(digest))?;
    Ok(body.len() as u64)
}

/// Add decrypted cookies in an OS-neutral sidecar. The raw Chromium Cookies
/// database remains in the archive, while the sidecar lets the destination
/// re-encrypt values with its own key.
fn add_portable_cookies<W: Write + std::io::Seek>(
    zip: &mut ZipWriter<W>,
    profiles_root: &Path,
    opts: SimpleFileOptions,
    manifest: &mut Vec<WorkspaceManifestFile>,
) -> Result<(u64, usize)> {
    let mut total = 0;
    let mut profiles = 0;
    if !profiles_root.exists() {
        return Ok((0, 0));
    }
    for entry in sorted_entries(profiles_root)? {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Some(profile_id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let cookies = cookies::export(profile_id)
            .with_context(|| format!("export cookies for profile {profile_id}"))?;
        // Write [] as well. During import this clears an unusable source DB
        // instead of leaving encrypted rows behind on another OS.
        let body = serde_json::to_vec(&cookies)?;
        total += add_bytes(
            zip,
            format!("portable/cookies/{profile_id}.json"),
            &body,
            opts,
            manifest,
        )?;
        profiles += 1;
    }
    Ok((total, profiles))
}

pub fn export_workspace(path: &Path) -> Result<u64> {
    let _operation = process::Tracker::shared().reserve_exclusive()?;
    if !path
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case("zip"))
    {
        anyhow::bail!("workspace export must be a .zip file");
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temp = unique_sibling(path, "export-workspace")?;
    let result = (|| {
        let file = File::create(&temp).with_context(|| format!("create {}", temp.display()))?;
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Zstd)
            .compression_level(Some(3));
        let config = store::config_root()?;
        let data = store::data_root()?;
        let mut manifest_files = Vec::new();
        let mut bytes = 0;

        bytes += add_dir(
            &mut zip,
            &config,
            "config",
            Path::new("."),
            opts,
            &CONFIG_EXCLUDED_TOP,
            &[&temp, path],
            &mut manifest_files,
        )?;
        bytes += add_dir(
            &mut zip,
            &data,
            "data",
            Path::new("profiles"),
            opts,
            &[],
            &[&temp, path],
            &mut manifest_files,
        )?;
        bytes += add_user_data(
            &mut zip,
            &data.join("user-data"),
            "data/user-data",
            opts,
            &[&temp, path],
            &mut manifest_files,
        )?;
        let (portable_cookie_bytes, _) =
            add_portable_cookies(&mut zip, &data.join("profiles"), opts, &mut manifest_files)?;
        bytes += portable_cookie_bytes;
        for name in ["extensions", "trash"] {
            bytes += add_dir(
                &mut zip,
                &data,
                "data",
                Path::new(name),
                opts,
                &[],
                &[&temp, path],
                &mut manifest_files,
            )?;
        }

        // The manifest is written last so it can contain the hashes of every
        // payload without buffering the whole workspace in memory.
        let manifest = WorkspaceManifest {
            format: "shardx-workspace".to_string(),
            version: WORKSPACE_VERSION,
            compression: Some("zstd".to_string()),
            files: Some(manifest_files),
            scope: None,
            profile_ids: None,
        };
        let body = serde_json::to_vec(&manifest)?;
        zip.start_file("manifest.json", opts)?;
        zip.write_all(&body)?;
        zip.finish()?;
        let old = unique_sibling(path, "previous-export")?;
        if path.exists() { fs::rename(path, &old)?; }
        if let Err(error) = fs::rename(&temp, path) {
            if old.exists() { fs::rename(&old, path).context("restore previous export")?; }
            return Err(error.into());
        }
        if old.exists() { fs::remove_file(old)?; }
        Ok(bytes)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn safe_rel(name: &str) -> Result<PathBuf> {
    let path = Path::new(name);
    if path.as_os_str().is_empty()
        || path.is_absolute()
        || path.components().any(|c| {
            matches!(
                c,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        anyhow::bail!("unsafe archive path");
    }
    Ok(path.to_path_buf())
}

fn reject_symlink_destination(root: &Path, destination: &Path) -> Result<()> {
    let relative = destination
        .strip_prefix(root)
        .context("workspace entry escaped its destination root")?;
    let mut current = root.to_path_buf();
    for component in relative.components() {
        current.push(component);
        match fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.file_type().is_symlink() => anyhow::bail!("workspace entry points through a symbolic link"),
            Ok(_) => {},
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

fn portable_cookie_profile_id(path: &Path) -> Result<String> {
    let parent = path
        .parent()
        .context("portable cookie path has no parent")?;
    if parent != Path::new("portable/cookies")
        || path.extension().and_then(|s| s.to_str()) != Some("json")
    {
        anyhow::bail!("invalid portable cookie path");
    }
    let id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .context("invalid portable cookie profile id")?;
    profiles::safe_id(id)?;
    Ok(id.to_string())
}

fn workspace_version(parsed: &serde_json::Value) -> Result<u64> {
    if parsed.get("format").and_then(|v| v.as_str()) != Some("shardx-workspace") {
        anyhow::bail!("unsupported workspace archive format");
    }
    let version = parsed
        .get("version")
        .and_then(|v| v.as_u64())
        .context("workspace archive version is missing")?;
    if !matches!(version, 1 | 2 | 3 | WORKSPACE_VERSION | 5) {
        anyhow::bail!("unsupported workspace archive format");
    }
    Ok(version)
}

fn read_manifest(archive: &mut ZipArchive<File>) -> Result<WorkspaceManifest> {
    let mut found = None;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if entry.name() != "manifest.json" {
            continue;
        }
        if found.is_some() {
            anyhow::bail!("workspace archive contains duplicate manifest.json");
        }
        let mut body = String::new();
        entry.read_to_string(&mut body)?;
        found = Some(body);
    }
    let body = found.context("workspace archive has no manifest.json")?;
    let parsed: serde_json::Value = serde_json::from_str(&body)?;
    let version = workspace_version(&parsed)?;
    let manifest: WorkspaceManifest = serde_json::from_value(parsed)?;
    if version >= WORKSPACE_VERSION && manifest.files.is_none() {
        anyhow::bail!("workspace archive integrity manifest is missing");
    }
    if version == 5 {
        anyhow::ensure!(manifest.scope.as_deref() == Some("profiles"), "invalid profile archive scope");
        profiles::validate_ids(manifest.profile_ids.as_deref().context("profile archive IDs are missing")?)?;
    } else {
        anyhow::ensure!(manifest.scope.is_none() && manifest.profile_ids.is_none(), "legacy workspace cannot declare a partial scope");
    }
    Ok(manifest)
}

fn archive_payload_rel(rel: &Path) -> Result<(String, PathBuf)> {
    let mut components = rel.components();
    let namespace = components
        .next()
        .and_then(|v| v.as_os_str().to_str())
        .unwrap_or("")
        .to_string();
    let rest: PathBuf = components.collect();
    if rest.as_os_str().is_empty() {
        anyhow::bail!("invalid workspace archive file path");
    }
    match namespace.as_str() {
        "config" => {
            let top = rest
                .components()
                .next()
                .and_then(|v| v.as_os_str().to_str())
                .unwrap_or("");
            if CONFIG_EXCLUDED_TOP.contains(&top) {
                anyhow::bail!("config archive path targets a managed data directory");
            }
        }
        "data" => {
            let category = rest
                .components()
                .next()
                .and_then(|v| v.as_os_str().to_str())
                .unwrap_or("");
            if !DATA_TOP.contains(&category) {
                anyhow::bail!("invalid workspace archive data path");
            }
        }
        "portable" => {
            portable_cookie_profile_id(rel)?;
        }
        _ => anyhow::bail!("invalid workspace archive path"),
    }
    Ok((namespace, rest))
}

fn hash_reader<R: Read>(reader: &mut R) -> Result<(u64, String)> {
    let mut hasher = Sha256::new();
    let mut bytes = 0;
    let mut buf = [0u8; 64 * 1024];
    loop {
        let read = reader.read(&mut buf)?;
        if read == 0 {
            break;
        }
        hasher.update(&buf[..read]);
        bytes += read as u64;
    }
    Ok((bytes, hex_digest(hasher.finalize())))
}

fn validate_archive(path: &Path) -> Result<ArchiveValidation> {
    let file = File::open(path).with_context(|| format!("open {}", path.display()))?;
    let mut archive = ZipArchive::new(file)?;
    let manifest = read_manifest(&mut archive)?;
    let version = manifest.version;
    let expected = manifest.files.as_ref();
    let mut expected_paths = HashSet::new();
    if let Some(entries) = expected {
        for entry in entries {
            let rel = safe_rel(&entry.path)?;
            if rel == Path::new("manifest.json") {
                anyhow::bail!("integrity manifest cannot list manifest.json");
            }
            archive_payload_rel(&rel)?;
            if !expected_paths.insert(entry.path.clone()) {
                anyhow::bail!("integrity manifest contains duplicate path: {}", entry.path);
            }
            if entry.sha256.len() != 64 || !entry.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
                anyhow::bail!("invalid SHA-256 for {}", entry.path);
            }
        }
    }

    let mut seen_paths = HashSet::new();
    let mut plans = Vec::new();
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if entry.name() == "manifest.json" || entry.is_dir() {
            continue;
        }
        let name = entry.name().to_string();
        let rel = safe_rel(&name)?;
        let (namespace, _) = archive_payload_rel(&rel)?;
        if !seen_paths.insert(name.clone()) {
            anyhow::bail!("workspace archive contains duplicate path: {name}");
        }
        let expected_entry = expected.and_then(|entries| entries.iter().find(|v| v.path == name));
        let (actual_size, actual_hash) = hash_reader(&mut entry)?;
        if let Some(expected_entry) = expected_entry {
            if entry.size() != expected_entry.size {
                anyhow::bail!("workspace archive size mismatch: {name}");
            }
            if actual_size != expected_entry.size || actual_hash != expected_entry.sha256 {
                anyhow::bail!("workspace archive checksum mismatch: {name}");
            }
        }
        plans.push(ArchivePlan {
            index: i,
            rel,
            namespace,
            size: entry.size(),
            sha256: Some(actual_hash),
        });
    }
    if expected.is_some() {
        if seen_paths.len() != expected_paths.len()
            || expected_paths.iter().any(|path| !seen_paths.contains(path))
        {
            anyhow::bail!("workspace archive file list does not match its integrity manifest");
        }
    }
    let validation = ArchiveValidation {
        version,
        plans,
        integrity_verified: expected.is_some(),
        profile_ids: manifest.profile_ids,
    };
    profiles::check_scope(path, &validation)?;
    Ok(validation)
}

fn preview_from_validation(validation: &ArchiveValidation) -> WorkspacePreview {
    let mut preview = WorkspacePreview {
        version: validation.version,
        files: 0,
        bytes: 0,
        config_files: 0,
        profiles: 0,
        user_data_files: 0,
        extensions_files: 0,
        trash_files: 0,
        portable_cookie_files: 0,
        integrity_verified: validation.integrity_verified,
        scope: if validation.profile_ids.is_some() { "profiles" } else { "workspace" }.into(),
        profile_entries: Vec::new(),
        archive_sha256: String::new(),
    };
    for plan in &validation.plans {
        preview.files += 1;
        preview.bytes += plan.size;
        match plan.namespace.as_str() {
            "config" => preview.config_files += 1,
            "portable" => preview.portable_cookie_files += 1,
            "data" => match plan
                .rel
                .components()
                .nth(1)
                .and_then(|v| v.as_os_str().to_str())
                .unwrap_or("")
            {
                "profiles" => preview.profiles += 1,
                "user-data" => preview.user_data_files += 1,
                "extensions" => preview.extensions_files += 1,
                "trash" => preview.trash_files += 1,
                _ => {}
            },
            _ => {}
        }
    }
    preview
}

pub fn preview_workspace(path: &Path) -> Result<WorkspacePreview> {
    preview_transfer(path)
}

fn unique_sibling(target: &Path, label: &str) -> Result<PathBuf> {
    let parent = target.parent().context("workspace target has no parent")?;
    Ok(parent.join(format!(
        ".shardx-workspace-{label}-{}",
        uuid::Uuid::new_v4().simple()
    )))
}

fn resolve_import_root(path: &Path, label: &str) -> Result<PathBuf> {
    let resolved = fs::canonicalize(path)
        .with_context(|| format!("resolve workspace {label} root {}", path.display()))?;
    if !resolved.is_dir() {
        anyhow::bail!("workspace {label} root is not a directory");
    }
    Ok(resolved)
}

fn copy_entry_to_file<R: Read>(reader: &mut R, dest: &Path) -> Result<(u64, String)> {
    let mut out = File::create(dest).with_context(|| format!("create {}", dest.display()))?;
    let mut hasher = Sha256::new();
    let mut bytes = 0;
    let mut buf = [0u8; 64 * 1024];
    loop {
        let read = reader.read(&mut buf)?;
        if read == 0 {
            break;
        }
        out.write_all(&buf[..read])?;
        hasher.update(&buf[..read]);
        bytes += read as u64;
    }
    out.sync_all().ok();
    Ok((bytes, hex_digest(hasher.finalize())))
}

fn stage_archive(
    path: &Path,
    validation: &ArchiveValidation,
    config_stage: &Path,
    data_stage: &Path,
) -> Result<()> {
    fs::create_dir_all(config_stage)?;
    fs::create_dir_all(data_stage)?;
    for name in DATA_TOP {
        fs::create_dir_all(data_stage.join(name))?;
    }
    let file = File::open(path).with_context(|| format!("open {}", path.display()))?;
    let mut archive = ZipArchive::new(file)?;
    for plan in &validation.plans {
        if plan.namespace == "portable" {
            continue;
        }
        let (root, rel) = match plan.namespace.as_str() {
            "config" => (config_stage, archive_payload_rel(&plan.rel)?.1),
            "data" => (data_stage, archive_payload_rel(&plan.rel)?.1),
            _ => anyhow::bail!("invalid workspace archive namespace"),
        };
        let destination = root.join(&rel);
        reject_symlink_destination(root, &destination)?;
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut entry = archive.by_index(plan.index)?;
        let (bytes, hash) = copy_entry_to_file(&mut entry, &destination)?;
        if bytes != plan.size || plan.sha256.as_deref().is_some_and(|v| v != hash) {
            anyhow::bail!(
                "workspace entry changed while staging: {}",
                plan.rel.display()
            );
        }
    }
    Ok(())
}

fn path_is_data_root_entry(path: &Path, data_root: &Path) -> bool {
    path == data_root || data_root.starts_with(path)
}

fn rollback_import(moved: &[(PathBuf, PathBuf)], installed: &[PathBuf]) -> Result<()> {
    let mut failures = Vec::new();
    for path in installed.iter().rev() {
        let result = if path.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) };
        if let Err(error) = result { failures.push(format!("{}: {error}", path.display())); }
    }
    for (target, backup) in moved.iter().rev() {
        if backup.exists() {
            if let Err(error) = fs::rename(backup, target) { failures.push(format!("{}: {error}", backup.display())); }
        }
    }
    anyhow::ensure!(failures.is_empty(), "回滚失败，请保留备份 / Rollback failed; keep backups: {failures:?}");
    Ok(())
}

fn install_staged(
    config: &Path,
    data: &Path,
    config_stage: &Path,
    data_stage: &Path,
    backup_config: &Path,
    backup_data: &Path,
) -> Result<(Vec<(PathBuf, PathBuf)>, Vec<PathBuf>)> {
    if fs::symlink_metadata(config)?.file_type().is_symlink()
        || fs::symlink_metadata(data)?.file_type().is_symlink()
    {
        anyhow::bail!("workspace target root is a symbolic link");
    }
    fs::create_dir_all(backup_config)?;
    fs::create_dir_all(backup_data)?;
    let mut moved = Vec::new();
    let mut installed = Vec::new();
    let result = (|| {
        // Replace all managed data directories. Unknown destination folders are
        // left alone, while stale profiles/user-data are removed as a unit.
        for name in DATA_TOP {
            let target = data.join(name);
            let backup = backup_data.join(name);
            if target.exists() {
                fs::rename(&target, &backup)?;
                moved.push((target.clone(), backup));
            }
            let staged = data_stage.join(name);
            fs::rename(&staged, &target)?;
            installed.push(target);
        }

        // Replace managed config entries exactly, preserving runtime and
        // browser binaries. If data_root lives inside config_root, preserve
        // that subtree for the data pass above.
        for entry in sorted_entries(config)? {
            let target = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if CONFIG_EXCLUDED_TOP.contains(&name.as_str())
                || path_is_data_root_entry(&target, data)
            {
                continue;
            }
            let backup = backup_config.join(entry.file_name());
            fs::rename(&target, &backup)?;
            moved.push((target, backup));
        }
        for entry in sorted_entries(config_stage)? {
            let target = config.join(entry.file_name());
            if target.exists() {
                anyhow::bail!(
                    "managed config target was not cleared: {}",
                    target.display()
                );
            }
            fs::rename(entry.path(), &target)?;
            installed.push(target);
        }
        Ok::<(), anyhow::Error>(())
    })();
    if let Err(error) = result {
        rollback_import(&moved, &installed).with_context(|| format!("{error}; backups: {}, {}", backup_config.display(), backup_data.display()))?;
        return Err(error);
    }
    Ok((moved, installed))
}

fn read_portable_cookies(
    path: &Path,
    validation: &ArchiveValidation,
) -> Result<Vec<(String, Vec<cookies::Cookie>)>> {
    let file = File::open(path).with_context(|| format!("open {}", path.display()))?;
    let mut archive = ZipArchive::new(file)?;
    let mut out = Vec::new();
    for plan in &validation.plans {
        if plan.namespace != "portable" {
            continue;
        }
        let profile_id = portable_cookie_profile_id(&plan.rel)?;
        let body = profiles::planned_bytes(&mut archive, plan)?;
        let cookies: Vec<cookies::Cookie> = serde_json::from_slice(&body)
            .with_context(|| format!("read portable cookies for profile {profile_id}"))?;
        out.push((profile_id, cookies));
    }
    Ok(out)
}

pub fn import_workspace(path: &Path, expected_sha256: &str) -> Result<ImportReport> {
    let _operation = process::Tracker::shared().reserve_exclusive()?;
    anyhow::ensure!(!expected_sha256.is_empty() && profiles::archive_digest(path)? == expected_sha256, "ZIP changed; preview it again");
    let validation = validate_archive(path)?;
    anyhow::ensure!(validation.profile_ids.is_none(), "配置 ZIP 只能合并导入，不能恢复整个工作区 / A profile ZIP cannot replace the workspace");
    let portable_cookies = read_portable_cookies(path, &validation)?;
    let config = resolve_import_root(&store::config_root()?, "config")?;
    let data = resolve_import_root(&store::data_root()?, "data")?;
    let current_settings = settings::load()?;
    let config_stage = unique_sibling(&config, "stage-config")?;
    let data_stage = unique_sibling(&data, "stage-data")?;
    let backup_config = unique_sibling(&config, "backup-config")?;
    let backup_data = unique_sibling(&data, "backup-data")?;

    let result = (|| {
        stage_archive(path, &validation, &config_stage, &data_stage)?;
        anyhow::ensure!(profiles::archive_digest(path)? == expected_sha256, "ZIP changed; preview it again");
        let (moved, installed) = install_staged(
            &config,
            &data,
            &config_stage,
            &data_stage,
            &backup_config,
            &backup_data,
        )?;
        let result = (|| {
            let mut portable_cookie_profiles = 0;
            for (profile_id, cookies) in &portable_cookies {
                cookies::replace(profile_id, cookies)
                    .with_context(|| format!("import portable cookies for profile {profile_id}"))?;
                portable_cookie_profiles += 1;
            }

            // Settings are portable except for absolute executable/data paths
            // and the destination-local automation API identity.
            let mut imported = settings::load()?;
            imported.browser_path = current_settings.browser_path.clone();
            imported.data_root = current_settings.data_root.clone();
            imported.api_enabled = current_settings.api_enabled;
            imported.api_port = current_settings.api_port;
            imported.api_secret = current_settings.api_secret.clone();
            settings::save(&imported)?;

            Ok(ImportReport {
                files: validation.plans.len(),
                bytes: validation.plans.iter().map(|plan| plan.size).sum(),
                portable_cookie_profiles,
                integrity_verified: validation.integrity_verified,
                backup_path: Some(format!("{}; {}", backup_config.display(), backup_data.display())),
            })
        })();
        if let Err(error) = result {
            rollback_import(&moved, &installed).with_context(|| format!("{error}; backups: {}, {}", backup_config.display(), backup_data.display()))?;
            return Err(error);
        }
        Ok(result?)
    })();

    let _ = fs::remove_dir_all(&config_stage);
    let _ = fs::remove_dir_all(&data_stage);
    // Keep original data on both success and failure. A failed rollback must
    // never destroy the only recoverable copy.
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_legacy_and_current_workspace_versions() {
        for version in [1, 2, 3, WORKSPACE_VERSION] {
            let manifest = serde_json::json!({
                "format": "shardx-workspace",
                "version": version,
            });
            assert_eq!(workspace_version(&manifest).unwrap(), version);
        }
    }

    #[test]
    fn accepts_only_profile_cookie_sidecars() {
        assert_eq!(
            portable_cookie_profile_id(Path::new("portable/cookies/profile.json")).unwrap(),
            "profile"
        );
        assert!(portable_cookie_profile_id(Path::new("portable/cookies/a/b.json")).is_err());
        assert!(portable_cookie_profile_id(Path::new("portable/other/profile.json")).is_err());
    }

    #[test]
    fn rejects_data_directories_under_config_namespace() {
        assert!(archive_payload_rel(Path::new("config/profiles/a.json")).is_err());
        assert!(archive_payload_rel(Path::new("config/settings.json")).is_ok());
    }

    #[cfg(unix)]
    fn create_directory_alias(target: &Path, alias: &Path) -> std::io::Result<()> {
        std::os::unix::fs::symlink(target, alias)
    }

    #[cfg(windows)]
    fn create_directory_alias(target: &Path, alias: &Path) -> std::io::Result<()> {
        junction::create(target, alias)
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn import_resolves_branded_directory_alias_before_install() {
        let base = std::env::temp_dir().join(format!(
            "niuniu-workspace-symlink-{}",
            uuid::Uuid::new_v4()
        ));
        let legacy = base.join("shardx-launcher");
        let branded = base.join("niuniu");
        let config_stage = base.join("config-stage");
        let data_stage = base.join("data-stage");
        let backup_config = base.join("backup-config");
        let backup_data = base.join("backup-data");

        fs::create_dir_all(legacy.join("profiles")).unwrap();
        fs::create_dir_all(legacy.join("user-data")).unwrap();
        fs::create_dir_all(legacy.join("extensions")).unwrap();
        fs::create_dir_all(legacy.join("trash")).unwrap();
        fs::write(legacy.join("settings.json"), b"old settings").unwrap();
        create_directory_alias(&legacy, &branded).unwrap();

        fs::create_dir_all(&config_stage).unwrap();
        fs::write(config_stage.join("settings.json"), b"imported settings").unwrap();
        fs::create_dir_all(&data_stage).unwrap();
        for name in DATA_TOP {
            fs::create_dir_all(data_stage.join(name)).unwrap();
        }
        fs::write(
            data_stage.join("profiles/imported.json"),
            b"imported profile",
        )
        .unwrap();

        let config = resolve_import_root(&branded, "config").unwrap();
        let data = resolve_import_root(&branded, "data").unwrap();
        let (moved, installed) = install_staged(
            &config,
            &data,
            &config_stage,
            &data_stage,
            &backup_config,
            &backup_data,
        )
        .unwrap();

        assert_eq!(
            fs::read(legacy.join("settings.json")).unwrap(),
            b"imported settings"
        );
        assert_eq!(
            fs::read(legacy.join("profiles/imported.json")).unwrap(),
            b"imported profile"
        );
        assert_eq!(
            fs::read(branded.join("settings.json")).unwrap(),
            b"imported settings"
        );

        rollback_import(&moved, &installed).unwrap();
        assert_eq!(
            fs::read(legacy.join("settings.json")).unwrap(),
            b"old settings"
        );
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn keeps_persistent_state_but_filters_runtime_cache() {
        assert!(!trash::is_ephemeral_user_data_path(Path::new(
            "Default/History-journal"
        )));
        assert!(!trash::is_ephemeral_user_data_path(Path::new(
            "Default/Session Storage/000003.log"
        )));
        assert!(!trash::is_ephemeral_user_data_path(Path::new(
            "Default/Service Worker/Database/000003.log"
        )));
        assert!(trash::is_ephemeral_user_data_path(Path::new(
            "Default/GPUCache/data_1"
        )));
        assert!(trash::is_ephemeral_user_data_path(Path::new(
            "Default/Code Cache/js/index"
        )));
        assert!(trash::is_ephemeral_user_data_path(Path::new(
            "SingletonLock"
        )));
        assert!(trash::is_ephemeral_user_data_path(Path::new(
            "RunningChromeVersion"
        )));
    }

    #[cfg(unix)]
    #[test]
    fn filtered_user_data_export_skips_running_chrome_version_symlink() {
        let root = std::env::temp_dir().join(format!(
            "niuniu-running-chrome-version-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("Preferences"), b"profile settings").unwrap();
        std::os::unix::fs::symlink("/missing/chrome-version", root.join("RunningChromeVersion"))
            .unwrap();

        let mut writer = ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let mut manifest = Vec::new();
        let bytes = add_filtered_dir(
            &mut writer,
            &root,
            "data/user-data/profile",
            Path::new(""),
            SimpleFileOptions::default(),
            &[],
            &mut manifest,
        );

        assert_eq!(bytes.unwrap(), b"profile settings".len() as u64);
        assert_eq!(manifest.len(), 1);
        assert_eq!(manifest[0].path, "data/user-data/profile/Preferences");

        let cursor = writer.finish().unwrap();
        let mut archive = ZipArchive::new(std::io::Cursor::new(cursor.into_inner())).unwrap();
        assert_eq!(archive.len(), 1);
        assert!(archive
            .by_name("data/user-data/profile/Preferences")
            .is_ok());
        assert!(archive
            .by_name("data/user-data/profile/RunningChromeVersion")
            .is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
