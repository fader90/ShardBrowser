//! Profile-local credentials. Plaintext is never put in fingerprint JSON or logs.
use aes_gcm::{aead::{Aead, KeyInit, OsRng, rand_core::RngCore, Payload}, Aes256Gcm, Nonce};
use anyhow::{ensure, Context, Result};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::Path, sync::{Mutex, OnceLock}};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub platform: String,
    pub url: String,
    #[serde(default)] pub username: String,
    #[serde(default)] pub password: String,
    #[serde(default)] pub totp_secret: String,
    #[serde(default)] pub auto_login: bool,
}

fn lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(())).lock().unwrap_or_else(|e| e.into_inner())
}
fn private_write(path: &Path, bytes: &[u8], new: bool) -> Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true);
    if new { options.create_new(true); } else { options.create(true).truncate(true); }
    #[cfg(unix)] { use std::os::unix::fs::OpenOptionsExt; options.mode(0o600); }
    let mut file = options.open(path)?; file.write_all(bytes)?; file.sync_all()?;
    Ok(())
}
fn key(create: bool) -> Result<Vec<u8>> {
    let path = crate::store::config_root()?.join(".account-vault-key");
    if !path.exists() && create {
        let mut bytes = [0; 32]; OsRng.fill_bytes(&mut bytes);
        private_write(&path, &bytes, true)?;
    }
    let bytes = fs::read(path).context("account vault key missing; restore the original local key")?;
    ensure!(bytes.len() == 32, "invalid account vault key"); Ok(bytes)
}
fn encrypt(key: &[u8], profile: &str, accounts: &[Account]) -> Result<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| anyhow::anyhow!("invalid vault key"))?;
    let mut nonce = [0; 12]; OsRng.fill_bytes(&mut nonce);
    let data = serde_json::to_vec(accounts)?;
    let ciphertext = cipher.encrypt(Nonce::from_slice(&nonce), Payload { msg: &data, aad: profile.as_bytes() })
        .map_err(|_| anyhow::anyhow!("account encryption failed"))?;
    Ok([b"NNAC1".as_slice(), &nonce, &ciphertext].concat())
}
fn decrypt(key: &[u8], profile: &str, bytes: &[u8]) -> Result<Vec<Account>> {
    ensure!(bytes.len() >= 33 && bytes.starts_with(b"NNAC1"), "invalid account vault");
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| anyhow::anyhow!("invalid vault key"))?;
    let data = cipher.decrypt(Nonce::from_slice(&bytes[5..17]), Payload { msg: &bytes[17..], aad: profile.as_bytes() })
        .map_err(|_| anyhow::anyhow!("account vault authentication failed"))?;
    Ok(serde_json::from_slice(&data)?)
}
pub fn validate(accounts: &[Account]) -> Result<()> {
    ensure!(accounts.len() <= 50, "a profile supports at most 50 accounts");
    let mut ids = std::collections::HashSet::new();
    for account in accounts {
        ensure!(!account.id.is_empty() && account.id.len() <= 128 && ids.insert(&account.id), "invalid or duplicate account id");
        let url = url::Url::parse(&account.url).context("invalid account website")?;
        ensure!((url.scheme() == "https" || (url.scheme() == "http" && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))))
            && url.username().is_empty() && url.password().is_none() && url.host_str().is_some(), "account website must use HTTPS");
        ensure!(account.username.len() <= 1024 && account.password.len() <= 16384 && account.platform.len() <= 100, "account field too long");
        if !account.totp_secret.trim().is_empty() { parse_totp(&account.totp_secret)?; }
    }
    Ok(())
}
pub fn load(profile: &str) -> Result<Vec<Account>> {
    let _guard = lock();
    crate::profile::load_raw(profile)?;
    let path = crate::profile::user_data_dir(profile)?.join("NiuniuAccounts.enc");
    if !path.exists() { return Ok(vec![]); }
    decrypt(&key(false)?, profile, &fs::read(path)?)
}
pub fn save(profile: &str, accounts: &[Account]) -> Result<()> {
    validate(accounts)?;
    let _guard = lock();
    crate::profile::load_raw(profile)?;
    let path = crate::profile::user_data_dir(profile)?.join("NiuniuAccounts.enc");
    let bytes = encrypt(&key(true)?, profile, accounts)?;
    let pending = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    private_write(&pending, &bytes, true)?; fs::rename(pending, path)?; Ok(())
}
pub fn summaries(accounts: &[Account]) -> serde_json::Value {
    serde_json::Value::Array(accounts.iter().map(|a| serde_json::json!({
        "id":a.id,"platform":a.platform,"url":a.url,"username":a.username,"hasPassword":!a.password.is_empty(),"hasTotp":!a.totp_secret.is_empty(),"autoLogin":a.auto_login,
    })).collect())
}

struct Totp { key: Vec<u8>, algorithm: String, digits: u32, period: u64 }
fn parse_totp(input: &str) -> Result<Totp> {
    let input = input.trim();
    let (secret, algorithm, digits, period) = if input.starts_with("otpauth://") {
        let url = url::Url::parse(input)?;
        ensure!(url.host_str() == Some("totp"), "only time-based otpauth TOTP is supported");
        let params: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        (params.get("secret").cloned().context("2FA secret missing")?, params.get("algorithm").cloned().unwrap_or_else(|| "SHA1".into()),
         params.get("digits").map(|v| v.parse()).transpose()?.unwrap_or(6), params.get("period").map(|v| v.parse()).transpose()?.unwrap_or(30))
    } else { (input.into(), "SHA1".into(), 6, 30) };
    ensure!(matches!(digits, 6 | 8) && (15..=120).contains(&period), "invalid 2FA digits or interval");
    let algorithm = algorithm.to_uppercase(); ensure!(matches!(algorithm.as_str(), "SHA1" | "SHA256" | "SHA512"), "unsupported 2FA algorithm");
    let normalized: String = secret.chars().filter(|c| !c.is_ascii_whitespace() && *c != '-').flat_map(char::to_uppercase).collect();
    let encoded = normalized.trim_end_matches('=');
    ensure!(!encoded.is_empty() && encoded.len() <= 1024 && matches!(encoded.len() % 8, 0 | 2 | 4 | 5 | 7), "invalid Base32 2FA secret");
    let (mut buffer, mut bits) = (0u32, 0u32); let mut key = Vec::new();
    for byte in encoded.bytes() {
        let value = match byte { b'A'..=b'Z' => byte-b'A', b'2'..=b'7' => byte-b'2'+26, _ => anyhow::bail!("invalid Base32 2FA secret") };
        buffer = (buffer << 5) | u32::from(value); bits += 5;
        if bits >= 8 { bits -= 8; key.push((buffer >> bits) as u8); buffer &= (1 << bits)-1; }
    }
    ensure!(buffer == 0 && key.len() >= 10, "2FA secret is truncated or too short");
    Ok(Totp { key, algorithm, digits, period })
}
fn code(spec: &Totp, seconds: u64) -> Result<String> {
    let counter = (seconds / spec.period).to_be_bytes();
    macro_rules! digest { ($algorithm:ty) => {{ let mut h = <Hmac<$algorithm> as Mac>::new_from_slice(&spec.key).map_err(|_| anyhow::anyhow!("invalid 2FA key"))?; h.update(&counter); h.finalize().into_bytes().to_vec() }}; }
    let hash = match spec.algorithm.as_str() { "SHA256" => digest!(sha2::Sha256), "SHA512" => digest!(sha2::Sha512), _ => digest!(sha1::Sha1) };
    let offset = (hash[hash.len()-1] & 15) as usize;
    let number = u32::from_be_bytes(hash[offset..offset+4].try_into()?) & 0x7fff_ffff;
    Ok(format!("{:0width$}", number % 10u32.pow(spec.digits), width=spec.digits as usize))
}
pub fn totp(input: &str, verify: Option<&str>, seconds: u64) -> Result<serde_json::Value> {
    let spec = parse_totp(input)?;
    let current = code(&spec, seconds)?;
    let valid = verify.map(|value| [-1i64, 0, 1].iter().any(|window| {
        let time = seconds.saturating_add_signed(window * spec.period as i64);
        code(&spec, time).is_ok_and(|code| code == value.trim())
    }));
    Ok(serde_json::json!({"code":current,"remaining":spec.period-seconds%spec.period,"period":spec.period,"valid":valid,"generatedAt":seconds}))
}
pub fn now() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn totp_rfc6238_sha1_vectors() {
        let key = "otpauth://totp/test?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8";
        for (time, expected) in [(59,"94287082"),(1111111109,"07081804"),(1111111111,"14050471"),(1234567890,"89005924"),(2000000000,"69279037"),(20000000000,"65353130")] {
            assert_eq!(totp(key,None,time).unwrap()["code"], expected);
            assert_eq!(totp(key,Some(expected),time).unwrap()["valid"], true);
        }
        assert!(totp("not-a-key!",None,59).is_err());
        assert!(totp("otpauth://hotp/test?secret=GEZDGNBVGY3TQOJQ",None,59).is_err());
        assert!(totp("GEZDGNBVGY3TQOJQ",Some("000000"),59).unwrap()["valid"] == false);
    }
    #[test] fn vault_authenticates_profile_and_ciphertext() {
        let account = Account { id:"one".into(), platform:"Custom".into(), url:"https://example.com/".into(),username:"test".into(),password:"test password".into(),totp_secret:String::new(),auto_login:false };
        let bytes = encrypt(&[7;32],"profile-a",&[account]).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("test password"));
        assert_eq!(decrypt(&[7;32],"profile-a",&bytes).unwrap()[0].username,"test");
        assert!(decrypt(&[7;32],"profile-b",&bytes).is_err());
        let mut bad = bytes.clone(); bad[20] ^= 1; assert!(decrypt(&[7;32],"profile-a",&bad).is_err());
        assert_ne!(bytes,encrypt(&[7;32],"profile-a",&[]).unwrap());
    }
}
