use super::*;
use serde_json::{json, Value};

fn manifest() -> RemoteManifest {
    RemoteManifest::from_value(
        &serde_json::from_str::<Value>(include_str!("../../../runtime.json")).unwrap(),
    )
}

fn profile(platform: &str) -> Value {
    json!({
        "name": "Existing customer",
        "navigator": {
            "platform": platform,
            "user_agent": "Mozilla/5.0 Chrome/152.0.0.0 Safari/537.36",
            "platform_version": "custom-os"
        },
        "client_hints": {"brand_full_version": "152.0.7977.65", "custom": "keep"},
        "tls": {"signature_algorithms": [1], "shuffle_extensions": true},
        "_meta": {"id": "keep-id", "proxy_id": "bound-proxy", "tags": ["customer"]},
        "extensions": ["embedded-assistant"],
        "custom": {"nested": [1, 2, 3]}
    })
}

fn selected<'a>(cfg: &Value, m: &'a RemoteManifest) -> &'a str {
    profile_chromium_version(
        cfg,
        m.chromium_version.as_deref().unwrap(),
        m.android_chromium_version.as_deref(),
        m.desktop_chromium_versions.as_ref(),
    )
}

#[test]
fn launch_aligns_legacy_ua_and_hints_with_the_actual_pinned_engine() {
    let original = profile("macOS");
    let mut launched = original.clone();
    assert!(align_browser_version(launched.as_object_mut().unwrap(), "158.0.8127.36"));
    assert_eq!(launched["navigator"]["user_agent"], "Mozilla/5.0 Chrome/158.0.0.0 Safari/537.36");
    assert_eq!(launched["client_hints"]["brand_version"], "158");
    assert_eq!(launched["client_hints"]["brand_full_version"], "158.0.8127.36");
    assert_eq!(launched["client_hints"]["chrome_build"], 8127);
    assert_eq!(launched["client_hints"]["chrome_patch"], 36);
    assert_eq!(launched["navigator"]["platform_version"], original["navigator"]["platform_version"]);
    for field in ["_meta", "extensions", "custom", "tls"] {
        assert_eq!(launched[field], original[field], "{field}");
    }
    assert_eq!(launched["client_hints"]["custom"], "keep");
    assert_eq!(original["navigator"]["user_agent"], "Mozilla/5.0 Chrome/152.0.0.0 Safari/537.36");
    assert!(!align_browser_version(launched.as_object_mut().unwrap(), "158.0.8127.36"));
}

#[test]
fn launch_version_alignment_preserves_mobile_platform_and_rejects_bad_versions() {
    let mut mobile = json!({"navigator": {
        "user_agent": "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/152.0.0.0 Mobile Safari/537.36",
        "platform": "Linux armv8l"
    }, "client_hints": {"mobile": true, "platform": "Android"}});
    assert!(align_browser_version(mobile.as_object_mut().unwrap(), "158.0.8127.36"));
    assert!(mobile["navigator"]["user_agent"].as_str().unwrap().contains("Android 16"));
    assert!(mobile["navigator"]["user_agent"].as_str().unwrap().contains(" Mobile "));
    assert_eq!(mobile["client_hints"]["mobile"], true);
    for invalid in ["", "158", "158.0.1", "158.0.bad.1", "158.0.1.4294967296", "158.0.1.2 extra"] {
        let before = mobile.clone();
        assert!(!align_browser_version(mobile.as_object_mut().unwrap(), invalid));
        assert_eq!(mobile, before);
    }
    let mut custom = json!({"navigator":{"user_agent":"custom-agent"},"custom":true});
    let before = custom.clone();
    assert!(!align_browser_version(custom.as_object_mut().unwrap(), "158.0.8127.36"));
    assert_eq!(custom, before);
}

#[test]
fn parses_new_fields_and_keeps_old_manifests_supported() {
    let m = manifest();
    assert_eq!(m.chromium_version.as_deref(), Some(CHROMIUM_VERSION));
    assert_eq!(m.engine_build.as_deref(), Some("4"));
    assert_eq!(m.android_chromium_version.as_deref(), Some("158.0.8127.42"));
    let old = RemoteManifest::from_value(&json!({
        "chromium_version": "152.0.7977.65", "engine_build": 4,
        "archives": {"browser.zip": "hash", "invalid": false}
    }));
    assert_eq!(old.engine_build.as_deref(), Some("4"));
    assert_eq!(old.archives.len(), 1);
    assert!(old.android_chromium_version.is_none());
    assert_eq!(selected(&profile("Windows"), &old), "152.0.7977.65");
    let malformed = RemoteManifest::from_value(&json!({
        "desktop_chromium_versions": {"Windows": false, "Linux": "158.0.8127.36"},
        "archives": null
    }));
    assert_eq!(malformed.desktop_chromium_versions.unwrap().len(), 1);
    assert!(malformed.archives.is_empty());
}

#[test]
fn chooses_each_desktop_build_and_matches_all_three_mobile_signals() {
    let m = manifest();
    for (os, version) in [
        ("macOS", "158.0.8127.37"),
        ("Windows", "158.0.8127.37"),
        ("Linux", "158.0.8127.36"),
        ("unknown", "158.0.8127.36"),
    ] {
        assert_eq!(selected(&profile(os), &m), version, "{os}");
    }
    for cfg in [
        json!({"client_hints": {"mobile": true}}),
        json!({"client_hints": {"platform": "Android"}}),
        json!({"navigator": {"platform": "Linux armv8l", "user_agent": "Mozilla/5.0 (Android 16)"}}),
    ] {
        assert_eq!(selected(&cfg, &m), "158.0.8127.42");
    }
    assert_eq!(
        selected(&json!({"navigator": {"platform": "Linux armv8l"}}), &m),
        CHROMIUM_VERSION
    );
}

#[test]
fn ignores_malformed_or_other_major_platform_overrides() {
    for bad in [
        "159.0.8127.42",
        "158.0.bad.42",
        "158.0.42",
        "",
        "158.0.1.-1",
        "158.0.1.4294967296",
    ] {
        let m = RemoteManifest::from_value(&json!({
            "chromium_version": CHROMIUM_VERSION,
            "android_chromium_version": bad,
            "desktop_chromium_versions": {"Windows": bad}
        }));
        assert_eq!(selected(&profile("Windows"), &m), CHROMIUM_VERSION);
        assert_eq!(
            selected(&json!({"client_hints": {"mobile": true}}), &m),
            CHROMIUM_VERSION
        );
    }
}

#[test]
fn migration_signature_is_stable_and_includes_new_rules_and_all_descriptors() {
    let m = manifest();
    let base = migration_signature(CHROMIUM_VERSION, &m);
    // Revision 2 must invalidate the first batch's migration marker.
    assert!(base.contains("|niuniu-m2|"));
    assert_ne!(base, base.replace("|niuniu-m2|", "|niuniu-m1|"));
    let reordered = RemoteManifest::from_value(&json!({
        "chromium_version": CHROMIUM_VERSION,
        "desktop_chromium_versions": {"Linux": "158.0.8127.36", "Windows": "158.0.8127.37", "macOS": "158.0.8127.37"}
    }));
    let same = RemoteManifest::from_value(&json!({
        "chromium_version": CHROMIUM_VERSION,
        "desktop_chromium_versions": {"macOS": "158.0.8127.37", "Windows": "158.0.8127.37", "Linux": "158.0.8127.36"}
    }));
    assert_eq!(
        migration_signature(CHROMIUM_VERSION, &reordered),
        migration_signature(CHROMIUM_VERSION, &same)
    );
    let source: Value = serde_json::from_str(include_str!("../../../runtime.json")).unwrap();
    for (field, value) in [
        ("engine_build", json!("5")),
        ("android_chromium_version", json!("158.0.8127.43")),
        (
            "desktop_chromium_versions",
            json!({"Windows": "158.0.8127.38"}),
        ),
        ("grease_brand", json!("different")),
        ("tls", json!({"cipher_suites": [1]})),
    ] {
        let mut changed = source.clone();
        changed[field] = value;
        assert_ne!(
            base,
            migration_signature(CHROMIUM_VERSION, &RemoteManifest::from_value(&changed)),
            "{field}"
        );
    }
    // Both startup and install call this exact helper; the old install signature
    // omitted engine_build and oscillated against the startup signature.
    assert_ne!(base, format!("{CHROMIUM_VERSION}||||"));
}

#[test]
fn migrates_only_version_fields_and_is_idempotent_on_isolated_profile_copies() {
    struct TempDir(PathBuf);
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let dir =
        TempDir(std::env::temp_dir().join(format!("niuniu-migration-{}", uuid::Uuid::new_v4())));
    fs::create_dir_all(&dir.0).unwrap();
    let m = manifest();
    let mut inputs = Vec::new();
    for (index, os) in ["Windows", "macOS", "Linux", "Android"].iter().enumerate() {
        let mut p = profile(os);
        if *os == "Android" {
            p["client_hints"]["mobile"] = json!(true);
        }
        fs::write(
            dir.0.join(format!("{index}.json")),
            serde_json::to_vec(&p).unwrap(),
        )
        .unwrap();
        inputs.push(p);
    }
    fs::write(dir.0.join("malformed.json"), b"{unfinished").unwrap();
    fs::write(dir.0.join("unrelated.txt"), b"do not change").unwrap();
    fs::write(dir.0.join("empty.json"), b"{}").unwrap();
    let migrate = || {
        migrate_dir_to(
            &dir.0,
            CHROMIUM_VERSION,
            m.grease_brand.as_deref(),
            m.grease_version.as_deref(),
            m.tls.as_ref(),
            m.android_chromium_version.as_deref(),
            m.desktop_chromium_versions.as_ref(),
        )
        .unwrap()
    };
    assert_eq!(migrate(), 4);
    let mut first_bytes = Vec::new();
    for (i, old) in inputs.iter().enumerate() {
        let bytes = fs::read(dir.0.join(format!("{i}.json"))).unwrap();
        let after: Value = serde_json::from_slice(&bytes).unwrap();
        let version = selected(old, &m);
        assert_eq!(after["client_hints"]["brand_full_version"], version);
        assert_eq!(
            after["client_hints"]["chrome_patch"],
            version.rsplit('.').next().unwrap().parse::<i64>().unwrap()
        );
        assert!(after["navigator"]["user_agent"]
            .as_str()
            .unwrap()
            .contains("Chrome/158.0.0.0"));
        for key in ["name", "_meta", "custom", "extensions"] {
            assert_eq!(after[key], old[key], "{key}");
        }
        assert_eq!(after["navigator"]["platform_version"], "custom-os");
        assert_eq!(after["client_hints"]["custom"], "keep");
        assert_eq!(after["tls"]["shuffle_extensions"], true);
        first_bytes.push(bytes);
    }
    assert_eq!(migrate(), 0);
    for (i, bytes) in first_bytes.iter().enumerate() {
        assert_eq!(&fs::read(dir.0.join(format!("{i}.json"))).unwrap(), bytes);
    }
    assert_eq!(
        fs::read(dir.0.join("malformed.json")).unwrap(),
        b"{unfinished"
    );
    assert_eq!(
        fs::read(dir.0.join("unrelated.txt")).unwrap(),
        b"do not change"
    );
    assert_eq!(fs::read(dir.0.join("empty.json")).unwrap(), b"{}");
}
