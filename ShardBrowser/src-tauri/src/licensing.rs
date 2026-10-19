//! Product licensing is enforced at the common Rust launch boundary. It never
//! touches Chromium, profile data, or already-running processes.
use anyhow::{anyhow, bail, ensure, Context, Result};
use aes_gcm::{aead::{Aead, KeyInit}, Aes256Gcm, Nonce};
use base64::Engine;
use jsonwebtoken::{decode, Algorithm, DecodingKey, Validation};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::{Mutex, OnceLock};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const OFFLINE_SECONDS: u64 = 7 * 86400;
const MAX_CERTIFICATE_BYTES: usize = 65536;
// A valid certificate plus its JSON wrapper and activation credential.
const MAX_REPLY_BYTES: usize = MAX_CERTIFICATE_BYTES + 4096;
const QUICK_NETWORK_POLL_INTERVAL: Duration = Duration::from_secs(5);
const LEGACY_QUICK_NETWORK_POLL_INTERVAL: Duration = Duration::from_secs(60);
const QUICK_CHECK_UNSUPPORTED: &str = "快速配置校验暂不支持 / Quick network configuration check unsupported";
const CONFIG: &str = include_str!("../license-config.json");
#[derive(Deserialize)]
struct Config {
    server_url: String,
    public_key: String,
}
#[cfg(test)]
static TEST_CONFIG: OnceLock<Config> = OnceLock::new();
#[cfg(test)]
static TEST_ROOT: OnceLock<std::path::PathBuf> = OnceLock::new();
#[cfg(test)]
static TEST_TIME: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Claims {
    iss: String,
    aud: String,
    sub: String,
    iat: u64,
    exp: u64,
    refresh_after: u64,
    expires_at: Option<u64>,
    device_id: String,
    activation_id: String,
    label: String,
    status: String,
    #[serde(default)]
    nonce: String,
    #[serde(default)]
    network_config_encrypted: String,
    #[serde(default)]
    network_config_version: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NetworkConfig {
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub proxies: Vec<String>,
    #[serde(default = "default_rotation_enabled")]
    pub rotation_enabled: bool,
    #[serde(default)]
    pub selected_proxy: String,
    #[serde(default)]
    pub pre_proxy: String,
    #[serde(default = "default_rotation")]
    pub rotation: String,
    #[serde(default = "default_geo_provider")]
    pub geo_provider: String,
}
impl Default for NetworkConfig {
    fn default() -> Self {
        Self { version: String::new(), enabled: false, proxies: Vec::new(), rotation_enabled: false, selected_proxy: String::new(), pre_proxy: String::new(), rotation: default_rotation(), geo_provider: default_geo_provider() }
    }
}
fn default_rotation_enabled() -> bool {
    true
}
fn default_rotation() -> String {
    "round_robin".into()
}
fn default_geo_provider() -> String {
    "ipwho.is".into()
}
static NETWORK_PROXY_CURSOR: AtomicUsize = AtomicUsize::new(0);
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProxyRoute {
    pub primary: String,
    pub pre_proxy: Option<String>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
struct Saved {
    #[serde(default)]
    server_url: String,
    #[serde(default)]
    certificate: String,
    #[serde(default)]
    activation_token: String,
    #[serde(default)]
    activation_code: String,
    #[serde(default)]
    device_name: String,
    #[serde(default)]
    max_seen: u64,
}
struct Local {
    saved: Saved,
    claims: Option<Claims>,
    load_error: bool,
    last_error: Option<String>,
    baseline: u64,
    started: Instant,
    last_attempt: Option<Instant>,
    last_refresh_completed: Option<Instant>,
}
#[derive(Clone, Serialize)]
pub struct Status {
    pub state: String,
    pub can_launch: bool,
    pub device_id: String,
    pub server_url: String,
    pub expires_at: Option<u64>,
    pub last_verified_at: Option<u64>,
    pub last_error: Option<String>,
    pub upstream_proxy_enabled: bool,
    pub upstream_proxy_count: usize,
}
static LOCAL: OnceLock<Mutex<Local>> = OnceLock::new();
static NETWORK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
fn unix_now() -> u64 {
    #[cfg(test)]
    {
        let now = TEST_TIME.load(std::sync::atomic::Ordering::Relaxed);
        if now != 0 {
            return now;
        }
    }
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn config() -> Result<Config> {
    #[cfg(test)]
    if let Some(config) = TEST_CONFIG.get() {
        return Ok(Config {
            server_url: config.server_url.clone(),
            public_key: config.public_key.clone(),
        });
    }
    serde_json::from_str(CONFIG).context("授权配置无效 / Invalid license configuration")
}

fn machine_id() -> Result<String> {
    #[cfg(test)]
    if TEST_ROOT.get().is_some() {
        return Ok("a".repeat(64));
    }
    static ID: OnceLock<Result<String, String>> = OnceLock::new();
    ID.get_or_init(|| read_machine_id().map_err(|e| e.to_string()))
        .clone()
        .map_err(|e| anyhow!(e))
}
fn read_machine_id() -> Result<String> {
    #[cfg(target_os = "macos")]
    let raw = {
        let out = std::process::Command::new("/usr/sbin/ioreg")
            .args(["-rd1", "-c", "IOPlatformExpertDevice"])
            .output()?;
        ensure!(
            out.status.success(),
            "设备标识读取失败 / Device identifier unavailable"
        );
        let text = String::from_utf8(out.stdout)?;
        text.lines()
            .find(|l| l.contains("\"IOPlatformUUID\""))
            .and_then(|l| l.split('=').nth(1))
            .map(|v| v.trim().trim_matches('"').to_string())
            .context("设备标识缺失 / Device identifier missing")?
    };
    #[cfg(target_os = "windows")]
    let raw = {
        use std::os::windows::process::CommandExt;
        let out = std::process::Command::new("reg.exe")
            .args([
                "query",
                "HKLM\\SOFTWARE\\Microsoft\\Cryptography",
                "/v",
                "MachineGuid",
                "/reg:64",
            ])
            .creation_flags(0x08000000)
            .output()?;
        ensure!(
            out.status.success(),
            "设备标识读取失败 / Device identifier unavailable"
        );
        String::from_utf8_lossy(&out.stdout)
            .lines()
            .find(|l| l.contains("MachineGuid"))
            .and_then(|l| l.split_whitespace().last())
            .map(str::to_owned)
            .context("设备标识缺失 / Device identifier missing")?
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let raw =
        std::fs::read_to_string("/etc/machine-id").context("Device identifier unavailable")?;
    ensure!(!raw.trim().is_empty(), "Device identifier missing");
    Ok(format!(
        "{:x}",
        Sha256::digest(
            format!(
                "niuniu-desktop:v1:{}:{}",
                std::env::consts::OS,
                raw.trim().to_lowercase()
            )
            .as_bytes()
        )
    ))
}
fn verify_with(token: &str, public_key: &str, device: &str) -> Result<Claims> {
    ensure!(token.len() <= MAX_CERTIFICATE_BYTES, "Invalid certificate size");
    let mut validation = Validation::new(Algorithm::EdDSA);
    // Expiry is checked against our monotonic/persisted time below, allowing
    // an expired certificate to identify the subscription during renewal.
    validation.validate_exp = false;
    validation.leeway = 0;
    validation.set_audience(&["niuniu-desktop"]);
    validation.set_issuer(&["niuniu-license"]);
    let claims = decode::<Claims>(
        token,
        &DecodingKey::from_ed_pem(public_key.as_bytes())?,
        &validation,
    )?
    .claims;
    ensure!(
        claims.device_id == device,
        "凭证不属于此设备 / Certificate belongs to another device"
    );
    ensure!(
        !claims.sub.is_empty() && !claims.activation_id.is_empty(),
        "Invalid certificate identity"
    );
    ensure!(
        claims.exp > claims.iat && claims.exp <= claims.iat.saturating_add(OFFLINE_SECONDS),
        "Invalid offline duration"
    );
    ensure!(
        claims.refresh_after > claims.iat && claims.refresh_after <= claims.iat + 86400,
        "Invalid refresh interval"
    );
    ensure!(
        matches!(claims.status.as_str(), "active" | "expired" | "revoked"),
        "Invalid certificate status"
    );
    if claims.status == "active" {
        ensure!(
            claims.expires_at.is_none_or(|expiry| claims.exp <= expiry),
            "Offline period exceeds subscription"
        );
    }
    Ok(claims)
}
fn verify(token: &str) -> Result<Claims> {
    verify_with(token, &config()?.public_key, &machine_id()?)
}

fn decrypt_network_config(value: &str, activation_token: &str) -> Result<NetworkConfig> {
    let parts: Vec<&str> = value.split('.').collect();
    ensure!(parts.len() == 3, "invalid network configuration");
    let decode = |part: &str| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(part).context("invalid network configuration encoding");
    let nonce = decode(parts[0])?;
    let tag = decode(parts[1])?;
    let mut ciphertext = decode(parts[2])?;
    ensure!(nonce.len() == 12 && tag.len() == 16, "invalid network configuration size");
    ciphertext.extend_from_slice(&tag);
    let key = sha2::Sha256::digest(format!("niuniu-network-config-v1:{activation_token}").as_bytes());
    let plaintext = Aes256Gcm::new_from_slice(&key).unwrap()
        .decrypt(Nonce::from_slice(&nonce), ciphertext.as_ref())
        .map_err(|_| anyhow!("invalid network configuration"))?;
    let config: NetworkConfig = serde_json::from_slice(&plaintext)?;
    if !config.version.is_empty() {
        ensure!(config.version.len() <= 128 && config.version.bytes().all(|byte| byte.is_ascii_hexdigit()), "invalid network configuration version");
    }
    ensure!(config.proxies.len() <= 20, "invalid network proxy count");
    ensure!(matches!(config.rotation.as_str(), "round_robin" | "random"), "invalid network rotation");
    ensure!(matches!(config.geo_provider.as_str(), "ipwho.is" | "ipapi.co" | "ip-api.com"), "invalid network Geo-IP provider");
    if config.enabled {
        ensure!(
            if config.rotation_enabled { !config.proxies.is_empty() } else { !config.selected_proxy.is_empty() },
            "global proxy is enabled without a selected upstream"
        );
    }
    for proxy in config.proxies.iter().chain([&config.selected_proxy, &config.pre_proxy].into_iter().filter(|value| !value.is_empty())) {
        let url = url::Url::parse(proxy)?;
        ensure!(matches!(url.scheme(), "socks5" | "socks5h" | "http" | "https" | "hysteria2"), "invalid upstream proxy scheme");
        ensure!(url.host_str().is_some() && url.port_or_known_default().is_some(), "invalid upstream proxy address");
        ensure!(matches!(url.path(), "" | "/") && url.fragment().is_none(), "invalid upstream proxy URL parts");
        if matches!(url.scheme(), "hysteria2" | "https") {
            ensure!(url.query_pairs().all(|(key, _)| matches!(key.as_ref(), "sni" | "insecure") || (url.scheme() == "hysteria2" && matches!(key.as_ref(), "obfs" | "obfs-password"))), "invalid TLS proxy options");
        } else {
            ensure!(url.query().is_none(), "invalid upstream proxy URL query");
        }
    }
    Ok(config)
}
fn saved_path() -> Result<std::path::PathBuf> {
    #[cfg(test)]
    if let Some(root) = TEST_ROOT.get() {
        return Ok(root.join("license.json"));
    }
    Ok(crate::store::config_root()?.join("license.json"))
}
const LEGACY_DEFAULT_SERVER: &str = "http://127.0.0.1:8790";

fn migrate_legacy_default_server(saved: &mut Saved, default_server: &str) -> bool {
    if saved.server_url.trim_end_matches('/') != LEGACY_DEFAULT_SERVER {
        return false;
    }
    let Ok(default_server) = server_url(default_server) else {
        return false;
    };
    saved.server_url = default_server;
    true
}

fn service_unavailable() -> anyhow::Error {
    anyhow!("授权服务连接失败 / License service unavailable")
}

fn persist(saved: &Saved) -> Result<()> {
    use std::io::Write;
    let dest = saved_path()?;
    let tmp = dest.with_file_name(format!("license-{}.tmp", uuid::Uuid::new_v4()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let result = (|| -> Result<()> {
        let mut file = options.open(&tmp)?;
        file.write_all(&serde_json::to_vec(saved)?)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, dest)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.context("保存授权失败 / Could not save license")
}
fn local() -> &'static Mutex<Local> {
    LOCAL.get_or_init(|| {
        let loaded = saved_path().and_then(|p| match std::fs::read(p) {
            Ok(bytes) => serde_json::from_slice::<Saved>(&bytes).context("Invalid license file"),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Saved::default()),
            Err(e) => Err(e.into()),
        });
        let load_error = loaded.is_err();
        let mut saved = loaded.unwrap_or_default();
        if !load_error {
            if let Ok(default) = config() {
                if migrate_legacy_default_server(&mut saved, &default.server_url) {
                    let _ = persist(&saved);
                }
            }
        }
        let claims = if saved.certificate.is_empty() {
            None
        } else {
            verify(&saved.certificate).ok()
        };
        let baseline = unix_now()
            .max(saved.max_seen)
            .max(claims.as_ref().map(|c| c.iat).unwrap_or(0));
        Mutex::new(Local {
            saved,
            claims,
            load_error,
            last_error: None,
            baseline,
            started: Instant::now(),
            last_attempt: None,
            last_refresh_completed: None,
        })
    })
}
fn classify(claims: Option<&Claims>, now: u64, rollback: bool, invalid: bool) -> &'static str {
    if invalid {
        return "invalid";
    }
    let Some(c) = claims else {
        return "unactivated";
    };
    if c.status == "revoked" {
        return "revoked";
    }
    if c.status == "expired" || c.expires_at.is_some_and(|e| now >= e) {
        return "expired";
    }
    if rollback {
        return "clock_error";
    }
    if now < c.iat || now >= c.exp {
        return "offline_expired";
    }
    "active"
}
fn status_locked(local: &Local) -> Result<Status> {
    let network = network_config_locked(local).ok();
    let now = unix_now().max(
        local
            .baseline
            .saturating_add(local.started.elapsed().as_secs()),
    );
    let rollback = unix_now().saturating_add(300) < local.saved.max_seen;
    let state = classify(
        local.claims.as_ref(),
        now,
        rollback,
        local.load_error || (!local.saved.certificate.is_empty() && local.claims.is_none()),
    );
    Ok(Status {
        state: state.into(),
        can_launch: state == "active",
        device_id: machine_id()?,
        server_url: if local.saved.server_url.is_empty() {
            config()?.server_url
        } else {
            local.saved.server_url.clone()
        },
        expires_at: local.claims.as_ref().and_then(|c| c.expires_at),
        last_verified_at: local.claims.as_ref().map(|c| c.iat),
        last_error: local.last_error.clone(),
        upstream_proxy_enabled: network.as_ref().is_some_and(|n| n.enabled),
        upstream_proxy_count: network.as_ref().map_or(0, |n| n.proxies.len().max(usize::from(!n.selected_proxy.is_empty()))),
    })
}
pub fn status() -> Result<Status> {
    let local = local()
        .lock()
        .map_err(|_| anyhow!("License state unavailable"))?;
    status_locked(&local)
}
pub fn network_config() -> NetworkConfig {
    local()
        .lock()
        .ok()
        .and_then(|local| local.claims.as_ref().and_then(|claims| decrypt_network_config(&claims.network_config_encrypted, &local.saved.activation_token).ok()))
        .unwrap_or_default()
}

fn network_config_locked(local: &Local) -> Result<NetworkConfig> {
    match local.claims.as_ref() {
        Some(claims) => decrypt_network_config(&claims.network_config_encrypted, &local.saved.activation_token)
            .map_err(|_| anyhow!("授权网络配置无效，请联网校验后重试 / Invalid license network configuration; refresh and retry")),
        None => Ok(NetworkConfig::default()),
    }
}

pub fn next_upstream_proxy() -> Result<Option<ProxyRoute>> {
    let local = local().lock().map_err(|_| anyhow!("License state unavailable"))?;
    let config = network_config_locked(&local)?;
    if !config.enabled {
        return Ok(None);
    }
    let primary = if config.rotation_enabled && !config.proxies.is_empty() {
        let index = if config.rotation == "random" {
            (uuid::Uuid::new_v4().as_u128() as usize) % config.proxies.len()
        } else {
            NETWORK_PROXY_CURSOR.fetch_add(1, Ordering::Relaxed) % config.proxies.len()
        };
        config.proxies[index].clone()
    } else {
        if config.selected_proxy.is_empty() {
            config.proxies.first().cloned().ok_or_else(|| anyhow!("Enabled proxy route has no selected node"))?
        } else {
            config.selected_proxy.clone()
        }
    };
    Ok(Some(ProxyRoute { primary, pre_proxy: (!config.pre_proxy.is_empty()).then_some(config.pre_proxy) }))
}
pub fn require_launch() -> Result<()> {
    let mut local = local()
        .lock()
        .map_err(|_| anyhow!("License state unavailable"))?;
    let status = status_locked(&local)?;
    if !status.can_launch {
        let message = match status.state.as_str() {
            "revoked" => "授权不可用 / License unavailable",
            "expired" => "授权已到期 / License expired",
            _ => "授权不可用 / License unavailable",
        };
        bail!(message);
    }
    let now = unix_now().max(
        local
            .baseline
            .saturating_add(local.started.elapsed().as_secs()),
    );
    // Only the launch boundary/periodic checkpoint writes; status polling does not.
    if now > local.saved.max_seen + 60 {
        let mut next = local.saved.clone();
        next.max_seen = now;
        persist(&next)?;
        local.saved = next;
    }
    Ok(())
}
fn server_url(raw: &str) -> Result<String> {
    ensure!(
        !raw.trim().is_empty(),
        "授权服务未配置 / License service not configured"
    );
    let url = url::Url::parse(raw.trim()).context("服务地址无效 / Invalid server URL")?;
    let host = url.host_str().unwrap_or("");
    let loopback = matches!(host, "127.0.0.1" | "[::1]");
    ensure!(url.scheme() == "https" || (url.scheme() == "http" && loopback), "远程授权服务必须使用 HTTPS；本地隧道可使用 http://127.0.0.1 / HTTPS required except IP loopback");
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "服务地址格式无效 / Invalid server URL"
    );
    ensure!(!host.is_empty(), "服务地址无效 / Invalid server URL");
    Ok(url.to_string().trim_end_matches('/').to_owned())
}
#[derive(Deserialize)]
struct Reply {
    certificate: String,
    activation_token: Option<String>,
}
async fn request(
    server: &str,
    endpoint: &str,
    body: serde_json::Value,
    trigger: &str,
) -> Result<Reply> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let value = request_value(&client, server, endpoint, &body, trigger).await?;
    serde_json::from_value(value).context("授权服务响应无效 / Invalid server response")
}

async fn request_value(
    client: &reqwest::Client,
    server: &str,
    endpoint: &str,
    body: &serde_json::Value,
    trigger: &str,
) -> Result<serde_json::Value> {
    let mut response = client
        .post(format!("{server}/{endpoint}"))
        .header("X-License-Trigger", trigger)
        .json(body)
        .send()
        .await
        .map_err(|_| service_unavailable())?;
    let status = response.status();
    let success = status.is_success();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| service_unavailable())? {
        ensure!(
            bytes.len() + chunk.len() <= MAX_REPLY_BYTES,
            "Invalid license response size"
        );
        bytes.extend_from_slice(&chunk);
    }
    if !success {
        if is_unsupported_quick_check(endpoint, status) {
            bail!("{QUICK_CHECK_UNSUPPORTED}");
        }
        let code = serde_json::from_slice::<serde_json::Value>(&bytes)
            .ok()
            .and_then(|v| v.get("error").and_then(|s| s.as_str()).map(str::to_owned))
            .unwrap_or_default();
        let message = match code.as_str() {
            "device_limit" => "设备已达上限 / Device limit reached",
            "invalid_device" => "设备标识无效 / Invalid device",
            "expired" => "授权已到期 / License expired",
            "invalid_or_disabled_code" => "激活码无效 / Invalid activation code",
            "invalid_activation" => "激活凭据无效 / Invalid activation",
            "rate_limited" => "操作频繁 / Too many requests",
            _ => "授权服务请求失败 / License request failed",
        };
        bail!("{message}");
    }
    serde_json::from_slice(&bytes).context("授权服务响应无效 / Invalid server response")
}

fn is_unsupported_quick_check(endpoint: &str, status: reqwest::StatusCode) -> bool {
    endpoint == "v1/network-config/check"
        && matches!(
            status,
            reqwest::StatusCode::NOT_FOUND | reqwest::StatusCode::METHOD_NOT_ALLOWED
        )
}

static QUICK_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

pub async fn check_network_config_now() -> Result<bool> {
    let _lock = NETWORK.lock().await;
    let (server, body, nonce) = {
        let local = local().lock().map_err(|_| anyhow!("License state unavailable"))?;
        let Some(claims) = local.claims.as_ref() else { return Ok(false); };
        let route = network_config_locked(&local)?;
        let nonce = new_nonce();
        let server = server_url(&local.saved.server_url)?;
        let body = serde_json::json!({
            "activation_id": claims.activation_id,
            "activation_token": local.saved.activation_token,
            "device_id": claims.device_id,
            "network_config_version": route.version,
            "nonce": nonce,
        });
        (server, body, nonce)
    };
    let client = QUICK_CLIENT.get_or_init(|| reqwest::Client::builder()
        .connect_timeout(Duration::from_millis(500))
        .timeout(Duration::from_millis(900))
        .pool_idle_timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build().expect("quick license client configuration is valid"));
    let response = request_value(client, &server, "v1/network-config/check", &body, "quick").await?;
    if response.get("updated").and_then(serde_json::Value::as_bool) != Some(true) { return Ok(false); }
    let certificate = response.get("certificate").and_then(serde_json::Value::as_str)
        .ok_or_else(|| anyhow!("Invalid quick network configuration response"))?;
    let status = accept_reply(
        Reply { certificate: certificate.to_owned(), activation_token: None },
        server, false, &nonce, None, None,
    )?;
    local().lock().map_err(|_| anyhow!("License state unavailable"))?.last_refresh_completed = Some(Instant::now());
    eprintln!("[license] network config hot-updated; enabled={}", status.upstream_proxy_enabled);
    Ok(true)
}

pub async fn watch_network_config() {
    watch_network_config_with_interval(QUICK_NETWORK_POLL_INTERVAL).await;
}

async fn watch_network_config_with_interval(interval: Duration) {
    let mut poll_interval = interval;
    loop {
        let started = Instant::now();
        match check_network_config_now().await {
            Ok(_) => poll_interval = interval,
            Err(error) => {
                let message = error.to_string();
                if message.contains(QUICK_CHECK_UNSUPPORTED) {
                    poll_interval = LEGACY_QUICK_NETWORK_POLL_INTERVAL;
                } else if !message.contains("授权服务连接失败")
                    && !message.contains("快速配置校验受限")
                    && !message.contains("操作频繁")
                    && !message.contains("Too many requests")
                {
                    eprintln!("[license] quick network config check failed: {message}");
                }
            }
        }
        tokio::time::sleep(poll_interval.saturating_sub(started.elapsed())).await;
    }
}
fn accept_reply(
    reply: Reply,
    server: String,
    activation: bool,
    nonce: &str,
    activation_code: Option<&str>,
    device_name: Option<&str>,
) -> Result<Status> {
    let claims = verify(&reply.certificate)
        .context("授权签名校验失败 / License signature verification failed")?;
    ensure!(
        claims.nonce == nonce,
        "授权响应已过期，请重试 / Stale license response"
    );
    let mut local = local()
        .lock()
        .map_err(|_| anyhow!("License state unavailable"))?;
    if !activation {
        let old = local.claims.as_ref().context("No activation")?;
        ensure!(
            old.activation_id == claims.activation_id && old.sub == claims.sub,
            "Mismatched license response"
        );
        ensure!(claims.iat >= old.iat, "Stale license response");
    }
    // A signed server timestamp can recover from an accidentally fast clock;
    // a badly skewed host must still be corrected before launching offline.
    let token = if activation {
        reply.activation_token.context("Missing activation token")?
    } else {
        local.saved.activation_token.clone()
    };
    let network_config = decrypt_network_config(&claims.network_config_encrypted, &token)
        .context("授权网络配置无法解密 / Invalid encrypted network configuration")?;
    ensure!(
        claims.network_config_version.is_empty() || claims.network_config_version == network_config.version,
        "授权网络配置版本不匹配 / Network configuration version mismatch"
    );
    let saved = Saved {
        server_url: server,
        certificate: reply.certificate,
        activation_token: token,
        activation_code: activation_code
            .map(str::to_owned)
            .unwrap_or_else(|| local.saved.activation_code.clone()),
        device_name: device_name
            .map(str::to_owned)
            .unwrap_or_else(|| local.saved.device_name.clone()),
        max_seen: claims.iat,
    };
    persist(&saved)?;
    local.saved = saved;
    local.baseline = claims.iat;
    local.started = Instant::now();
    local.claims = Some(claims);
    local.load_error = false;
    local.last_error = None;
    status_locked(&local)
}
#[tauri::command]
pub async fn license_status() -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(status)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn license_activate(
    server: String,
    code: String,
    device_name: String,
) -> Result<Status, String> {
    async fn activate(server: String, code: String, device_name: String) -> Result<Status> {
        let _lock = NETWORK.lock().await;
        ensure!(
            !code.trim().is_empty() && code.len() <= 100,
            "请输入激活码 / Enter activation code"
        );
        ensure!(
            !device_name.trim().is_empty() && device_name.chars().count() <= 80,
            "请输入设备名称（最多80字） / Enter a device name (max 80 characters)"
        );
        let server = server_url(&server)?;
        let device = tauri::async_runtime::spawn_blocking(machine_id).await??;
        let nonce = new_nonce();
        let reply = request(&server, "v1/activate", serde_json::json!({ "code":code.trim(), "device_id":device, "device_name":device_name.trim(), "nonce":nonce }), "activate").await?;
        accept_reply(
            reply,
            server,
            true,
            &nonce,
            Some(code.trim()),
            Some(device_name.trim()),
        )
    }
    activate(server, code, device_name)
        .await
        .map_err(|e| format!("{e:#}"))
}
pub async fn refresh(force: bool, server_override: Option<String>) -> Result<Status> {
    refresh_inner(force, server_override, if force { "manual" } else { "periodic" }, None).await
}

/// Check only the signed route version at launch. A changed license revision or
/// network route returns a fresh certificate; an unchanged route is a tiny
/// no-op and the full lease renewal remains on its own slower cadence.
pub async fn refresh_for_launch() -> Result<()> {
    match check_network_config_now().await {
        Ok(_) => {}
        Err(error) if error.to_string().contains(QUICK_CHECK_UNSUPPORTED) => {
            refresh_inner(true, None, "launch", None).await?;
        }
        Err(error) => {
            eprintln!("[license] launch quick-check failed; use the signed cached route: {error:#}");
            if status().is_ok_and(|status| status.can_launch) {
                crate::notify_warning("launcherWarning.cachedNetworkConfig");
            }
        }
    }
    require_launch()
}

async fn refresh_inner(force: bool, server_override: Option<String>, trigger: &str, launch_started: Option<Instant>) -> Result<Status> {
    let _lock = NETWORK.lock().await;
    let nonce = new_nonce();
    let (server, body) = {
        let mut local = local()
            .lock()
            .map_err(|_| anyhow!("License state unavailable"))?;
        let Some(claims) = local.claims.clone() else {
            return status_locked(&local);
        };
        if launch_started.is_some_and(|started| local.last_refresh_completed.is_some_and(|completed| completed >= started)) {
            return status_locked(&local);
        }
        let now = unix_now().max(
            local
                .baseline
                .saturating_add(local.started.elapsed().as_secs()),
        );
        if !force
            && (now < claims.refresh_after
                || local
                    .last_attempt
                    .is_some_and(|t| t.elapsed() < Duration::from_secs(900)))
        {
            return status_locked(&local);
        }
        local.last_attempt = Some(Instant::now());
        let server = match server_override.as_deref() {
            Some(server) => server_url(server)?,
            None => server_url(&local.saved.server_url)?,
        };
        (
            server,
            serde_json::json!({ "activation_id": claims.activation_id, "activation_token":local.saved.activation_token, "device_id":machine_id()?, "nonce":nonce }),
        )
    };
    let result = match request(
        &server,
        "v1/refresh",
        body,
        trigger,
    )
    .await
    {
        Ok(reply) => accept_reply(reply, server, false, &nonce, None, None),
        Err(e)
            if {
                let message = format!("{e:#}");
                message.contains("激活凭据无效") || message.contains("激活凭据已失效")
            } =>
        {
            let (code, name) = local()
                .lock()
                .map(|local| {
                    (
                        local.saved.activation_code.clone(),
                        local.saved.device_name.clone(),
                    )
                })
                .map_err(|_| anyhow!("License state unavailable"))?;
            if code.is_empty() {
                Err(e)
            } else {
                let recovery: Result<Status> = async {
                    let device = tauri::async_runtime::spawn_blocking(machine_id).await??;
                    let activate_nonce = new_nonce();
                    let reply = request(
                        &server,
                        "v1/activate",
                        serde_json::json!({ "code": code.clone(), "device_id": device, "device_name": name.clone(), "nonce": activate_nonce }),
                        "recovery",
                    )
                    .await?;
                    accept_reply(
                        reply,
                        server.clone(),
                        true,
                        &activate_nonce,
                        Some(&code),
                        Some(&name),
                    )
                }
                .await;
                recovery
            }
        }
        Err(e) => Err(e),
    };
    local().lock().map_err(|_| anyhow!("License state unavailable"))?.last_refresh_completed = Some(Instant::now());
    match result {
        Ok(status) => Ok(status),
        Err(e) => {
            let mut local = local()
                .lock()
                .map_err(|_| anyhow!("License state unavailable"))?;
            local.last_error = Some(format!("{e:#}"));
            // Transport and unsigned errors never erase a valid offline lease.
            status_locked(&local)
        }
    }
}
fn new_nonce() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}
#[tauri::command]
pub async fn license_refresh(server: Option<String>) -> Result<Status, String> {
    refresh(true, server).await.map_err(|e| e.to_string())
}
/// Check the configured license service without changing the local certificate.
/// The UI uses this for a live connection indicator independent of activation state.
#[tauri::command]
pub async fn license_ping(server: String) -> Result<(), String> {
    async fn ping(server: String) -> Result<()> {
        let server = server_url(&server)?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        let response = client
            .get(format!("{server}/health"))
            .send()
            .await
            .map_err(|_| service_unavailable())?;
        ensure!(
            response.status().is_success(),
            "授权服务不可用 / License service unavailable"
        );
        let value: serde_json::Value = response
            .json()
            .await
            .map_err(|_| anyhow!("授权服务响应无效 / Invalid license service response"))?;
        ensure!(
            value.get("ok").and_then(serde_json::Value::as_bool) == Some(true),
            "授权服务响应无效 / Invalid license service response"
        );
        Ok(())
    }
    ping(server)
        .await
        .map_err(|error| {
            if error.to_string().contains("授权服务连接失败") {
                service_unavailable()
            } else {
                error
            }
        })
        .map_err(|e| format!("{e:#}"))
}
pub async fn maintain() {
    loop {
        let _ = tauri::async_runtime::spawn_blocking(|| {
            let _ = machine_id();
            if let Ok(mut local) = local().lock() {
                let now = unix_now().max(
                    local
                        .baseline
                        .saturating_add(local.started.elapsed().as_secs()),
                );
                if local.claims.is_some() && now > local.saved.max_seen {
                    let mut saved = local.saved.clone();
                    saved.max_seen = now;
                    if persist(&saved).is_ok() {
                        local.saved = saved;
                    }
                }
            }
        })
        .await;
        let _ = refresh(false, None).await;
        // Wake frequently so a newly changed server-side license is observed
        // promptly; refresh_after and last_attempt still cap network calls.
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> serde_json::Value {
        serde_json::from_str(include_str!("../test-fixtures/license.json")).unwrap()
    }
    fn claim(name: &str) -> Claims {
        let f = fixture();
        verify_with(
            f[name].as_str().unwrap(),
            f["public_key"].as_str().unwrap(),
            f["device_id"].as_str().unwrap(),
        )
        .unwrap()
    }
    #[test]
    fn signed_node_certificates_enforce_expiry_offline_and_revocation() {
        let c = claim("active");
        assert_eq!(classify(Some(&c), c.iat, false, false), "active");
        assert_eq!(classify(Some(&c), c.exp - 1, false, false), "active");
        assert_eq!(classify(Some(&c), c.exp, false, false), "offline_expired");
        assert_eq!(classify(Some(&c), c.iat, true, false), "clock_error");
        assert_eq!(
            classify(Some(&claim("revoked")), c.iat, false, false),
            "revoked"
        );
        assert_eq!(
            classify(Some(&claim("expired")), c.iat, false, false),
            "expired"
        );
        let mut c = c;
        c.expires_at = Some(c.iat + 10);
        assert_eq!(classify(Some(&c), c.iat + 10, false, false), "expired");
        assert_eq!(classify(None, c.iat, false, false), "unactivated");
        assert_eq!(classify(Some(&c), c.iat, false, true), "invalid");
    }

    #[test]
    fn decrypts_server_network_config_with_socks5h_proxy_url() {
        let activation_token = "activation-token-fixture";
        let plaintext = br#"{"enabled":true,"proxies":["socks5h://user:pass@proxy.example:1080"],"rotation":"round_robin","geo_provider":"ipwho.is"}"#;
        let key = Sha256::digest(format!("niuniu-network-config-v1:{activation_token}").as_bytes());
        let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
        let nonce = [7u8; 12];
        let encrypted = cipher.encrypt(Nonce::from_slice(&nonce), plaintext.as_ref()).unwrap();
        let (ciphertext, tag) = encrypted.split_at(encrypted.len() - 16);
        let encode = |value: &[u8]| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(value);
        let value = format!("{}.{}.{}", encode(&nonce), encode(tag), encode(ciphertext));

        let config = decrypt_network_config(&value, activation_token).unwrap();
        assert!(config.enabled);
        assert_eq!(config.proxies, ["socks5h://user:pass@proxy.example:1080"]);
        assert_eq!(config.geo_provider, "ipwho.is");
    }
    #[test]
    fn tampering_wrong_device_wrong_key_and_excess_grace_are_rejected() {
        let f = fixture();
        let public = f["public_key"].as_str().unwrap();
        let device = f["device_id"].as_str().unwrap();
        assert!(verify_with(f["active"].as_str().unwrap(), public, "another-device").is_err());
        for name in [
            "tampered",
            "wrong_key",
            "excess_grace",
            "wrong_audience",
            "hs256",
        ] {
            assert!(
                verify_with(f[name].as_str().unwrap(), public, device).is_err(),
                "{name}"
            );
        }
    }
    #[test]
    fn remote_http_credentials_redirect_parameters_are_not_allowed() {
        assert!(server_url("http://127.0.0.1:8790/").is_ok());
        assert!(server_url("https://192.0.2.1:8790").is_ok());
        for raw in [
            "http://example.com",
            "http://127.0.0.1.evil.test",
            "https://user:pass@example.com",
            "https://example.com?token=x",
            "file:///tmp/license",
            "https://example.com/#fragment",
        ] {
            assert!(server_url(raw).is_err(), "{raw}");
        }
    }

    #[test]
    fn legacy_localhost_default_migrates_but_custom_server_is_preserved() {
        let mut legacy = Saved {
            server_url: "http://127.0.0.1:8790/".into(),
            ..Saved::default()
        };
        assert!(migrate_legacy_default_server(
            &mut legacy,
            "https://dmg.88honpay.com"
        ));
        assert_eq!(legacy.server_url, "https://dmg.88honpay.com");

        let mut custom = Saved {
            server_url: "https://licenses.customer.example".into(),
            ..Saved::default()
        };
        assert!(!migrate_legacy_default_server(
            &mut custom,
            "https://dmg.88honpay.com"
        ));
        assert_eq!(custom.server_url, "https://licenses.customer.example");
    }

    #[test]
    fn connection_failure_message_does_not_contain_endpoint_details() {
        let message = service_unavailable().to_string();
        assert_eq!(message, "授权服务连接失败 / License service unavailable");
        assert!(!message.contains("http"));
        assert!(!message.contains("127.0.0.1"));
    }

    #[test]
    fn only_missing_quick_check_routes_trigger_legacy_compatibility() {
        assert!(is_unsupported_quick_check(
            "v1/network-config/check",
            reqwest::StatusCode::NOT_FOUND
        ));
        assert!(is_unsupported_quick_check(
            "v1/network-config/check",
            reqwest::StatusCode::METHOD_NOT_ALLOWED
        ));
        assert!(!is_unsupported_quick_check(
            "v1/network-config/check",
            reqwest::StatusCode::INTERNAL_SERVER_ERROR
        ));
        assert!(!is_unsupported_quick_check(
            "v1/refresh",
            reqwest::StatusCode::NOT_FOUND
        ));
    }
    #[tokio::test]
    async fn real_service_activation_launch_gate_offline_renewal_and_unbinding() {
        use std::io::BufRead;
        struct Fixture {
            child: std::process::Child,
            root: std::path::PathBuf,
        }
        impl Drop for Fixture {
            fn drop(&mut self) {
                let _ = self.child.kill();
                let _ = self.child.wait();
                let _ = std::fs::remove_dir_all(&self.root);
            }
        }
        let root =
            std::env::temp_dir().join(format!("niuniu-license-e2e-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let node = std::env::var("NIUNIU_LICENSE_TEST_NODE").unwrap_or_else(|_| "node".into());
        let child = std::process::Command::new(node)
            .arg(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../services/license-server/tests/fixture-server.mjs"
            ))
            .arg(&root)
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut fixture = Fixture {
            child,
            root: root.clone(),
        };
        let mut line = String::new();
        let mut fixture_stdout = std::io::BufReader::new(fixture.child.stdout.take().unwrap());
        fixture_stdout.read_line(&mut line).unwrap();
        // The service also logs requests after its initial address. Drain the
        // pipe for its lifetime so those logs cannot terminate it with EPIPE.
        std::thread::spawn(move || {
            for line in fixture_stdout.lines() {
                if line.is_err() {
                    break;
                }
            }
        });
        let info: serde_json::Value =
            serde_json::from_str(&line).expect("Node 24 fixture server should start");
        let server = info["server"].as_str().unwrap().to_owned();
        assert!(TEST_CONFIG
            .set(Config {
                server_url: server.clone(),
                public_key: info["public_key"].as_str().unwrap().into()
            })
            .is_ok());
        assert!(TEST_ROOT.set(root.clone()).is_ok());
        let preserved = root.join("user-data.json");
        std::fs::write(&preserved, b"existing customer data").unwrap();
        assert!(!status().unwrap().can_launch);
        let error = crate::launch::launch_profile_synced("missing", false, false, None, 0, "")
            .await
            .err()
            .expect("launch should be rejected")
            .to_string();
        assert!(error.contains("授权不可用"), "{error}");
        assert!(!error.contains("revoked"), "{error}");
        let client = reqwest::Client::new();
        let create: serde_json::Value = client
            .post(format!("{server}/v1/admin/licenses"))
            .bearer_auth("fixture-only-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx")
            .json(&serde_json::json!({"label":"E2E test", "days":1}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let activated = license_activate(
            server.clone(),
            create["code"].as_str().unwrap().into(),
            "E2E device".into(),
        )
        .await
        .unwrap();
        assert!(activated.can_launch);
        require_launch().unwrap();
        assert!(next_upstream_proxy().unwrap().is_none());
        let network_url = format!("{server}/v1/admin/network-config");
        let network = |enabled| client.post(&network_url)
            .bearer_auth("fixture-only-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx")
            .json(&serde_json::json!({"enabled":enabled,"rotation":"round_robin","geo_provider":"ipwho.is",
                "proxies":[{"id":"upstream","label":"Test","endpoint":"socks5h://127.0.0.1:1080"}]}))
            .send();
        let watcher = tokio::spawn(watch_network_config_with_interval(Duration::from_millis(25)));
        let quick_started = Instant::now();
        assert!(network(true).await.unwrap().status().is_success());
        assert!(!status().unwrap().upstream_proxy_enabled, "Cached lease still has the old route");
        tokio::time::timeout(Duration::from_secs(1), async {
            loop {
                if status().is_ok_and(|status| status.upstream_proxy_enabled) { break; }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }).await.expect("Background fast-check should apply a changed route within one second");
        assert!(quick_started.elapsed() < Duration::from_secs(1), "Fast network config propagation must complete in under one second: {:?}", quick_started.elapsed());
        watcher.abort(); let _ = watcher.await;
        assert!(status().unwrap().upstream_proxy_enabled);
        assert!(!check_network_config_now().await.unwrap(), "Unchanged routes use the lightweight no-update response");
        let (first, second) = tokio::join!(refresh_for_launch(), refresh_for_launch());
        first.unwrap();
        second.unwrap();
        assert!(status().unwrap().upstream_proxy_enabled);
        assert_eq!(status().unwrap().upstream_proxy_count, 1);
        assert_eq!(next_upstream_proxy().unwrap().map(|route| route.primary).as_deref(), Some("socks5h://127.0.0.1:1080"));
        {
            let mut guard = local().lock().unwrap();
            let claims = guard.claims.as_mut().unwrap();
            let valid = std::mem::replace(&mut claims.network_config_encrypted, "corrupted".into());
            drop(guard);
            assert!(next_upstream_proxy().is_err(), "Invalid routing must never silently become direct");
            local().lock().unwrap().claims.as_mut().unwrap().network_config_encrypted = valid;
        }
        assert!(network(false).await.unwrap().status().is_success());
        assert!(check_network_config_now().await.unwrap(), "Disabling the per-device route is applied without manual license verification");
        assert!(!status().unwrap().upstream_proxy_enabled, "Next launch must observe server changes before the periodic timer");
        assert!(next_upstream_proxy().unwrap().is_none());
        let large_pool = serde_json::json!({
            "enabled":true,"rotation":"round_robin","rotation_enabled":true,"selected_proxy_id":"","pre_proxy_id":"","geo_provider":"ipwho.is",
            "proxies":(0..20).map(|i| serde_json::json!({"id":format!("large-{i}"),"label":"UTF8 credentials","endpoint":"http://proxy.example:8080","username":"账".repeat(20),"password":"密".repeat(100)})).collect::<Vec<_>>()
        });
        assert!(client.post(&network_url).bearer_auth("fixture-only-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx")
            .json(&large_pool).send().await.unwrap().status().is_success());
        refresh_for_launch().await.unwrap();
        assert!(status().unwrap().upstream_proxy_enabled, "A valid large signed proxy pool must be received completely: {:?}", status().unwrap().last_error);
        assert!(local().lock().unwrap().saved.certificate.len() > 32768);
        assert!(network(false).await.unwrap().status().is_success());
        refresh_for_launch().await.unwrap();
        let error = crate::launch::launch_profile_synced("missing", false, false, None, 0, "")
            .await
            .err()
            .expect("launch should be rejected")
            .to_string();
        assert!(
            !error.contains("授权不可用"),
            "Valid license must pass the common launch gate"
        );
        let saved = local().lock().unwrap().saved.clone();
        assert!(accept_reply(
            Reply {
                certificate: saved.certificate,
                activation_token: None
            },
            server.clone(),
            false,
            &new_nonce(),
            None,
            None,
        )
        .is_err());
        assert!(
            status().unwrap().can_launch,
            "Replay must not overwrite a valid lease"
        );
        let previous_server = local().lock().unwrap().saved.server_url.clone();
        let switched = refresh(true, Some("http://127.0.0.1:1".into()))
            .await
            .unwrap();
        assert!(switched.can_launch);
        assert_eq!(switched.server_url, previous_server);
        assert!(switched
            .last_error
            .as_deref()
            .is_some_and(|message| message.contains("授权服务连接失败")));
        let (saved_code, saved_activation_id) = {
            let mut local = local().lock().unwrap();
            let claims = local.claims.as_mut().unwrap();
            let activation_id = claims.activation_id.clone();
            claims.activation_id = "missing-on-this-server".into();
            let code = local.saved.activation_code.clone();
            local.saved.activation_code = "invalid-recovery-code".into();
            (code, activation_id)
        };
        let switched = refresh(true, Some(format!("{server}/"))).await.unwrap();
        assert!(
            switched.can_launch,
            "A failed server switch must preserve a valid local lease"
        );
        assert!(
            switched
                .last_error
                .as_deref()
                .is_some_and(|message| message.contains("激活码无效")),
            "The failed recovery should be visible without invalidating the lease: {:?}",
            switched.last_error
        );
        {
            let mut local = local().lock().unwrap();
            local.saved.activation_code = saved_code;
            local.claims.as_mut().unwrap().activation_id = saved_activation_id;
        }
        let initial_expiry = activated.expires_at.unwrap();
        let future = unix_now() + 86401;
        TEST_TIME.store(future, std::sync::atomic::Ordering::Relaxed);
        std::fs::write(root.join("time"), future.to_string()).unwrap();
        assert_eq!(refresh(true, None).await.unwrap().state, "expired");
        assert!(require_launch().is_err());
        let license_url = format!(
            "{server}/v1/admin/licenses/{}",
            create["id"].as_str().unwrap()
        );
        let update = |body: serde_json::Value| {
            client
                .post(&license_url)
                .bearer_auth("fixture-only-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx")
                .json(&body)
                .send()
        };
        assert!(update(serde_json::json!({"action":"renew", "days":30}))
            .await
            .unwrap()
            .status()
            .is_success());
        assert_eq!(status().unwrap().state, "expired");
        let launch_error = crate::launch::launch_profile("missing", false, false).await.err().unwrap();
        assert!(!launch_error.to_string().contains("授权已到期"), "Online renewal must be checked before the cached launch gate");
        let renewed = status().unwrap();
        assert!(renewed.can_launch);
        assert!(renewed.expires_at.unwrap() > initial_expiry);
        assert!(
            update(serde_json::json!({"action":"set_disabled", "disabled":true}))
                .await
                .unwrap()
                .status()
                .is_success()
        );
        assert_eq!(refresh(true, None).await.unwrap().state, "revoked");
        assert!(require_launch().is_err());
        assert!(
            update(serde_json::json!({"action":"set_disabled", "disabled":false}))
                .await
                .unwrap()
                .status()
                .is_success()
        );
        assert_eq!(status().unwrap().state, "revoked");
        let _ = crate::launch::launch_profile("missing", false, false).await;
        assert!(status().unwrap().can_launch, "Restoring a license must recover on launch without a manual refresh");
        let activation_id = local()
            .lock()
            .unwrap()
            .claims
            .as_ref()
            .unwrap()
            .activation_id
            .clone();
        assert!(
            update(serde_json::json!({"action":"unbind", "activation_id":activation_id}))
                .await
                .unwrap()
                .status()
                .is_success()
        );
        assert_eq!(refresh(true, None).await.unwrap().state, "revoked");
        {
            let mut local = local().lock().unwrap();
            local.saved.activation_token = "legacy-client-token".into();
            persist(&local.saved).unwrap();
        }
        let device_id = machine_id().unwrap();
        let bind_url = format!(
            "{server}/v1/admin/licenses/{}/bind",
            create["id"].as_str().unwrap()
        );
        assert!(client
            .post(&bind_url)
            .bearer_auth("fixture-only-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx")
            .json(&serde_json::json!({"device_id": device_id, "device_name": "Restored device"}))
            .send()
            .await
            .unwrap()
            .status()
            .is_success());
        assert!(
            refresh(true, None).await.unwrap().can_launch,
            "legacy credentials must recover through activation"
        );
        assert!(
            license_activate(
                server.clone(),
                create["code"].as_str().unwrap().into(),
                "Reactivated device".into()
            )
            .await
            .unwrap()
            .can_launch
        );
        fixture.child.kill().unwrap();
        fixture.child.wait().unwrap();
        let offline = refresh(true, None).await.unwrap();
        assert!(offline.can_launch);
        assert!(offline.last_error.is_some());
        refresh_for_launch().await.unwrap();
        assert!(next_upstream_proxy().unwrap().is_none());
        {
            let mut local = local().lock().unwrap();
            local.baseline = local.claims.as_ref().unwrap().exp;
        }
        assert_eq!(status().unwrap().state, "offline_expired");
        assert!(require_launch().is_err());
        assert_eq!(std::fs::read(preserved).unwrap(), b"existing customer data");
        assert!(saved_path().unwrap().exists());
    }
}
