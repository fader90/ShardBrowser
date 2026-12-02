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

#[test]
fn import_normalizes_aliases_verifies_encrypted_readback_and_rejects_invalid_batch_atomically() {
    let dir = TempDir::new();
    let cookie: Cookie = serde_json::from_value(serde_json::json!({"domain":".example.com","name":"session","value":"test-login","secure":true,"httpOnly":true,"sameSite":"no_restriction","expirationDate":4102444800.0})).unwrap();
    assert_eq!(import_into_dir(&dir.0,&[cookie.clone()],false).unwrap(),1);
    let exported = export_from_dir(&dir.0).unwrap();
    assert_eq!(exported.len(),1);assert_eq!(exported[0].value,"test-login");assert_eq!(exported[0].expires,Some(4102444800.0));assert!(exported[0].http_only);
    let mut invalid = cookie.clone();invalid.name="bad;name".into();
    assert!(import_into_dir(&dir.0,&[cookie.clone(),invalid],true).is_err());
    assert_eq!(export_from_dir(&dir.0).unwrap()[0].value,"test-login");
    assert!(validated(&[cookie.clone(),cookie.clone()]).is_err());
    let mut session=cookie;session.expires=Some(-1.0);assert_eq!(validated(&[session]).unwrap()[0].expires,None);
}

fn transfer_cookie(name: &str, expires: Option<f64>) -> Cookie {
    Cookie {
        domain: ".example.com".into(),
        name: name.into(),
        value: format!("synthetic-{name}"),
        path: "/".into(),
        expires,
        secure: true,
        http_only: true,
        same_site: Some("Lax".into()),
    }
}

#[test]
fn expired_cookies_do_not_block_valid_or_session_cookies_or_become_sessions() {
    let dir = TempDir::new();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64();
    let input = [
        transfer_cookie("valid", Some(now + 86400.0)),
        transfer_cookie("expired", Some(now - 60.0)),
        transfer_cookie("session", None),
        transfer_cookie("legacy-session", Some(-1.0)),
        transfer_cookie("zero-session", Some(0.0)),
    ];
    assert_eq!(import_into_dir(&dir.0, &input, true).unwrap(), 4);
    let actual = export_from_dir(&dir.0).unwrap();
    assert_eq!(actual.len(), 4);
    assert!(!actual.iter().any(|c| c.name == "expired"));
    assert!(actual.iter().filter(|c| c.name != "valid").all(|c| c.expires.is_none()));
    assert_eq!(input[1].expires, Some(now - 60.0));
    assert_eq!(import_into_dir(&dir.0, &[input[1].clone()], true).unwrap(), 0);
    assert!(export_from_dir(&dir.0).unwrap().is_empty());
    let conn = rusqlite::Connection::open(cookies_db_path(&dir.0)).unwrap();
    assert_eq!(conn.query_row("SELECT COUNT(*) FROM cookies", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
}

#[test]
fn invalid_expirations_and_invalid_expired_rows_still_fail_before_replacement() {
    let dir = TempDir::new();
    let keep = transfer_cookie("keep", None);
    import_into_dir(&dir.0, &[keep.clone()], true).unwrap();
    for expires in [-2.0, f64::NAN, f64::INFINITY, 253402300800.0] {
        assert!(import_into_dir(&dir.0, &[transfer_cookie("bad", Some(expires))], true).is_err());
    }
    let mut expired = transfer_cookie("bad;name", Some(1.0));
    assert!(import_into_dir(&dir.0, &[expired.clone()], true).is_err());
    expired.name = "duplicate".into();
    assert!(import_into_dir(&dir.0, &[expired.clone(), expired], true).is_err());
    let actual = export_from_dir(&dir.0).unwrap();
    assert_eq!(actual.len(), 1);
    assert_eq!(actual[0].value, keep.value);
}

#[test]
fn export_omits_expired_database_rows_without_modifying_the_database() {
    let dir = TempDir::new();
    import_into_dir(&dir.0, &[
        transfer_cookie("valid", Some(4102444800.0)),
        transfer_cookie("expired", Some(4102444800.0)),
        transfer_cookie("session", None),
    ], true).unwrap();
    let path = cookies_db_path(&dir.0);
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute("UPDATE cookies SET expires_utc=?1 WHERE name='expired'", [unix_to_chromium(1.0)]).unwrap();
    drop(conn);
    let original = std::fs::read(&path).unwrap();
    let actual = export_from_dir(&dir.0).unwrap();
    assert_eq!(actual.len(), 2);
    assert!(!actual.iter().any(|c| c.name == "expired"));
    assert_eq!(std::fs::read(path).unwrap(), original);
}
