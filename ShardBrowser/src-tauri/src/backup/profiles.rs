//! A selected-profile ZIP is a transfer, not a workspace restore. All payload
//! paths are allow-listed from the profile IDs and their actual dependencies.
use super::*;
use crate::{
    profile::StoredProfile,
    proxy::{ProxyEntry, ProxyStore},
};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Serialize)]
pub struct ProfilePreview {
    pub id: String,
    pub name: String,
    pub conflict: bool,
}

pub(super) fn safe_id(id: &str) -> Result<()> {
    anyhow::ensure!(
        !id.is_empty()
            && id.len() <= 240
            && !id.contains("..")
            && !id.ends_with(['.', ' '])
            && !id
                .chars()
                .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c)),
        "配置或依赖 ID 无效 / Invalid profile or dependency ID"
    );
    Ok(())
}

pub(super) fn validate_ids(ids: &[String]) -> Result<()> {
    anyhow::ensure!(
        !ids.is_empty(),
        "请先勾选需要导出的配置 / Select profiles before exporting"
    );
    let mut seen = HashSet::new();
    for id in ids {
        safe_id(id)?;
        anyhow::ensure!(seen.insert(id.to_ascii_lowercase()), "duplicate profile ID");
    }
    Ok(())
}

#[derive(Default)]
struct Contents {
    profiles: BTreeMap<String, StoredProfile>,
    proxies: BTreeSet<String>,
    extensions: BTreeSet<String>,
    fingerprints: BTreeSet<String>,
}

impl Contents {
    fn insert(&mut self, id: String, mut stored: StoredProfile) -> Result<()> {
        safe_id(&id)?;
        anyhow::ensure!(
            stored.meta.id.is_empty() || stored.meta.id == id,
            "profile metadata ID does not match its path"
        );
        anyhow::ensure!(
            !stored.meta.temporary,
            "临时配置不能迁移 / Temporary profiles cannot be transferred"
        );
        stored.meta.id = id.clone();
        // Older editors wrote "" when no library entry was selected. Treat
        // only that sentinel as absent while retaining strict validation for
        // every nonempty dependency ID.
        stored.meta.proxy_id = stored.meta.proxy_id.filter(|id| !id.is_empty());
        stored.meta.extensions.retain(|id| !id.is_empty());
        stored.meta.gpu_preset_id = stored.meta.gpu_preset_id.filter(|id| !id.is_empty());
        if let Some(id) = &stored.meta.proxy_id {
            safe_id(id)?;
            self.proxies.insert(id.clone());
        }
        for id in &stored.meta.extensions {
            safe_id(id)?;
            self.extensions.insert(id.clone());
        }
        if let Some(id) = &stored.meta.gpu_preset_id {
            safe_id(id)?;
            self.fingerprints.insert(id.clone());
        }
        anyhow::ensure!(
            self.profiles.insert(id, stored).is_none(),
            "duplicate profile"
        );
        Ok(())
    }

    fn permits(&self, rel: &Path) -> bool {
        let parts: Vec<_> = rel.iter().filter_map(|s| s.to_str()).collect();
        match parts.as_slice() {
            ["data", "profiles", file] | ["portable", "cookies", file] => file
                .strip_suffix(".json")
                .is_some_and(|id| self.profiles.contains_key(id)),
            ["data", "user-data", id, rest @ ..] => {
                !rest.is_empty() && self.profiles.contains_key(*id)
            }
            ["data", "extensions", id, rest @ ..] => {
                !rest.is_empty() && self.extensions.contains(*id)
            }
            ["config", "proxies.json"] => !self.proxies.is_empty(),
            ["config", "fingerprints", file] => file
                .strip_suffix(".json")
                .is_some_and(|id| self.fingerprints.contains(id)),
            _ => false,
        }
    }
}

fn read_regular(root: &Path, rel: &Path) -> Result<Vec<u8>> {
    let path = root.join(rel);
    reject_symlink_destination(root, &path)?;
    anyhow::ensure!(
        fs::symlink_metadata(&path)?.is_file(),
        "not a regular file: {}",
        path.display()
    );
    Ok(fs::read(path)?)
}

pub(super) fn planned_bytes(archive: &mut ZipArchive<File>, plan: &ArchivePlan) -> Result<Vec<u8>> {
    let mut body = Vec::new();
    archive.by_index(plan.index)?.read_to_end(&mut body)?;
    anyhow::ensure!(
        body.len() as u64 == plan.size
            && plan
                .sha256
                .as_deref()
                .is_none_or(|hash| hash == hex_digest(Sha256::digest(&body))),
        "ZIP 已发生变化，请重新预览 / ZIP changed; preview it again"
    );
    Ok(body)
}

fn contents(path: &Path, validation: &ArchiveValidation) -> Result<Contents> {
    let mut archive = ZipArchive::new(File::open(path)?)?;
    let mut contents = Contents::default();
    for plan in &validation.plans {
        if plan.rel.parent() != Some(Path::new("data/profiles")) {
            continue;
        }
        let id = plan
            .rel
            .file_stem()
            .and_then(|s| s.to_str())
            .context("invalid profile path")?;
        anyhow::ensure!(
            plan.rel.extension().and_then(|s| s.to_str()) == Some("json"),
            "invalid profile filename"
        );
        contents.insert(
            id.into(),
            serde_json::from_slice(&planned_bytes(&mut archive, plan)?)?,
        )?;
    }
    let ids: Vec<_> = contents.profiles.keys().cloned().collect();
    if !ids.is_empty() {
        validate_ids(&ids)?;
    }
    Ok(contents)
}

pub(super) fn check_scope(path: &Path, validation: &ArchiveValidation) -> Result<()> {
    let Some(ids) = &validation.profile_ids else {
        return Ok(());
    };
    let contents = contents(path, validation)?;
    anyhow::ensure!(
        ids.iter().collect::<BTreeSet<_>>() == contents.profiles.keys().collect::<BTreeSet<_>>(),
        "profile archive scope does not match its profile files"
    );
    for plan in &validation.plans {
        anyhow::ensure!(
            contents.permits(&plan.rel),
            "配置 ZIP 包含范围之外的数据 / Out-of-scope profile ZIP payload: {}",
            plan.rel.display()
        );
    }
    for id in contents.profiles.keys() {
        anyhow::ensure!(
            validation
                .plans
                .iter()
                .any(|p| p.rel == PathBuf::from(format!("portable/cookies/{id}.json"))),
            "配置 ZIP 缺少可迁移 Cookie / Profile ZIP is missing portable cookies: {id}"
        );
    }
    for id in &contents.extensions {
        let root = PathBuf::from(format!("data/extensions/{id}"));
        anyhow::ensure!(
            validation.plans.iter().any(|p| p.rel.starts_with(&root)
                && p.rel
                    .file_name()
                    .is_some_and(|name| name == "manifest.json")
                && p.rel.components().count() <= 5),
            "配置 ZIP 缺少绑定扩展 / Profile ZIP is missing a bound extension: {id}"
        );
    }
    for id in &contents.fingerprints {
        anyhow::ensure!(
            validation
                .plans
                .iter()
                .any(|p| p.rel == PathBuf::from(format!("config/fingerprints/{id}.json"))),
            "配置 ZIP 缺少绑定指纹 / Profile ZIP is missing a bound fingerprint: {id}"
        );
    }
    if let Some(plan) = validation
        .plans
        .iter()
        .find(|p| p.rel == Path::new("config/proxies.json"))
    {
        let mut archive = ZipArchive::new(File::open(path)?)?;
        let proxies: ProxyStore = serde_json::from_slice(&planned_bytes(&mut archive, plan)?)?;
        anyhow::ensure!(
            proxies.proxies.len() == contents.proxies.len()
                && proxies
                    .proxies
                    .iter()
                    .map(|p| &p.id)
                    .collect::<BTreeSet<_>>()
                    == contents.proxies.iter().collect::<BTreeSet<_>>(),
            "out-of-scope or missing proxy entries"
        );
    } else {
        anyhow::ensure!(
            contents.proxies.is_empty(),
            "profile ZIP is missing bound proxies"
        );
    }
    Ok(())
}

fn write_manifest(
    zip: &mut ZipWriter<File>,
    files: Vec<WorkspaceManifestFile>,
    ids: &[String],
    opts: SimpleFileOptions,
) -> Result<()> {
    let manifest = WorkspaceManifest {
        format: "shardx-workspace".into(),
        version: 5,
        compression: Some("zstd".into()),
        files: Some(files),
        scope: Some("profiles".into()),
        profile_ids: Some(ids.to_vec()),
    };
    zip.start_file("manifest.json", opts)?;
    zip.write_all(&serde_json::to_vec(&manifest)?)?;
    Ok(())
}

pub fn export_profiles(path: &Path, ids: &[String]) -> Result<u64> {
    validate_ids(ids)?;
    // Reserve only these profiles: an unrelated running browser is neither
    // exported nor stopped, and a selected browser cannot start mid-copy.
    let tracker = process::Tracker::shared();
    let _guards = ids
        .iter()
        .map(|id| tracker.reserve(id))
        .collect::<Result<Vec<_>>>()?;
    export_at(path, &store::config_root()?, &store::data_root()?, ids)
}

fn retain_exportable_extensions(stored: &mut StoredProfile, data: &Path) -> Result<()> {
    // The picker and launcher omit deleted library entries. Remove those
    // stale or empty bindings from the transfer copy only, never from the
    // source profile.
    let mut extensions = Vec::new();
    for id in &stored.meta.extensions {
        if id.is_empty() {
            continue;
        }
        safe_id(id)?;
        let directory = data.join("extensions").join(id);
        reject_symlink_destination(data, &directory)?;
        let metadata = match fs::metadata(&directory) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        };
        anyhow::ensure!(metadata.is_dir(), "extension is not a directory: {id}");
        let manifest = crate::extensions::manifest_root(&directory).join("manifest.json");
        reject_symlink_destination(data, &manifest)?;
        match fs::metadata(&manifest) {
            Ok(metadata) => anyhow::ensure!(metadata.is_file(), "extension manifest is not a file: {id}"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        }
        extensions.push(id.clone());
    }
    stored.meta.extensions = extensions;
    Ok(())
}

fn export_at(path: &Path, config: &Path, data: &Path, ids: &[String]) -> Result<u64> {
    validate_ids(ids)?;
    anyhow::ensure!(
        path.extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("zip")),
        "profile export must be a .zip file"
    );
    let mut contents = Contents::default();
    for id in ids {
        let body = read_regular(data, &PathBuf::from("profiles").join(format!("{id}.json")))?;
        let mut stored = serde_json::from_slice(&body)?;
        retain_exportable_extensions(&mut stored, data)?;
        contents.insert(id.clone(), stored)?;
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    // Unique staging never clobbers an existing export or another operation.
    let temp = unique_sibling(path, "export-profiles")?;
    let result = (|| {
        let mut zip = ZipWriter::new(File::create(&temp)?);
        let opts = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Zstd)
            .compression_level(Some(3));
        let mut files = Vec::new();
        let mut bytes = 0;
        for (id, stored) in &contents.profiles {
            bytes += add_bytes(
                &mut zip,
                format!("data/profiles/{id}.json"),
                &serde_json::to_vec(stored)?,
                opts,
                &mut files,
            )?;
            let root = data.join("user-data").join(id);
            reject_symlink_destination(data, &root)?;
            bytes += add_filtered_dir(
                &mut zip,
                &root,
                &format!("data/user-data/{id}"),
                Path::new(""),
                opts,
                &[&temp, path],
                &mut files,
            )?;
            let cookies = cookies::export_from_dir(&root)?;
            bytes += add_bytes(
                &mut zip,
                format!("portable/cookies/{id}.json"),
                &serde_json::to_vec(&cookies)?,
                opts,
                &mut files,
            )?;
        }
        if !contents.proxies.is_empty() {
            let source: ProxyStore =
                serde_json::from_slice(&read_regular(config, Path::new("proxies.json"))?)?;
            let mut proxies = Vec::new();
            for id in &contents.proxies {
                proxies.push(
                    source
                        .proxies
                        .iter()
                        .find(|p| &p.id == id)
                        .with_context(|| {
                            format!("绑定的代理不存在 / Bound proxy is missing: {id}")
                        })?
                        .clone(),
                );
            }
            bytes += add_bytes(
                &mut zip,
                "config/proxies.json".into(),
                &serde_json::to_vec(&ProxyStore { proxies })?,
                opts,
                &mut files,
            )?;
        }
        for id in &contents.extensions {
            let rel = PathBuf::from("extensions").join(id);
            reject_symlink_destination(data, &data.join(&rel))?;
            anyhow::ensure!(
                data.join(&rel).is_dir(),
                "绑定的扩展不存在 / Bound extension is missing: {id}"
            );
            let root = crate::extensions::manifest_root(&data.join(&rel));
            read_regular(data, root.join("manifest.json").strip_prefix(data)?)?;
            bytes += add_dir(
                &mut zip,
                data,
                "data",
                &rel,
                opts,
                &[],
                &[&temp, path],
                &mut files,
            )?;
        }
        for id in &contents.fingerprints {
            let rel = PathBuf::from("fingerprints").join(format!("{id}.json"));
            reject_symlink_destination(config, &config.join(&rel))?;
            bytes += add_file(&mut zip, config, "config", &rel, opts, &mut files)?;
        }
        write_manifest(&mut zip, files, ids, opts)?;
        zip.finish()?;
        // Save-dialog overwrites are explicit, but preserve the old ZIP if
        // the final rename fails (including Windows rename semantics).
        let old = unique_sibling(path, "previous-export")?;
        if path.exists() {
            fs::rename(path, &old)?;
        }
        if let Err(error) = fs::rename(&temp, path) {
            if old.exists() {
                fs::rename(&old, path).context("restore previous export")?;
            }
            return Err(error.into());
        }
        if old.exists() {
            fs::remove_file(old)?;
        }
        Ok(bytes)
    })();
    let _ = fs::remove_file(temp);
    result
}

pub fn preview_transfer(path: &Path) -> Result<WorkspacePreview> {
    let digest = archive_digest(path)?;
    let validation = validate_archive(path)?;
    let mut preview = preview_from_validation(&validation);
    let contents = contents(path, &validation)?;
    let data = store::data_root()?;
    preview.profile_entries = contents
        .profiles
        .iter()
        .map(|(id, stored)| ProfilePreview {
            id: id.clone(),
            name: stored
                .config
                .get("name")
                .and_then(|s| s.as_str())
                .unwrap_or(id)
                .into(),
            conflict: data.join("profiles").join(format!("{id}.json")).exists()
                || data.join("user-data").join(id).exists(),
        })
        .collect();
    preview.profiles = preview.profile_entries.len();
    anyhow::ensure!(
        archive_digest(path)? == digest,
        "ZIP changed; preview it again"
    );
    preview.archive_sha256 = digest;
    Ok(preview)
}

pub(super) fn archive_digest(path: &Path) -> Result<String> {
    Ok(hash_reader(&mut File::open(path)?)?.1)
}

pub fn import_profiles(
    path: &Path,
    overwrite: bool,
    expected_sha256: &str,
) -> Result<ImportReport> {
    let _operation = process::Tracker::shared().reserve_exclusive()?;
    let config = resolve_import_root(&store::config_root()?, "config")?;
    let data = resolve_import_root(&store::data_root()?, "data")?;
    merge_at(path, &config, &data, overwrite, expected_sha256)
}

struct Staging(PathBuf);
impl Drop for Staging {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn staged_dependency_id(root: &Path, id: &str, extension: &str) -> String {
    if !root.join(format!("{id}{extension}")).exists() {
        return id.into();
    }
    loop {
        let next = uuid::Uuid::new_v4().to_string();
        if !root.join(format!("{next}{extension}")).exists() {
            return next;
        }
    }
}

fn copy_dependency(
    stage: &Path,
    source: &Path,
    target_root: &Path,
    id: &str,
    suffix: &str,
    installs: &mut Vec<(PathBuf, PathBuf, PathBuf)>,
    backup: &Path,
) -> Result<String> {
    let next = staged_dependency_id(target_root, id, suffix);
    let staged = stage.join(format!("{next}{suffix}"));
    fs::create_dir_all(stage)?;
    fs::rename(source, &staged)?;
    installs.push((
        staged,
        target_root.join(format!("{next}{suffix}")),
        backup.join(format!("{next}{suffix}")),
    ));
    Ok(next)
}

fn install_merge(
    installs: &[(PathBuf, PathBuf, PathBuf)],
    config: &Path,
    data: &Path,
) -> Result<()> {
    // Check every destination before changing the first one, not halfway
    // through a transaction. Stages never originate from user symlinks.
    for (_, target, _) in installs {
        let root = if target.starts_with(data) {
            data
        } else {
            config
        };
        reject_symlink_destination(root, target)?;
    }
    let mut changes: Vec<(PathBuf, PathBuf, bool)> = Vec::new();
    let result = (|| {
        for (source, target, backup) in installs {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            if target.exists() {
                if let Some(parent) = backup.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::rename(target, backup)?;
            }
            changes.push((target.clone(), backup.clone(), false));
            fs::rename(source, target)?;
            changes.last_mut().unwrap().2 = true;
        }
        Ok(())
    })();
    if let Err(error) = result {
        let mut failures = Vec::new();
        for (target, backup, installed) in changes.into_iter().rev() {
            let restore = (|| -> Result<()> {
                if installed {
                    if target.is_dir() {
                        fs::remove_dir_all(&target)?;
                    } else {
                        fs::remove_file(&target)?;
                    }
                }
                if backup.exists() {
                    fs::rename(&backup, &target)?;
                }
                Ok(())
            })();
            if let Err(e) = restore {
                failures.push(format!("{}: {e}", backup.display()));
            }
        }
        anyhow::ensure!(failures.is_empty(), "导入失败且部分回滚失败，请保留备份 / Import rollback needs recovery: {failures:?}; original error: {error}");
        return Err(error);
    }
    Ok(())
}

fn merge_at(
    path: &Path,
    config: &Path,
    data: &Path,
    overwrite: bool,
    expected_sha256: &str,
) -> Result<ImportReport> {
    anyhow::ensure!(
        !expected_sha256.is_empty() && archive_digest(path)? == expected_sha256,
        "ZIP 已发生变化，请重新预览 / ZIP changed; preview it again"
    );
    let validation = validate_archive(path)?;
    let mut contents = contents(path, &validation)?;
    anyhow::ensure!(
        !contents.profiles.is_empty(),
        "ZIP 中没有可导入的浏览器配置 / No browser profiles to import"
    );
    for id in contents.profiles.keys() {
        anyhow::ensure!(
            overwrite
                || (!data.join("profiles").join(format!("{id}.json")).exists()
                    && !data.join("user-data").join(id).exists()),
            "配置 ID 已存在，需要明确确认覆盖 / Confirm replacement of existing profile: {id}"
        );
    }
    let stage = Staging(unique_sibling(data, "stage-profiles")?);
    let config_stage = stage.0.join("config");
    let data_stage = stage.0.join("data");
    // Legacy full backups are filtered too. Never stage unrelated config,
    // trash, or browser directories during an ordinary merge import.
    let filtered = ArchiveValidation {
        version: validation.version,
        integrity_verified: validation.integrity_verified,
        profile_ids: validation.profile_ids.clone(),
        plans: validation
            .plans
            .iter()
            .filter(|p| contents.permits(&p.rel))
            .cloned()
            .collect(),
    };
    stage_archive(path, &filtered, &config_stage, &data_stage)?;
    let portable_cookies = read_portable_cookies(path, &filtered)?;
    // Re-encrypt before touching the destination, so a crypto/DB failure
    // cannot leave a half-imported live profile or require data rollback.
    for (id, cookies) in &portable_cookies {
        cookies::import_into_dir(&data_stage.join("user-data").join(id), cookies, true)?;
    }
    let backup = unique_sibling(data, "profile-import-backup")?;
    let mut installs = Vec::new();
    let mut proxies = if config.join("proxies.json").exists() {
        serde_json::from_slice::<ProxyStore>(&read_regular(config, Path::new("proxies.json"))?)?
    } else {
        ProxyStore::default()
    };
    let incoming = if config_stage.join("proxies.json").exists() {
        serde_json::from_slice::<ProxyStore>(&fs::read(config_stage.join("proxies.json"))?)?
    } else {
        ProxyStore::default()
    };
    let mut proxy_map = BTreeMap::new();
    for id in &contents.proxies {
        let mut proxy: ProxyEntry = incoming
            .proxies
            .iter()
            .find(|p| &p.id == id)
            .with_context(|| format!("ZIP 缺少绑定的代理 / ZIP is missing bound proxy: {id}"))?
            .clone();
        if proxies
            .proxies
            .iter()
            .any(|p| p.id.eq_ignore_ascii_case(id))
        {
            proxy.id = uuid::Uuid::new_v4().to_string();
        }
        proxy_map.insert(id.clone(), proxy.id.clone());
        proxies.proxies.push(proxy);
    }
    if !contents.proxies.is_empty() {
        let staged = stage.0.join("merged-proxies.json");
        fs::write(&staged, serde_json::to_vec_pretty(&proxies)?)?;
        installs.push((
            staged,
            config.join("proxies.json"),
            backup.join("config/proxies.json"),
        ));
    }
    let mut extension_map = BTreeMap::new();
    for id in &contents.extensions {
        let source = data_stage.join("extensions").join(id);
        anyhow::ensure!(
            source.is_dir(),
            "ZIP 缺少绑定的扩展 / ZIP is missing bound extension: {id}"
        );
        anyhow::ensure!(
            crate::extensions::manifest_root(&source)
                .join("manifest.json")
                .is_file(),
            "ZIP has no loadable bound extension: {id}"
        );
        let next = copy_dependency(
            &stage.0.join("extensions"),
            &source,
            &data.join("extensions"),
            id,
            "",
            &mut installs,
            &backup.join("data/extensions"),
        )?;
        extension_map.insert(id.clone(), next);
    }
    let mut fingerprint_map = BTreeMap::new();
    for id in &contents.fingerprints {
        let source = config_stage.join("fingerprints").join(format!("{id}.json"));
        if !source.exists() {
            continue;
        }
        let next = copy_dependency(
            &stage.0.join("fingerprints"),
            &source,
            &config.join("fingerprints"),
            id,
            ".json",
            &mut installs,
            &backup.join("config/fingerprints"),
        )?;
        if next != *id {
            let staged = stage.0.join("fingerprints").join(format!("{next}.json"));
            let mut value: serde_json::Value = serde_json::from_slice(&fs::read(&staged)?)?;
            if let Some(object) = value
                .as_object_mut()
                .filter(|o| o.contains_key("payload") && o.contains_key("id"))
            {
                object.insert("id".into(), next.clone().into());
                fs::write(&staged, serde_json::to_vec(&value)?)?;
            }
        }
        fingerprint_map.insert(id.clone(), next);
    }
    for (id, stored) in &mut contents.profiles {
        if let Some(bound) = &stored.meta.proxy_id {
            stored.meta.proxy_id = Some(proxy_map[bound].clone());
        }
        stored.meta.extensions = stored
            .meta
            .extensions
            .iter()
            .map(|id| extension_map[id].clone())
            .collect();
        if let Some(bound) = &stored.meta.gpu_preset_id {
            if let Some(next) = fingerprint_map.get(bound) {
                stored.meta.gpu_preset_id = Some(next.clone());
            }
        }
        let profile = data_stage.join("profiles").join(format!("{id}.json"));
        fs::write(&profile, serde_json::to_vec_pretty(stored)?)?;
        installs.push((
            profile,
            data.join("profiles").join(format!("{id}.json")),
            backup.join("data/profiles").join(format!("{id}.json")),
        ));
        let user_data = data_stage.join("user-data").join(id);
        fs::create_dir_all(&user_data)?;
        installs.push((
            user_data,
            data.join("user-data").join(id),
            backup.join("data/user-data").join(id),
        ));
    }
    anyhow::ensure!(
        archive_digest(path)? == expected_sha256,
        "ZIP changed; preview it again"
    );
    install_merge(&installs, config, data)?;
    Ok(ImportReport {
        files: filtered.plans.len(),
        bytes: filtered.plans.iter().map(|p| p.size).sum(),
        portable_cookie_profiles: portable_cookies.len(),
        integrity_verified: validation.integrity_verified,
        backup_path: backup
            .exists()
            .then(|| backup.to_string_lossy().into_owned()),
    })
}

#[cfg(test)]
mod tests;
