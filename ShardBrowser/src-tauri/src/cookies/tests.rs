use super::*;

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("niuniu-cookie-compat-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(target_os = "macos")]
fn core_158_v11(host: &str, value: &str) -> Vec<u8> {
    let mut key = [0u8; 16];
    pbkdf2::pbkdf2_hmac::<sha1::Sha1>(b"mock_password", b"pepper", 1003, &mut key);
    let mut plain = Sha256::digest(host.as_bytes()).to_vec();
    plain.extend_from_slice(value.as_bytes());
    let mut encrypted = b"v11".to_vec();
    encrypted.extend(cipher_encrypt(&key, &plain));
    encrypted
}

#[cfg(target_os = "macos")]
#[test]
fn reads_v11_from_core_158() {
    let dir = TempDir::new();
    let crypt = Crypt::open(&dir.0).unwrap();
    let encrypted = core_158_v11(".example.com", "persist");
    assert_eq!(crypt.decrypt(&encrypted, ""), "persist");
    assert!(crypt.encrypt(".example.com", "new").starts_with(b"v10"));
}

#[test]
fn v10_and_legacy_plaintext_keep_existing_behavior() {
    let dir = TempDir::new();
    let crypt = Crypt::open(&dir.0).unwrap();
    let encrypted = crypt.encrypt(".example.com", "你好-cookie");
    assert!(encrypted.starts_with(b"v10"));
    assert_eq!(crypt.decrypt(&encrypted, ""), "你好-cookie");
    assert_eq!(crypt.decrypt(&[], "legacy"), "legacy");
    assert_eq!(crypt.decrypt(b"v99unknown", "legacy"), "legacy");
    assert_eq!(crypt.decrypt(b"v10broken", "not-a-fallback"), "");
}

#[test]
fn sqlite_roundtrip_preserves_flags_and_export_does_not_rewrite_values() {
    let dir = TempDir::new();
    let cookie = Cookie {
        domain: ".example.com".into(),
        name: "session".into(),
        value: "existing-session".into(),
        path: "/chat".into(),
        expires: Some(1_900_000_000.0),
        secure: true,
        http_only: true,
        same_site: Some("Lax".into()),
    };
    assert_eq!(import_into_dir(&dir.0, &[cookie], false).unwrap(), 1);
    let db = cookies_db_path(&dir.0);
    let before = std::fs::read(&db).unwrap();
    let exported = export_from_dir(&dir.0).unwrap();
    assert_eq!(exported.len(), 1);
    assert_eq!(exported[0].value, "existing-session");
    assert_eq!(exported[0].path, "/chat");
    assert!(exported[0].secure && exported[0].http_only);
    assert_eq!(exported[0].expires, Some(1_900_000_000.0));
    assert_eq!(exported[0].same_site.as_deref(), Some("Lax"));
    assert_eq!(std::fs::read(db).unwrap(), before);
}

#[cfg(target_os = "macos")]
#[test]
fn sqlite_export_reads_v11_without_reencrypting_the_database() {
    let dir = TempDir::new();
    let db = cookies_db_path(&dir.0);
    std::fs::create_dir_all(db.parent().unwrap()).unwrap();
    {
        let conn = rusqlite::Connection::open(&db).unwrap();
        ensure_schema(&conn).unwrap();
        conn.execute(
            "INSERT INTO cookies VALUES (0, '.example.com', '', 'session', '', ?1,
             '/', 0, 1, 1, 0, 0, 0, 1, 1, 2, 443, 0, 0, 1)",
            [core_158_v11(".example.com", "keep-login")],
        )
        .unwrap();
    }
    let before = std::fs::read(&db).unwrap();
    let exported = export_from_dir(&dir.0).unwrap();
    assert_eq!(exported.len(), 1);
    assert_eq!(exported[0].value, "keep-login");
    assert_eq!(std::fs::read(db).unwrap(), before);
}
