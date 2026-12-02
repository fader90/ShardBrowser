use super::*;
use serde_json::json;

struct Fixture {
    root: PathBuf,
    config: PathBuf,
    data: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "niuniu-profile-transfer-test-{}",
            uuid::Uuid::new_v4()
        ));
        let config = root.join("config");
        let data = root.join("data");
        fs::create_dir_all(&config).unwrap();
        fs::create_dir_all(&data).unwrap();
        Self { root, config, data }
    }
    fn write(&self, data: bool, name: &str, body: &[u8]) {
        let path = if data { &self.data } else { &self.config }.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, body).unwrap();
    }
    fn profile(&self, id: &str, dependencies: bool) {
        let profile = json!({"name": format!("Synthetic {id}"), "navigator":{"user_agent":"synthetic-test"}, "_meta": {
            "id":id,"proxy_id": if dependencies { Some("proxy-A") } else { None },
            "extensions":if dependencies {vec!["extension-A"]} else {vec![]},
            "gpu_preset_id":if dependencies {Some("fingerprint-A")} else {None}
        }});
        self.write(
            true,
            &format!("profiles/{id}.json"),
            &serde_json::to_vec(&profile).unwrap(),
        );
        self.write(
            true,
            &format!("user-data/{id}/Default/History"),
            format!("synthetic-history-{id}").as_bytes(),
        );
        self.write(
            true,
            &format!("user-data/{id}/Default/Local Storage/leveldb/000001.log"),
            b"synthetic-site-data",
        );
        self.write(
            true,
            &format!("user-data/{id}/Default/Cache/data"),
            b"synthetic-cache-excluded",
        );
    }
    fn dependencies(&self) {
        self.write(
            false,
            "proxies.json",
            &serde_json::to_vec(&json!({"proxies":[
                {"id":"proxy-A","name":"synthetic-A","kind":"http","host":"127.0.0.1","port":10001},
                {"id":"proxy-B","name":"synthetic-B","kind":"http","host":"127.0.0.1","port":10002}
            ]}))
            .unwrap(),
        );
        self.write(
            true,
            "extensions/extension-A/manifest.json",
            br#"{"name":"synthetic A","version":"1","manifest_version":3}"#,
        );
        self.write(
            true,
            "extensions/extension-B/manifest.json",
            br#"{"name":"synthetic B","version":"1","manifest_version":3}"#,
        );
        self.write(
            false,
            "fingerprints/fingerprint-A.json",
            br#"{"id":"fingerprint-A","payload":{"name":"synthetic-fingerprint"}}"#,
        );
        self.write(
            false,
            "fingerprints/fingerprint-B.json",
            br#"{"name":"unrelated synthetic fingerprint"}"#,
        );
    }
    fn export(&self, ids: &[&str]) -> PathBuf {
        let zip = self.root.join("selected.zip");
        export_at(
            &zip,
            &self.config,
            &self.data,
            &ids.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
        )
        .unwrap();
        zip
    }
    fn stored(&self, id: &str) -> StoredProfile {
        serde_json::from_slice(&fs::read(self.data.join(format!("profiles/{id}.json"))).unwrap())
            .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn merge(zip: &Path, target: &Fixture, overwrite: bool) -> Result<ImportReport> {
    merge_at(
        zip,
        &target.config,
        &target.data,
        overwrite,
        &archive_digest(zip)?,
    )
}

#[test]
fn empty_optional_bindings_roundtrip_without_changing_source_or_inline_fingerprint() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    let mut stored = source.stored("profile-A");
    stored.meta.proxy_id = Some(String::new());
    stored.meta.extensions.push(String::new());
    stored.meta.gpu_preset_id = Some(String::new());
    source.write(true, "profiles/profile-A.json", &serde_json::to_vec(&stored).unwrap());
    let original = fs::read(source.data.join("profiles/profile-A.json")).unwrap();
    let zip = source.export(&["profile-A"]);
    let validation = validate_archive(&zip).unwrap();
    let preview = preview_from_validation(&validation);
    assert_eq!(preview.profiles, 1);
    let exported = contents(&zip, &validation).unwrap();
    assert!(exported.profiles["profile-A"].meta.extensions.is_empty());
    assert!(exported.proxies.is_empty());
    assert!(exported.fingerprints.is_empty());
    let target = Fixture::new();
    merge(&zip, &target, false).unwrap();
    let imported = target.stored("profile-A");
    assert_eq!(imported.meta.proxy_id, None);
    assert!(imported.meta.extensions.is_empty());
    assert_eq!(imported.meta.gpu_preset_id, None);
    assert_eq!(imported.config, stored.config);
    assert_eq!(fs::read(source.data.join("profiles/profile-A.json")).unwrap(), original);
    assert_eq!(
        fs::read(target.data.join("user-data/profile-A/Default/History")).unwrap(),
        b"synthetic-history-profile-A"
    );
}

#[test]
fn contents_ignore_empty_extension_sentinel_but_reject_unsafe_extension_ids() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    let mut stored = source.stored("profile-A");
    stored.meta.extensions.push(String::new());

    let mut contents = Contents::default();
    contents.insert("profile-A".into(), stored).unwrap();
    assert!(contents.profiles["profile-A"].meta.extensions.is_empty());
    assert!(contents.extensions.is_empty());

    let mut invalid = source.stored("profile-A");
    invalid.meta.extensions.push("../escape".into());
    assert!(Contents::default()
        .insert("profile-A".into(), invalid)
        .is_err());
}

#[test]
fn unsafe_optional_bindings_still_reject_export() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    for id in ["../escape", " ", "bad/name"] {
        for fingerprint in [false, true] {
            let mut stored = source.stored("profile-A");
            stored.meta.proxy_id = None;
            stored.meta.gpu_preset_id = None;
            if fingerprint {
                stored.meta.gpu_preset_id = Some(id.into());
            } else {
                stored.meta.proxy_id = Some(id.into());
            }
            source.write(true, "profiles/profile-A.json", &serde_json::to_vec(&stored).unwrap());
            let path = source.root.join("invalid.zip");
            assert!(export_at(&path, &source.config, &source.data, &["profile-A".into()]).is_err());
            assert!(!path.exists());
        }
    }
}

#[test]
fn stale_extension_bindings_do_not_block_selected_zip_or_change_source_profiles() {
    let source = Fixture::new();
    source.dependencies();
    for id in ["profile-A", "profile-B"] {
        source.profile(id, false);
        let mut stored = source.stored(id);
        stored.meta.extensions = vec!["absent-extension".into(), "empty-extension".into()];
        if id == "profile-B" {
            stored.meta.extensions.push("extension-A".into());
        }
        source.write(true, &format!("profiles/{id}.json"), &serde_json::to_vec(&stored).unwrap());
    }
    source.write(true, "extensions/empty-extension/.added", b"synthetic-leftover");
    let originals: Vec<_> = ["profile-A", "profile-B"].iter().map(|id| {
        fs::read(source.data.join(format!("profiles/{id}.json"))).unwrap()
    }).collect();
    let zip = source.export(&["profile-A", "profile-B"]);
    let validation = validate_archive(&zip).unwrap();
    let exported = contents(&zip, &validation).unwrap();
    assert!(exported.profiles["profile-A"].meta.extensions.is_empty());
    assert_eq!(exported.profiles["profile-B"].meta.extensions, ["extension-A"]);
    assert_eq!(exported.extensions, BTreeSet::from(["extension-A".into()]));
    let archive = ZipArchive::new(File::open(&zip).unwrap()).unwrap();
    assert!(!archive.file_names().any(|name| name.contains("absent-extension") || name.contains("empty-extension")));
    assert!(archive.file_names().any(|name| name == "data/extensions/extension-A/manifest.json"));
    let target = Fixture::new();
    merge(&zip, &target, false).unwrap();
    assert!(target.stored("profile-A").meta.extensions.is_empty());
    assert_eq!(target.stored("profile-B").meta.extensions, ["extension-A"]);
    for (id, original) in ["profile-A", "profile-B"].iter().zip(originals) {
        assert_eq!(fs::read(source.data.join(format!("profiles/{id}.json"))).unwrap(), original);
        assert_eq!(fs::read(target.data.join(format!("user-data/{id}/Default/History"))).unwrap(), format!("synthetic-history-{id}").as_bytes());
    }
}

#[test]
fn invalid_extension_bindings_still_fail_without_replacing_an_existing_zip() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    for id in ["../invalid", "not-a-directory", "invalid-manifest"] {
        let mut stored = source.stored("profile-A");
        stored.meta.extensions = vec![id.into()];
        source.write(true, "profiles/profile-A.json", &serde_json::to_vec(&stored).unwrap());
        source.write(true, "extensions/not-a-directory", b"synthetic-file");
        fs::create_dir_all(source.data.join("extensions/invalid-manifest/manifest.json")).unwrap();
        let zip = source.root.join("existing.zip");
        fs::write(&zip, b"synthetic-previous-export").unwrap();
        assert!(export_at(&zip, &source.config, &source.data, &["profile-A".into()]).is_err());
        assert_eq!(fs::read(&zip).unwrap(), b"synthetic-previous-export");
    }
}

#[cfg(unix)]
#[test]
fn dangling_extension_symlinks_are_not_treated_as_missing_bindings() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    fs::create_dir_all(source.data.join("extensions")).unwrap();
    std::os::unix::fs::symlink(source.root.join("absent"), source.data.join("extensions/dangling")).unwrap();
    source.write(true, "extensions/manifest-link/.added", b"synthetic-leftover");
    std::os::unix::fs::symlink(source.root.join("absent-manifest"), source.data.join("extensions/manifest-link/manifest.json")).unwrap();
    for id in ["dangling", "manifest-link"] {
        let mut stored = source.stored("profile-A");
        stored.meta.extensions = vec![id.into()];
        source.write(true, "profiles/profile-A.json", &serde_json::to_vec(&stored).unwrap());
        let zip = source.root.join("symlink.zip");
        assert!(export_at(&zip, &source.config, &source.data, &["profile-A".into()]).is_err());
        assert!(!zip.exists());
    }
}

#[test]
fn selected_zip_contains_exactly_one_profile_and_only_its_dependencies() {
    let source = Fixture::new();
    source.dependencies();
    source.profile("profile-A", true);
    source.profile("profile-B", false);
    source.write(
        false,
        "settings.json",
        br#"{"api_secret":"synthetic-not-for-export"}"#,
    );
    source.write(false, "license.json", b"synthetic-license-not-for-export");
    source.write(
        true,
        "trash/profile-B.zip",
        b"synthetic-trash-not-for-export",
    );
    let zip = source.export(&["profile-A"]);
    let validated = validate_archive(&zip).unwrap();
    assert_eq!(validated.version, 5);
    assert_eq!(validated.profile_ids.unwrap(), ["profile-A"]);
    let mut archive = ZipArchive::new(File::open(zip).unwrap()).unwrap();
    let names: Vec<_> = archive.file_names().map(str::to_string).collect();
    assert!(names.contains(&"data/profiles/profile-A.json".into()));
    assert!(names.contains(&"data/user-data/profile-A/Default/History".into()));
    assert!(names.contains(&"portable/cookies/profile-A.json".into()));
    assert!(names.contains(&"data/extensions/extension-A/manifest.json".into()));
    assert!(!names.iter().any(|n| n.contains("profile-B")
        || n.contains("extension-B")
        || n.contains("fingerprint-B")
        || n.contains("Cache/")
        || n.contains("settings")
        || n.contains("license")
        || n.contains("trash")));
    let proxies: ProxyStore =
        serde_json::from_reader(archive.by_name("config/proxies.json").unwrap()).unwrap();
    assert_eq!(proxies.proxies.len(), 1);
    assert_eq!(proxies.proxies[0].id, "proxy-A");
}

#[test]
fn empty_invalid_duplicate_and_missing_selection_never_fall_back_to_all() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    for ids in [
        vec![],
        vec!["../escape".into()],
        vec!["profile-A".into(), "PROFILE-A".into()],
        vec!["missing".into()],
    ] {
        let path = source.root.join("invalid.zip");
        assert!(export_at(&path, &source.config, &source.data, &ids).is_err());
        assert!(!path.exists());
    }
}

#[test]
fn merge_preserves_other_accounts_global_settings_trash_and_dependency_bindings() {
    let source = Fixture::new();
    source.dependencies();
    source.profile("profile-A", true);
    source.profile("profile-B", false);
    let zip = source.export(&["profile-A"]);
    let target = Fixture::new();
    target.profile("profile-C", true);
    target.dependencies();
    target.write(false, "settings.json", b"synthetic-target-settings");
    target.write(false, "license.json", b"synthetic-target-license");
    target.write(true, "trash/profile-C.zip", b"synthetic-target-trash");
    let old_profile = fs::read(target.data.join("profiles/profile-C.json")).unwrap();
    let old_proxy = fs::read(target.config.join("proxies.json")).unwrap();
    let report = merge(&zip, &target, false).unwrap();
    assert!(report.backup_path.is_some());
    assert_eq!(
        fs::read(target.data.join("profiles/profile-C.json")).unwrap(),
        old_profile
    );
    assert_eq!(
        fs::read(target.config.join("settings.json")).unwrap(),
        b"synthetic-target-settings"
    );
    assert_eq!(
        fs::read(target.config.join("license.json")).unwrap(),
        b"synthetic-target-license"
    );
    assert_eq!(
        fs::read(target.data.join("trash/profile-C.zip")).unwrap(),
        b"synthetic-target-trash"
    );
    assert!(!target.data.join("profiles/profile-B.json").exists());
    let imported = target.stored("profile-A");
    assert_ne!(imported.meta.proxy_id.as_deref(), Some("proxy-A"));
    assert_ne!(imported.meta.extensions, ["extension-A"]);
    assert_ne!(
        imported.meta.gpu_preset_id.as_deref(),
        Some("fingerprint-A")
    );
    let proxies: ProxyStore =
        serde_json::from_slice(&fs::read(target.config.join("proxies.json")).unwrap()).unwrap();
    let old: ProxyStore = serde_json::from_slice(&old_proxy).unwrap();
    assert_eq!(proxies.proxies.len(), 3);
    assert_eq!(
        serde_json::to_value(&proxies.proxies[..2]).unwrap(),
        serde_json::to_value(old.proxies).unwrap()
    );
    assert!(target
        .data
        .join("extensions")
        .join(&imported.meta.extensions[0])
        .join("manifest.json")
        .exists());
    let fingerprint: serde_json::Value = serde_json::from_slice(
        &fs::read(
            target
                .config
                .join("fingerprints")
                .join(format!("{}.json", imported.meta.gpu_preset_id.unwrap())),
        )
        .unwrap(),
    )
    .unwrap();
    assert_ne!(fingerprint["id"], "fingerprint-A");
    assert_eq!(
        fs::read(target.data.join("user-data/profile-A/Default/History")).unwrap(),
        b"synthetic-history-profile-A"
    );
}

#[test]
fn existing_profile_requires_consent_and_only_that_profile_is_replaced_with_backup() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    let zip = source.export(&["profile-A"]);
    let target = Fixture::new();
    target.profile("profile-A", false);
    target.profile("profile-C", false);
    target.write(
        true,
        "user-data/profile-A/Default/History",
        b"synthetic-old-A",
    );
    assert!(merge(&zip, &target, false).is_err());
    assert_eq!(
        fs::read(target.data.join("user-data/profile-A/Default/History")).unwrap(),
        b"synthetic-old-A"
    );
    let report = merge(&zip, &target, true).unwrap();
    assert_eq!(
        fs::read(target.data.join("user-data/profile-A/Default/History")).unwrap(),
        b"synthetic-history-profile-A"
    );
    let backup = PathBuf::from(report.backup_path.unwrap());
    assert_eq!(
        fs::read(backup.join("data/user-data/profile-A/Default/History")).unwrap(),
        b"synthetic-old-A"
    );
    assert_eq!(
        fs::read(target.data.join("user-data/profile-C/Default/History")).unwrap(),
        b"synthetic-history-profile-C"
    );
    let _ = fs::remove_dir_all(backup);
}

fn rewrite_archive(
    path: &Path,
    version: u64,
    extra: Option<(&str, &[u8])>,
    profile_ids: Option<Vec<String>>,
) {
    let mut old = ZipArchive::new(File::open(path).unwrap()).unwrap();
    let mut entries = Vec::new();
    for i in 0..old.len() {
        let mut entry = old.by_index(i).unwrap();
        if entry.name() == "manifest.json" {
            continue;
        }
        let mut body = Vec::new();
        entry.read_to_end(&mut body).unwrap();
        entries.push((entry.name().to_string(), body));
    }
    drop(old);
    if let Some((name, bytes)) = extra {
        entries.push((name.into(), bytes.to_vec()));
    }
    let mut zip = ZipWriter::new(File::create(path).unwrap());
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut files = Vec::new();
    for (name, body) in entries {
        add_bytes(&mut zip, name, &body, opts, &mut files).unwrap();
    }
    let manifest = WorkspaceManifest {
        format: "shardx-workspace".into(),
        version,
        compression: Some("deflate".into()),
        files: if version >= 4 { Some(files) } else { None },
        scope: profile_ids.as_ref().map(|_| "profiles".into()),
        profile_ids,
    };
    zip.start_file("manifest.json", opts).unwrap();
    zip.write_all(&serde_json::to_vec(&manifest).unwrap())
        .unwrap();
    zip.finish().unwrap();
}

#[test]
fn scoped_zip_rejects_foreign_profiles_cookies_trash_global_settings_and_unbound_extensions() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    for path in [
        "data/profiles/profile-B.json",
        "data/user-data/profile-B/Default/History",
        "portable/cookies/profile-B.json",
        "data/trash/other.json",
        "config/settings.json",
        "data/extensions/unbound/manifest.json",
    ] {
        let zip = source.export(&["profile-A"]);
        rewrite_archive(&zip, 5, Some((path, b"{}")), Some(vec!["profile-A".into()]));
        assert!(validate_archive(&zip).is_err(), "accepted {path}");
    }
}

#[test]
fn legacy_full_archives_merge_without_restoring_global_config_or_trash() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    for version in [1, 2, 3, 4] {
        let zip = source.export(&["profile-A"]);
        rewrite_archive(
            &zip,
            version,
            Some(("config/settings.json", b"synthetic-source-settings")),
            None,
        );
        let target = Fixture::new();
        target.profile("profile-C", false);
        target.write(false, "settings.json", b"synthetic-target-settings");
        merge(&zip, &target, false).unwrap();
        assert_eq!(
            fs::read(target.config.join("settings.json")).unwrap(),
            b"synthetic-target-settings"
        );
        assert!(target.data.join("profiles/profile-A.json").exists());
        assert!(target.data.join("profiles/profile-C.json").exists());
    }
}

#[test]
fn zip_changed_since_preview_is_rejected_before_destination_changes() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    let zip = source.export(&["profile-A"]);
    let digest = archive_digest(&zip).unwrap();
    rewrite_archive(&zip, 4, Some(("config/settings.json", b"changed")), None);
    let target = Fixture::new();
    target.profile("profile-C", false);
    assert!(merge_at(&zip, &target.config, &target.data, true, &digest).is_err());
    assert!(!target.data.join("profiles/profile-A.json").exists());
    assert!(target.data.join("profiles/profile-C.json").exists());
}

#[test]
fn browsing_history_sqlite_roundtrip_preserves_urls_titles_visits_and_unselected_profiles() {
    let source = Fixture::new();
    source.profile("history-A", false);
    let history = source.data.join("user-data/history-A/Default/History");
    fs::remove_file(&history).unwrap();
    let connection = rusqlite::Connection::open(&history).unwrap();
    connection.execute_batch("PRAGMA journal_mode=WAL;
        CREATE TABLE urls(id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, last_visit_time INTEGER);
        CREATE TABLE visits(id INTEGER PRIMARY KEY, url INTEGER, visit_time INTEGER, from_visit INTEGER, transition INTEGER);
        INSERT INTO urls VALUES(1,'https://example.com/history-one','History one',2,13440500000000000);
        INSERT INTO urls VALUES(2,'https://example.org/history-two','浏览记录二',1,13440500001000000);
        INSERT INTO visits VALUES(1,1,13440500000000000,0,1);
        INSERT INTO visits VALUES(2,1,13440500000500000,1,0);
        INSERT INTO visits VALUES(3,2,13440500001000000,2,1);").unwrap();
    connection.close().unwrap();
    let bytes = fs::read(&history).unwrap();
    let zip = source.export(&["history-A"]);
    let target = Fixture::new();
    target.profile("unselected-B", false);
    let unrelated = target.data.join("user-data/unselected-B/Default/History");
    let unrelated_bytes = fs::read(&unrelated).unwrap();
    let report = merge(&zip, &target, false).unwrap();
    assert!(report.integrity_verified);
    let imported = target.data.join("user-data/history-A/Default/History");
    assert_eq!(fs::read(&imported).unwrap(), bytes);
    let db = rusqlite::Connection::open_with_flags(&imported, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    assert_eq!(db.query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0)).unwrap(), "ok");
    assert_eq!(db.query_row("SELECT COUNT(*) FROM visits", [], |row| row.get::<_, i64>(0)).unwrap(), 3);
    assert_eq!(db.query_row("SELECT title FROM urls WHERE id=2", [], |row| row.get::<_, String>(0)).unwrap(), "浏览记录二");
    assert_eq!(db.query_row("SELECT last_visit_time FROM urls WHERE id=1", [], |row| row.get::<_, i64>(0)).unwrap(), 13440500000000000);
    assert_eq!(fs::read(&unrelated).unwrap(), unrelated_bytes);
}

#[test]
fn portable_cookie_roundtrip_uses_real_sqlite_without_accessing_user_data() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    let cookie: cookies::Cookie = serde_json::from_value(json!({"domain":".synthetic.invalid","name":"session","value":"synthetic-test-cookie-only","path":"/","secure":true,"http_only":true})).unwrap();
    cookies::import_into_dir(&source.data.join("user-data/profile-A"), &[cookie], true).unwrap();
    let zip = source.export(&["profile-A"]);
    let target = Fixture::new();
    assert_eq!(
        merge(&zip, &target, false)
            .unwrap()
            .portable_cookie_profiles,
        1
    );
    let actual = cookies::export_from_dir(&target.data.join("user-data/profile-A")).unwrap();
    assert_eq!(actual.len(), 1);
    assert_eq!(actual[0].value, "synthetic-test-cookie-only");
}

fn replace_portable_cookie_fixture(zip: &Path, cookies: serde_json::Value) {
    let mut archive = ZipArchive::new(File::open(zip).unwrap()).unwrap();
    let mut entries = Vec::new();
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).unwrap();
        if entry.name() == "manifest.json" {
            continue;
        }
        let mut body = Vec::new();
        entry.read_to_end(&mut body).unwrap();
        if entry.name() == "portable/cookies/profile-A.json" {
            body = serde_json::to_vec(&cookies).unwrap();
        }
        entries.push((entry.name().to_string(), body));
    }
    drop(archive);
    let mut writer = ZipWriter::new(File::create(zip).unwrap());
    let opts = SimpleFileOptions::default();
    let mut files = Vec::new();
    for (name, body) in entries {
        add_bytes(&mut writer, name, &body, opts, &mut files).unwrap();
    }
    write_manifest(&mut writer, files, &["profile-A".into()], opts).unwrap();
    writer.finish().unwrap();
}

#[test]
fn archived_cookies_that_expire_in_transit_do_not_block_profile_merge() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    let zip = source.export(&["profile-A"]);
    replace_portable_cookie_fixture(&zip, json!([
        {"domain":".example.com","name":"valid","value":"synthetic-valid","expires":4102444800.0,"secure":true},
        {"domain":".example.com","name":"expired","value":"synthetic-expired","expires":1.0,"secure":true},
        {"domain":".example.com","name":"session","value":"synthetic-session","secure":true}
    ]));
    let original = fs::read(&zip).unwrap();
    let target = Fixture::new();
    target.profile("unselected", false);
    let unrelated = fs::read(target.data.join("profiles/unselected.json")).unwrap();
    let report = merge(&zip, &target, false).unwrap();
    assert!(report.integrity_verified);
    assert_eq!(report.portable_cookie_profiles, 1);
    let actual = cookies::export_from_dir(&target.data.join("user-data/profile-A")).unwrap();
    assert_eq!(actual.len(), 2);
    assert!(!actual.iter().any(|c| c.name == "expired"));
    assert_eq!(fs::read(target.data.join("profiles/unselected.json")).unwrap(), unrelated);
    assert_eq!(fs::read(target.data.join("user-data/profile-A/Default/History")).unwrap(), b"synthetic-history-profile-A");
    assert_eq!(fs::read(zip).unwrap(), original);
}

#[test]
fn invalid_archived_cookies_leave_existing_profiles_and_history_unchanged() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    let zip = source.export(&["profile-A"]);
    replace_portable_cookie_fixture(&zip, json!([
        {"domain":".example.com","name":"valid","value":"synthetic-valid","secure":true},
        {"domain":".example.com","name":"invalid","value":"synthetic-invalid","expires":-2.0,"secure":true}
    ]));
    let target = Fixture::new();
    target.profile("profile-A", false);
    target.write(true, "user-data/profile-A/Default/History", b"destination-history");
    let profile = fs::read(target.data.join("profiles/profile-A.json")).unwrap();
    assert!(merge(&zip, &target, true).is_err());
    assert_eq!(fs::read(target.data.join("profiles/profile-A.json")).unwrap(), profile);
    assert_eq!(fs::read(target.data.join("user-data/profile-A/Default/History")).unwrap(), b"destination-history");
}

#[test]
#[ignore = "requires NIUNIU_TEST_PROFILE_ARCHIVE; imports into a disposable directory"]
fn external_profile_archive_merges_with_live_portable_cookies() {
    let zip = PathBuf::from(std::env::var_os("NIUNIU_TEST_PROFILE_ARCHIVE").expect("NIUNIU_TEST_PROFILE_ARCHIVE"));
    let validation = validate_archive(&zip).unwrap();
    let portable = read_portable_cookies(&zip, &validation).unwrap();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64();
    let target = Fixture::new();
    let report = merge(&zip, &target, false).unwrap();
    assert!(report.integrity_verified || validation.version < 3);
    assert_eq!(report.portable_cookie_profiles, portable.len());
    let mut total = 0;
    for (id, input) in portable {
        let expected: Vec<_> = input.iter().filter(|c| c.expires.is_none_or(|v| v == 0.0 || v == -1.0 || v > now)).collect();
        let actual = cookies::export_from_dir(&target.data.join("user-data").join(id)).unwrap();
        assert_eq!(actual.len(), expected.len());
        for cookie in actual {
            assert!(expected.iter().any(|c| c.domain.trim().eq_ignore_ascii_case(&cookie.domain) && c.name == cookie.name && c.path == cookie.path && c.value == cookie.value && c.secure == cookie.secure && c.http_only == cookie.http_only));
        }
        total += expected.len();
    }
    println!("External archive import: {} files; {} portable profiles; {total} live cookies; integrity={}", report.files, report.portable_cookie_profiles, report.integrity_verified);
}

#[test]
fn failed_install_rolls_back_all_preceding_changes() {
    let target = Fixture::new();
    target.write(false, "one.json", b"old-one");
    target.write(false, "two.json", b"old-two");
    let first = target.root.join("new-one");
    fs::write(&first, b"new-one").unwrap();
    let backup = target.root.join("rollback-backup");
    let installs = vec![
        (
            first,
            target.config.join("one.json"),
            backup.join("one.json"),
        ),
        (
            target.root.join("missing-source"),
            target.config.join("two.json"),
            backup.join("two.json"),
        ),
    ];
    assert!(install_merge(&installs, &target.config, &target.data).is_err());
    assert_eq!(
        fs::read(target.config.join("one.json")).unwrap(),
        b"old-one"
    );
    assert_eq!(
        fs::read(target.config.join("two.json")).unwrap(),
        b"old-two"
    );
}

#[cfg(unix)]
#[test]
fn symlink_source_and_destination_are_rejected_without_modifying_targets() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    let zip = source.export(&["profile-A"]);
    let target = Fixture::new();
    let outside = target.root.join("untouched");
    fs::write(&outside, b"untouched").unwrap();
    fs::create_dir_all(target.data.join("profiles")).unwrap();
    std::os::unix::fs::symlink(&outside, target.data.join("profiles/profile-A.json")).unwrap();
    assert!(merge(&zip, &target, true).is_err());
    assert_eq!(fs::read(outside).unwrap(), b"untouched");
    source.write(true, "profiles/profile-B.json", b"{}");
    fs::remove_file(source.data.join("profiles/profile-B.json")).unwrap();
    std::os::unix::fs::symlink(
        source.data.join("profiles/profile-A.json"),
        source.data.join("profiles/profile-B.json"),
    )
    .unwrap();
    assert!(export_at(
        &source.root.join("bad.zip"),
        &source.config,
        &source.data,
        &["profile-B".into()]
    )
    .is_err());
}

#[test]
fn unicode_and_dotted_library_ids_remain_portable() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    let mut stored = source.stored("profile-A");
    stored.meta.gpu_preset_id = Some("自定义 GPU.v1".into());
    source.write(
        true,
        "profiles/profile-A.json",
        &serde_json::to_vec(&stored).unwrap(),
    );
    source.write(
        false,
        "fingerprints/自定义 GPU.v1.json",
        br#"{"payload":{"name":"synthetic"}}"#,
    );
    let zip = source.export(&["profile-A"]);
    let target = Fixture::new();
    merge(&zip, &target, false).unwrap();
    assert_eq!(
        target.stored("profile-A").meta.gpu_preset_id,
        stored.meta.gpu_preset_id
    );
    assert!(target
        .config
        .join("fingerprints/自定义 GPU.v1.json")
        .is_file());
}

#[test]
fn v5_rejects_missing_cookie_and_dependency_payloads() {
    let source = Fixture::new();
    source.dependencies();
    source.profile("profile-A", true);
    for missing in [
        "portable/cookies/profile-A.json",
        "config/proxies.json",
        "config/fingerprints/fingerprint-A.json",
        "data/extensions/extension-A/manifest.json",
    ] {
        let zip = source.export(&["profile-A"]);
        let mut archive = ZipArchive::new(File::open(&zip).unwrap()).unwrap();
        let mut entries = Vec::new();
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).unwrap();
            if entry.name() == "manifest.json" || entry.name() == missing {
                continue;
            }
            let mut body = Vec::new();
            entry.read_to_end(&mut body).unwrap();
            entries.push((entry.name().to_string(), body));
        }
        drop(archive);
        let mut writer = ZipWriter::new(File::create(&zip).unwrap());
        let opts = SimpleFileOptions::default();
        let mut files = Vec::new();
        for (name, body) in entries {
            add_bytes(&mut writer, name, &body, opts, &mut files).unwrap();
        }
        write_manifest(&mut writer, files, &["profile-A".into()], opts).unwrap();
        writer.finish().unwrap();
        assert!(
            validate_archive(&zip).is_err(),
            "accepted missing {missing}"
        );
    }
}

#[test]
fn empty_legacy_workspace_can_be_inspected_but_not_merge_imported() {
    let source = Fixture::new();
    let zip = source.root.join("empty.zip");
    let mut writer = ZipWriter::new(File::create(&zip).unwrap());
    writer
        .start_file("manifest.json", SimpleFileOptions::default())
        .unwrap();
    writer
        .write_all(br#"{"format":"shardx-workspace","version":1}"#)
        .unwrap();
    writer.finish().unwrap();
    let validation = validate_archive(&zip).unwrap();
    assert!(contents(&zip, &validation).unwrap().profiles.is_empty());
    let target = Fixture::new();
    target.profile("unchanged", false);
    assert!(merge(&zip, &target, true).is_err());
    assert!(target.data.join("profiles/unchanged.json").is_file());
}

#[cfg(unix)]
#[test]
fn dangling_destination_symlink_is_not_overwritten() {
    let source = Fixture::new();
    source.profile("profile-A", false);
    let zip = source.export(&["profile-A"]);
    let target = Fixture::new();
    fs::create_dir_all(target.data.join("profiles")).unwrap();
    let destination = target.data.join("profiles/profile-A.json");
    std::os::unix::fs::symlink(target.root.join("absent"), &destination).unwrap();
    assert!(merge(&zip, &target, true).is_err());
    assert!(fs::symlink_metadata(destination)
        .unwrap()
        .file_type()
        .is_symlink());
}

#[test]
fn selection_reservations_do_not_block_unselected_profiles() {
    let tracker = process::Tracker::new();
    let selected = tracker.reserve("profile-A").unwrap();
    assert!(tracker.reserve("profile-A").is_err());
    assert!(tracker.reserve("profile-B").is_ok());
    assert!(tracker.reserve_exclusive().is_err());
    drop(selected);
    assert!(tracker.reserve_exclusive().is_ok());
}

#[test]
fn single_outer_folder_extension_roundtrips_like_the_extension_library() {
    let source = Fixture::new();
    source.dependencies();
    source.profile("profile-A", true);
    let extension = source.data.join("extensions/extension-A");
    fs::create_dir_all(extension.join("outer-folder")).unwrap();
    fs::rename(
        extension.join("manifest.json"),
        extension.join("outer-folder/manifest.json"),
    )
    .unwrap();
    let zip = source.export(&["profile-A"]);
    let target = Fixture::new();
    merge(&zip, &target, false).unwrap();
    let imported = target.stored("profile-A");
    let root = target
        .data
        .join("extensions")
        .join(&imported.meta.extensions[0]);
    assert_eq!(
        crate::extensions::manifest_root(&root),
        root.join("outer-folder")
    );
    assert!(root.join("outer-folder/manifest.json").is_file());
}
