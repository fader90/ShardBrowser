use super::*;

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("niuniu-widevine-hint-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn writes_the_linux_cdm_hint_idempotently_for_an_existing_version() {
    let dir = TempDir::new();
    let root = dir.0.join("WidevineCdm");
    let versioned = root.join("4.10.3112.0");
    std::fs::create_dir_all(&versioned).unwrap();

    write_widevine_hint(&root, &versioned).unwrap();
    let hint = root.join("latest-component-updated-widevine-cdm");
    let first = std::fs::read_to_string(&hint).unwrap();
    let value: serde_json::Value = serde_json::from_str(&first).unwrap();
    assert_eq!(
        value["Path"].as_str(),
        Some(versioned.to_string_lossy().as_ref())
    );
    assert_eq!(
        std::fs::read_to_string(root.join("latest-component-updated-version")).unwrap(),
        "4.10.3112.0"
    );

    write_widevine_hint(&root, &versioned).unwrap();
    assert_eq!(std::fs::read_to_string(hint).unwrap(), first);
}
