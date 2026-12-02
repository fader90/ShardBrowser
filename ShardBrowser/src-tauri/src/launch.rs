use crate::{
    bookmarks, extensions,
    process::{self, Tracker},
    profile, proxy, settings, store,
};
use anyhow::{ensure, Context, Result};
use include_dir::{include_dir, Dir};
use std::path::{Path, PathBuf};
use std::process::Stdio;

static EMBEDDED_EXTENSION: Dir<'_> =
    include_dir!("$CARGO_MANIFEST_DIR/browser-extension/shardx-web-assistant");
static EMBEDDED_NOTIFICATION_BRIDGE: Dir<'_> =
    include_dir!("$CARGO_MANIFEST_DIR/browser-extension/shardx-notification-bridge");

const LAUNCH_GEO_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
const LAUNCH_UDP_PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
const LAUNCH_DIRECT_UDP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);

#[cfg(any(target_os = "windows", test))]
fn windows_background_args(embedded: bool) -> &'static [&'static str] {
    if embedded {
        &["--disable-backgrounding-occluded-windows"]
    } else {
        &["--disable-background-timer-throttling", "--disable-renderer-backgrounding",
            "--disable-backgrounding-occluded-windows"]
    }
}

#[cfg(test)]
#[test]
fn embedded_windows_profiles_use_background_budgets_without_changing_standalone_windows() {
    assert_eq!(windows_background_args(true), &["--disable-backgrounding-occluded-windows"]);
    assert_eq!(windows_background_args(false).len(), 3);
    assert!(windows_background_args(false).contains(&"--disable-background-timer-throttling"));
    assert!(windows_background_args(false).contains(&"--disable-renderer-backgrounding"));
}

#[derive(Default)]
struct AutoGeoResult {
    lookup_attempted: bool,
    public_ip: Option<String>,
}

async fn geo_check_for_launch(
    proxy_opt: Option<&proxy::ProxyEntry>,
    chained_proxy: Option<&str>,
) -> Result<proxy::GeoInfo> {
    let lookup = proxy::geo_check_for_launch(proxy_opt, chained_proxy);
    tokio::time::timeout(LAUNCH_GEO_TIMEOUT, lookup)
        .await
        .map_err(|_| anyhow::anyhow!("geo lookup exceeded the 5s launch budget"))?
}

async fn probe_udp_for_launch(entry: &proxy::ProxyEntry) -> Result<u128> {
    tokio::time::timeout(LAUNCH_UDP_PROBE_TIMEOUT, proxy::probe_udp(entry))
        .await
        .map_err(|_| anyhow::anyhow!("UDP relay probe exceeded the 5s launch budget"))?
}

#[derive(Default)]
struct FailedRouteProbes(std::collections::HashMap<String, std::time::Instant>);
impl FailedRouteProbes {
    fn recent(&self, key: &str) -> bool {
        self.0.get(key).is_some_and(|at| at.elapsed() < std::time::Duration::from_secs(30))
    }
    fn record(&mut self, key: String) {
        self.0.retain(|_, at| at.elapsed() < std::time::Duration::from_secs(30));
        if self.0.len() >= 64 { self.0.clear(); }
        self.0.insert(key, std::time::Instant::now());
    }
}
fn failed_route_probes() -> &'static std::sync::Mutex<FailedRouteProbes> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<FailedRouteProbes>> = std::sync::OnceLock::new();
    CACHE.get_or_init(Default::default)
}
fn route_probe_key(upstream: &crate::licensing::ProxyRoute, bound: Option<&proxy::ProxyEntry>) -> String {
    use sha2::{Digest, Sha256};
    // No raw proxy credentials are stored or logged by this cache.
    format!("{:x}", Sha256::digest(format!("{}\n{:?}\n{}", upstream.primary, upstream.pre_proxy,
        bound.and_then(|entry| serde_json::to_string(entry).ok()).unwrap_or_default())))
}

async fn can_send_udp_for_launch() -> bool {
    tokio::time::timeout(LAUNCH_DIRECT_UDP_TIMEOUT, proxy::can_send_udp_directly())
        .await
        .unwrap_or(false)
}

/// Launch result: OS pid plus CDP endpoint when remote-debugging is on.
pub struct LaunchOutcome {
    pub pid: u32,
    pub cdp: Option<process::CdpInfo>,
    /// Why `cdp` is empty, so a client knows to poll rather than guess.
    pub cdp_error: Option<String>,
}

/// The built-in webpage assistant is shipped with the launcher and loaded into
/// every niuniu profile. Installed bundles use Tauri's resource directory;
/// portable executables extract their compile-time copy on first use.
fn built_in_extension_name_is_supported(name: Option<&str>) -> bool {
    matches!(name, Some("niuniu" | "niuniu · 本地9000"))
}

fn embedded_extension_version() -> Result<String> {
    let manifest = EMBEDDED_EXTENSION
        .get_file("manifest.json")
        .context("built-in browser extension is missing its manifest")?;
    let manifest: serde_json::Value = serde_json::from_slice(manifest.contents())
        .context("built-in browser extension manifest is invalid")?;
    ensure!(
        built_in_extension_name_is_supported(manifest.get("name").and_then(|v| v.as_str())),
        "built-in browser extension has an unexpected name"
    );
    let version = manifest
        .get("version")
        .and_then(|v| v.as_str())
        .context("built-in browser extension has no version")?;
    ensure!(
        !version.is_empty()
            && version
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-'),
        "built-in browser extension has an invalid version"
    );
    Ok(version.to_string())
}

fn extension_directory_is_current(path: &Path, version: &str) -> bool {
    let manifest = match std::fs::read(path.join("manifest.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
    {
        Some(manifest) => manifest,
        None => return false,
    };
    if !built_in_extension_name_is_supported(manifest.get("name").and_then(|v| v.as_str()))
        || manifest.get("version").and_then(|v| v.as_str()) != Some(version)
    {
        return false;
    }

    EMBEDDED_EXTENSION.files().all(|file| {
        std::fs::read(path.join(file.path()))
            .is_ok_and(|contents| contents.as_slice() == file.contents())
    })
}

/// Resolve a complete copy of the exact embedded extension. Never report
/// success for a stale or partially extracted directory.
fn bundled_extension_path() -> Result<PathBuf> {
    let version = embedded_extension_version()?;
    if let Some(app) = crate::app_handle() {
        use tauri::Manager;
        if let Ok(root) = app.path().resource_dir() {
            let path = root.join("browser-extension").join("shardx-web-assistant");
            if extension_directory_is_current(&path, &version) {
                eprintln!(
                    "[launcher] using bundled browser extension v{version}: {}",
                    path.display()
                );
                return Ok(path);
            }
        }
    }
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("browser-extension")
        .join("shardx-web-assistant");
    if extension_directory_is_current(&path, &version) {
        eprintln!(
            "[launcher] using development browser extension v{version}: {}",
            path.display()
        );
        return Ok(path);
    }

    extract_embedded_extension(&version)
}

fn extract_embedded_extension(version: &str) -> Result<PathBuf> {
    let root = crate::runtime::runtime_dir()
        .context("resolve embedded browser extension cache directory")?
        .join("browser-extension");
    extract_embedded_extension_at(&root, version)
}

fn extract_embedded_extension_at(root: &Path, version: &str) -> Result<PathBuf> {
    std::fs::create_dir_all(&root).context("create embedded browser extension cache directory")?;
    let path = root.join(format!("shardx-web-assistant-{version}"));
    let complete = path.join(".complete");
    if std::fs::read_to_string(&complete).is_ok_and(|stamp| stamp.trim() == version)
        && extension_directory_is_current(&path, version)
    {
        eprintln!(
            "[launcher] using cached browser extension v{version}: {}",
            path.display()
        );
        return Ok(path);
    }

    if path.exists() {
        std::fs::remove_dir_all(&path).context("remove stale embedded browser extension")?;
    }
    std::fs::create_dir_all(&path)
        .context("create embedded browser extension version directory")?;
    if let Err(error) = EMBEDDED_EXTENSION.extract(&path) {
        let _ = std::fs::remove_dir_all(&path);
        return Err(error).context("extract built-in browser extension");
    }
    std::fs::write(&complete, version).context("finish built-in browser extension extraction")?;
    ensure!(
        extension_directory_is_current(&path, version),
        "extracted browser extension is incomplete or does not match v{version}"
    );
    eprintln!(
        "[launcher] extracted browser extension v{version}: {}",
        path.display()
    );
    Ok(path)
}

pub(crate) fn stage_notification_bridge(
    user_data_dir: &Path,
    profile_id: &str,
    port: u16,
    token: &str,
) -> Result<PathBuf> {
    let manifest = EMBEDDED_NOTIFICATION_BRIDGE
        .get_file("manifest.json")
        .context("built-in notification bridge is missing its manifest")?;
    let mut manifest: serde_json::Value = serde_json::from_slice(manifest.contents())
        .context("built-in notification bridge manifest is invalid")?;
    let version = manifest
        .get("version")
        .and_then(|value| value.as_str())
        .context("built-in notification bridge has no version")?.to_owned();
    ensure!(
        !version.is_empty(),
        "built-in notification bridge has an empty version"
    );
    let path = user_data_dir.join("ShardXWhatsAppNotificationBridge");
    // Chromium can restart a registered MV3 worker using its previous script
    // URL before it refreshes an unpacked manifest. Keep content-addressed
    // scripts and their imports available; requests read the current
    // connection.json, so retained workers never need the previous token.
    std::fs::create_dir_all(&path)
        .context("create profile WhatsApp notification bridge")?;
    for file in EMBEDDED_NOTIFICATION_BRIDGE.files() {
        let destination = path.join(file.path());
        if let Some(parent) = destination.parent() {
            std::fs::create_dir_all(parent).context("create notification bridge directory")?;
        }
        std::fs::write(destination, file.contents())
            .context("write notification bridge file")?;
    }
    let settings = serde_json::json!({
        "enabled": true,
        "port": port,
        "profileId": profile_id,
        "token": token,
        "systemNotifications": cfg!(target_os = "windows"),
    });
    std::fs::write(
        path.join("settings.js"),
        format!("globalThis.SHARDX_NOTIFICATION_SETTINGS = Object.freeze({settings});\n"),
    )
    .context("write notification bridge settings")?;
    // Unlike cached importScripts, fetch(cache:no-store) reads the new launch
    // port/token even when Chromium retained the extension's script cache.
    std::fs::write(path.join("connection.json"), serde_json::to_vec(&settings)?)
        .context("write live notification bridge connection")?;
    std::fs::write(path.join("bundle-version.txt"), format!("{version}\n"))
        .context("write notification bridge version marker")?;
    // Unpacked MV3 worker registrations survive browser restarts. Keep their
    // entrypoint stable when only the ephemeral delivery port/token changes;
    // rotating that URL can strand the previous registration. The worker
    // fetches connection.json for each delivery instead of using cached secrets.
    // Only platform policy belongs in its content-addressed import.
    use sha2::{Digest, Sha256};
    let worker_settings = serde_json::json!({
        "systemNotifications": cfg!(target_os = "windows"),
    });
    let settings_bytes = format!(
        "globalThis.SHARDX_NOTIFICATION_SETTINGS = Object.freeze({worker_settings});\n"
    ).into_bytes();
    let settings_name = format!("settings-{:x}.js", Sha256::digest(&settings_bytes));
    std::fs::write(path.join(&settings_name), settings_bytes)?;
    let background = std::fs::read_to_string(path.join("background.js"))?
        .replace("importScripts(\"settings.js\")", &format!("importScripts(\"{settings_name}\")"));
    let background_name = format!("background-{:x}.js", Sha256::digest(background.as_bytes()));
    std::fs::write(path.join(&background_name), background)?;
    manifest["background"]["service_worker"] = serde_json::json!(background_name);
    for script in manifest["content_scripts"].as_array_mut().into_iter().flatten() {
        for entry in script["js"].as_array_mut().into_iter().flatten() {
            let name = entry.as_str().context("invalid notification content script")?;
            let bytes = std::fs::read(path.join(name))?;
            let stem = Path::new(name).file_stem().and_then(|value| value.to_str())
                .context("invalid notification content script name")?;
            let hashed = format!("{stem}-{:x}.js", Sha256::digest(&bytes));
            std::fs::write(path.join(&hashed), bytes)?;
            *entry = serde_json::json!(hashed);
        }
    }
    std::fs::write(path.join("manifest.json"), serde_json::to_vec_pretty(&manifest)?)
        .context("write cache-addressed notification bridge manifest")?;
    Ok(path)
}

#[cfg(test)]
mod embedded_extension_tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            Self(
                std::env::temp_dir()
                    .join(format!("niuniu-extension-cache-{}", uuid::Uuid::new_v4())),
            )
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn built_in_extension_names_accept_formal_and_local_only() {
        assert!(built_in_extension_name_is_supported(Some("niuniu")));
        assert!(built_in_extension_name_is_supported(Some("niuniu · 本地9000")));
        for name in [None, Some(""), Some("other"), Some("niuniu · unexpected")] {
            assert!(!built_in_extension_name_is_supported(name));
        }
    }

    #[test]
    fn embedded_extension_cache_rejects_wrong_manifest_identity_and_missing_files() {
        let version = embedded_extension_version().unwrap();
        let temp = TempDir::new();
        let path = extract_embedded_extension_at(&temp.0, &version).unwrap();
        assert!(extension_directory_is_current(&path, &version));
        let manifest_path = path.join("manifest.json");
        let original = std::fs::read(&manifest_path).unwrap();
        let mut manifest: serde_json::Value = serde_json::from_slice(&original).unwrap();
        manifest["name"] = serde_json::json!("other");
        std::fs::write(&manifest_path, serde_json::to_vec(&manifest).unwrap()).unwrap();
        assert!(!extension_directory_is_current(&path, &version));
        std::fs::write(&manifest_path, &original).unwrap();
        assert!(!extension_directory_is_current(&path, "0.0.0"));
        let script = EMBEDDED_EXTENSION.files()
            .find(|file| file.path().extension().is_some_and(|ext| ext == "js"))
            .unwrap();
        std::fs::remove_file(path.join(script.path())).unwrap();
        assert!(!extension_directory_is_current(&path, &version));
        let rebuilt = extract_embedded_extension_at(&temp.0, &version).unwrap();
        assert!(extension_directory_is_current(&rebuilt, &version));
    }

    #[test]
    fn embedded_extension_extracts_all_current_files_and_rebuilds_same_size_stale_cache() {
        let version = embedded_extension_version().unwrap();
        let temp = TempDir::new();
        let path = extract_embedded_extension_at(&temp.0, &version).unwrap();
        assert!(extension_directory_is_current(&path, &version));

        let script = EMBEDDED_EXTENSION
            .files()
            .find(|file| file.path().extension().is_some_and(|ext| ext == "js"))
            .unwrap();
        let extracted_script = path.join(script.path());
        let embedded_script = script.contents();
        let stale_script = vec![b'x'; embedded_script.len()];
        assert_ne!(stale_script.as_slice(), embedded_script);
        std::fs::write(&extracted_script, stale_script).unwrap();
        assert!(!extension_directory_is_current(&path, &version));
        let rebuilt = extract_embedded_extension_at(&temp.0, &version).unwrap();
        assert_eq!(rebuilt, path);
        assert_eq!(std::fs::read(&extracted_script).unwrap(), embedded_script);
        assert!(extension_directory_is_current(&rebuilt, &version));
        assert_eq!(
            std::fs::read_to_string(rebuilt.join(".complete")).unwrap(),
            version
        );
    }

    #[test]
    fn notification_bridge_is_profile_scoped_and_uses_a_fresh_runtime_token() {
        let temp = TempDir::new();
        let path = stage_notification_bridge(
            &temp.0,
            "profile-a",
            41234,
            "runtime-token-12345678901234567890",
        )
        .unwrap();
        let settings = std::fs::read_to_string(path.join("settings.js")).unwrap();
        let manifest: serde_json::Value =
            serde_json::from_slice(&std::fs::read(path.join("manifest.json")).unwrap()).unwrap();

        assert!(settings.contains("\"port\":41234"));
        assert!(settings.contains("\"profileId\":\"profile-a\""));
        assert!(settings.contains("runtime-token-12345678901234567890"));
        assert_eq!(manifest["name"], "niuniu 浏览器提醒");
        assert_eq!(manifest["version"], "1.2.2");
        let worker = manifest["background"]["service_worker"].as_str().unwrap();
        assert!(worker.starts_with("background-") && path.join(worker).is_file());
        let background = std::fs::read_to_string(path.join(worker)).unwrap();
        assert!(background.contains("importScripts(\"settings-"));
        assert!(background.contains("connection.json"));
        for name in manifest["content_scripts"][0]["js"].as_array().unwrap() {
            let name = name.as_str().unwrap();
            assert!(name.contains('-') && path.join(name).is_file());
        }
        for permission in ["notifications", "tabs"] {
            assert!(manifest["permissions"].as_array().unwrap().iter()
                .any(|value| value == permission));
        }
        assert!(manifest["host_permissions"].as_array().unwrap().iter()
            .any(|value| value == "https://web.whatsapp.com/*"));
        assert!(path.join("notification-icon.png").is_file());
        assert_eq!(
            std::fs::read_to_string(path.join("bundle-version.txt")).unwrap().trim(),
            manifest["version"].as_str().unwrap()
        );
        assert_eq!(manifest["options_ui"]["page"], "diagnostics.html");
        for file in ["diagnostics.html", "diagnostics.js", "diagnostics.css"] {
            assert!(path.join(file).is_file(), "missing diagnostic asset: {file}");
        }
        let first_worker = worker.to_owned();
        let first_settings = background.split("importScripts(\"").nth(1).unwrap()
            .split('"').next().unwrap().to_owned();
        stage_notification_bridge(&temp.0, "profile-a", 41235, "a-fresh-runtime-token").unwrap();
        let next: serde_json::Value = serde_json::from_slice(&std::fs::read(path.join("manifest.json")).unwrap()).unwrap();
        assert_eq!(next["background"]["service_worker"], first_worker,
            "rotating delivery credentials must not rotate the MV3 registration");
        assert!(path.join(&first_worker).is_file(),
            "Chromium may restart the previously registered MV3 worker after relaunch");
        assert!(path.join(first_settings).is_file(),
            "the registered worker must retain its imported settings script");
        let connection: serde_json::Value = serde_json::from_slice(&std::fs::read(path.join("connection.json")).unwrap()).unwrap();
        assert_eq!(connection["port"], 41235);
        assert_eq!(connection["token"], "a-fresh-runtime-token");
        assert_eq!(
            manifest["description"],
            "Shows WhatsApp Web unread message counts on the browser icon."
        );
        assert!(!manifest["name"].as_str().unwrap().contains("ShardX"));
        assert!(!manifest["description"].as_str().unwrap().contains("ShardX"));
        assert!(manifest["background"]["service_worker"].as_str().unwrap().starts_with("background-"));
        assert!(manifest["host_permissions"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!("http://127.0.0.1/*")));
    }
}

/// Resolve the niuniu executable from settings, runtime cache, or dev guess.
pub fn resolve_binary() -> Result<PathBuf> {
    if let Some(locked) = crate::engine_lock::load_configured()? {
        return Ok(locked.binary_path);
    }
    if let Some(p) = settings::load()?.browser_path {
        let pb = PathBuf::from(p);
        if pb.exists() {
            return Ok(pb);
        }
    }
    if let Ok(pb) = crate::runtime::binary_path() {
        if pb.exists() {
            return Ok(pb);
        }
    }
    #[cfg(target_os = "macos")]
    let guess = "/Applications/niuniu Browser.app/Contents/MacOS/niuniu";
    #[cfg(target_os = "windows")]
    let guess = "C:\\Program Files\\niuniu Browser\\niuniu.exe";
    #[cfg(target_os = "linux")]
    let guess = "/opt/shardx/shardx";
    let pb = PathBuf::from(guess);
    if pb.exists() {
        return Ok(pb);
    }
    anyhow::bail!("niuniu browser not installed yet — open Settings to download, or configure Browser path manually")
}

pub async fn launch_profile(
    profile_id: &str,
    enable_cdp: bool,
    headless: bool,
) -> Result<LaunchOutcome> {
    launch_profile_synced(profile_id, enable_cdp, headless, None, 0, "").await
}

/// As `launch_profile`, but joins the browser to a synchronisation group:
/// every profile launched under the same `sync_group` mirrors input.
pub async fn launch_profile_synced(
    profile_id: &str,
    enable_cdp: bool,
    headless: bool,
    sync_group: Option<&str>,
    bus_port: u16,
    bus_token: &str,
) -> Result<LaunchOutcome> {
    launch_profile_internal(profile_id, enable_cdp, headless, sync_group, bus_port, bus_token, None).await
}

pub(crate) async fn launch_profile_native(
    profile_id: &str,
    bus_port: u16,
    bus_token: &str,
    native: &crate::native_host::SpawnConfig,
) -> Result<LaunchOutcome> {
    launch_profile_internal(profile_id, true, native.headless(), None, bus_port, bus_token, Some(native)).await
}

async fn launch_profile_internal(
    profile_id: &str,
    enable_cdp: bool,
    headless: bool,
    sync_group: Option<&str>,
    bus_port: u16,
    bus_token: &str,
    native: Option<&crate::native_host::SpawnConfig>,
) -> Result<LaunchOutcome> {
    let launch_started = std::time::Instant::now();
    let phase_started = std::time::Instant::now();
    let _launch_guard = Tracker::shared().reserve(profile_id)?;
    // A cached expired/revoked lease can have been renewed on the server.
    // Refresh first, then enforce the current verified launch decision.
    crate::licensing::refresh_for_launch().await?;
    eprintln!(
        "[launcher] launch phase=license_gate elapsed_ms={}",
        phase_started.elapsed().as_millis()
    );

    let phase_started = std::time::Instant::now();
    let bin = resolve_binary()?;
    #[cfg(target_os = "macos")]
    if !crate::engine_lock::configured() {
        crate::brand_browser::prepare_browser_notifications(&bin)?;
    }
    let stored = profile::load_raw(profile_id)?;
    let udd = profile::user_data_dir(profile_id)?;

    // Stored proxy by id, else ephemeral inline (quick profiles, not in store).
    let bound_proxy = resolve_bound_proxy(&stored.meta, proxy::get)?;
    eprintln!(
        "[launcher] launch phase=profile_setup elapsed_ms={}",
        phase_started.elapsed().as_millis()
    );

    let upstream = crate::licensing::next_upstream_proxy()?;
    let mut proxy_shutdown = None;
    let mut chain_proxy = None;
    let phase_started = std::time::Instant::now();
    let browser_proxy = if let Some(upstream) = upstream.clone() {
        let relay = crate::proxy_engine::ProxyEngine::start(upstream, bound_proxy.clone()).await?;
        let entry = relay.browser_proxy();
        let address = entry.to_proxy_server_arg();
        chain_proxy = Some(entry);
        proxy_shutdown = Some(relay.into_shutdown());
        Some(address)
    } else {
        bound_proxy.as_ref().map(proxy::ProxyEntry::to_proxy_server_arg)
    };
    eprintln!(
        "[launcher] launch phase=proxy_setup elapsed_ms={}",
        phase_started.elapsed().as_millis()
    );

    // Strip `_meta` wrapper and resolve "auto" sentinels before serialising.
    let mut raw = stored.config.clone();
    raw.remove("_meta");
    // Profiles created before timezone was part of the default form keep a
    // stable zone on launch rather than inheriting the computer's timezone.
    crate::ensure_default_timezone(&mut raw);
    // Chrome only emits a small set of platform-version shapes. Correct
    // profiles imported from older templates before passing them to the engine.
    crate::settle_platform_version(&mut raw);
    if let Some(version) = crate::runtime::engine_version() {
        if crate::runtime::align_browser_version(&mut raw, &version) {
            eprintln!("[launcher] aligned launch profile browser version with installed engine {version}");
        }
    }

    // These network checks are independent. Running them together prevents a
    // slow SOCKS UDP relay probe from serially delaying auto-location lookup.
    let udp_check = async {
        let started = std::time::Instant::now();
        let result = if let Some(p) = chain_proxy.as_ref() {
            // Verify the entire configured chain through its SOCKS5 inbound.
            // Never bypass it or enable UDP on an unverified upstream route.
            let key = upstream.as_ref().map(|upstream| route_probe_key(upstream, bound_proxy.as_ref()));
            let recently_failed = key.as_ref().is_some_and(|key|
                failed_route_probes().lock().unwrap_or_else(|e| e.into_inner()).recent(key));
            let probe = if recently_failed {
                Err(anyhow::anyhow!("same route failed UDP verification within 30s; remains disabled"))
            } else { probe_udp_for_launch(p).await };
            match probe {
                Ok(ms) => {
                    eprintln!("[launcher] UDP relay verified through global proxy chain ({ms} ms)");
                    true
                }
                Err(error) => {
                    eprintln!("[launcher] global proxy chain UDP relay unverified: {error}");
                    if !recently_failed {
                        if let Some(key) = key { failed_route_probes().lock().unwrap_or_else(|e| e.into_inner()).record(key); }
                    }
                    false
                }
            }
        } else if let Some(p) = bound_proxy.as_ref() {
            if matches!(p.kind, proxy::ProxyKind::Socks5) {
                match probe_udp_for_launch(p).await {
                    Ok(ms) => {
                        eprintln!("[launcher] UDP relay OK ({ms} ms) for proxy {}", p.host);
                        true
                    }
                    Err(e) => {
                        // A failed probe does not mean the proxy has no relay. Some
                        // VPNs pass UDP for one application and drop it for another,
                        // and the launcher can be on the losing side while the
                        // browser it starts is not — measured on a Mac where the
                        // browser got STUN replies and a plain binary got none.
                        // Treating that as "no UDP" took QUIC and proxied WebRTC
                        // away from a browser that could have used both.
                        if !can_send_udp_for_launch().await {
                            crate::notify_warning("launcherWarning.udpProbeUnavailable");
                            eprintln!(
                                "[launcher] UDP probe failed for proxy {} ({e}), and this \
                                 process cannot send UDP at all — leaving UDP enabled",
                                p.host
                            );
                            true
                        } else {
                            let cached = proxy::latest_test(&p.id).and_then(|s| s.udp_ms).is_some();
                            eprintln!(
                                "[launcher] UDP probe failed for proxy {} ({e}) while this \
                                 process CAN send UDP, so the proxy has no relay; cached={cached}",
                                p.host
                            );
                            cached
                        }
                    }
                }
            } else {
                false
            }
        } else {
            false
        };
        (result, started.elapsed().as_millis())
    };
    let geo_check = async {
        let started = std::time::Instant::now();
        let geo =
            resolve_auto_fields(&mut raw, bound_proxy.as_ref(), browser_proxy.as_deref()).await;
        (geo, started.elapsed().as_millis())
    };
    let ((proxy_udp_ok, udp_elapsed_ms), (auto_geo, geo_elapsed_ms)) =
        tokio::join!(udp_check, geo_check);
    eprintln!("[launcher] launch phase=udp_probe elapsed_ms={udp_elapsed_ms}");
    eprintln!("[launcher] launch phase=auto_geo elapsed_ms={geo_elapsed_ms}");

    let phase_started = std::time::Instant::now();
    // A profile made on another machine carries that machine's screen; on Win/Linux
    // the window has to fit this monitor. "real" mode skips — the core drops it anyway.
    let s = settings::load()?;
    if s.screen_resolution_mode.as_deref() != Some("real") {
        if let Some(w) = crate::main_window() {
            crate::clamp_screen_to_real_display(&w, &mut raw);
        }
    }
    let json = serde_json::to_string(&raw).context("serialize profile")?;

    // Pass fingerprint by file path — inline JSON overflows Windows' 32767-char CreateProcess limit.
    let fp_file = udd.join("fingerprint.json");
    std::fs::write(&fp_file, &json).context("write fingerprint.json")?;

    // Keep whatever CDM an engine has already fetched for itself, then hand it
    // to this profile. The first profile to open a DRM page downloads one; every
    // profile after that starts with it in place.
    if let Err(e) = harvest_widevine(&udd) {
        eprintln!("[launcher] widevine harvest skipped: {e}");
    }
    if let Err(e) = install_widevine(&udd) {
        eprintln!("[launcher] widevine pre-warm skipped: {e}");
    }

    let mut cmd = tokio::process::Command::new(&bin);
    // A browser must not inherit the portable launcher's working directory;
    // even an otherwise idle child can keep that directory locked on Windows.
    if let Some(directory) = bin.parent() { cmd.current_dir(directory); }
    cmd.arg(format!("--fingerprint-profile={}", fp_file.display()));
    cmd.arg(format!("--user-data-dir={}", udd.display()));

    // Per-profile window icon. A failure here is cosmetic, never fatal.
    let color = stored.meta.color.clone().filter(|c| !c.trim().is_empty());
    match crate::runtime::runtime_dir().and_then(|dir| {
        // Display name lives in the config, not in _meta; id as fallback.
        let name = stored
            .config
            .get("name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(profile_id);
        crate::profile_icon::ensure_icon(&dir, name, color.as_deref())
    }) {
        Ok(path) => {
            cmd.arg(format!("--shardx-profile-icon={}", path.display()));
        }
        Err(e) => {
            eprintln!("[launcher] profile icon unavailable: {e:#}");
        }
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        // The approved A brand is also the default browser Dock/taskbar icon;
        // do not fall back to the engine bundle's previous artwork for "auto".
        let c = color.as_deref().unwrap_or("#1478F5");
        match crate::runtime::runtime_dir()
            .and_then(|dir| {
                #[cfg(target_os = "windows")]
                {
                    crate::profile_icon::ensure_windows_icon(&dir, c)
                }
                #[cfg(target_os = "macos")]
                {
                    crate::profile_icon::ensure_dock_icon(&dir, c)
                }
            })
        {
            Ok(path) => {
                cmd.arg(format!("--shardx-dock-icon={}", path.display()));
            }
            Err(e) => eprintln!("[launcher] profile Dock icon unavailable: {e:#}"),
        }
    }
    // Same accent behind the profile-name pill in the omnibox, so the icon and
    // the window never disagree about a profile's colour. Left off for "auto":
    // the pill then keeps the toolbar colour, which is the browser's own
    // default and follows the theme.
    if let Some(c) = color.as_deref() {
        cmd.arg(format!("--shardx-profile-pill-color={c}"));
    }
    cmd.arg("--no-first-run");
    // Embedded child windows need the occlusion workaround, but hidden
    // profiles can use Chromium's normal timer budget. The native HWND host
    // separately retains its renderer-priority workaround for embedded views.
    // WebSocket traffic and the notification observer still run in background.
    // Preserve the established standalone-window policy.
    #[cfg(target_os = "windows")]
    cmd.args(windows_background_args(native.is_some()));

    // Load the profile's library extensions and built-in workspace helpers.
    let mut ext_paths: Vec<String> = stored
        .meta
        .extensions
        .iter()
        .filter_map(|id| extensions::load_path(id))
        .map(|p| p.display().to_string())
        .collect();
    let path = bundled_extension_path()?;
    let path = path.display().to_string();
    if !ext_paths.iter().any(|item| item == &path) {
        ext_paths.push(path.clone());
    }
    let mut notification_session = if let Some(port) = crate::api::notification_port() {
        let token = uuid::Uuid::new_v4().to_string();
        let bridge = stage_notification_bridge(&udd, profile_id, port, &token)?;
        ext_paths.push(bridge.display().to_string());
        let session = crate::browser_notifications::Session::prepare(&udd, token)?;
        session.configure(&mut cmd);
        Some(session)
    } else {
        None
    };
    if let Some(native) = native {
        ext_paths.push(native.stage_extension()?.display().to_string());
    }
    eprintln!(
        "[launcher] loading {} extension(s); built-in path: {}",
        ext_paths.len(),
        path
    );
    if !ext_paths.is_empty() {
        let joined = ext_paths.join(",");
        // The single-window browser exposes Chrome's real extension manager.
        // An allowlist silently disables extensions installed through that UI.
        if native.is_none() {
            cmd.arg(format!("--disable-extensions-except={joined}"));
        }
        cmd.arg(format!("--load-extension={joined}"));
    }

    // Folder bookmarks, written before the browser reads the file.
    match bookmarks::apply_to_profile(&udd, &stored.meta.folder) {
        Ok(n) if n > 0 => eprintln!("[launcher] {n} folder bookmark(s) applied"),
        Ok(_) => {}
        Err(e) => eprintln!("[launcher] bookmarks skipped: {e}"),
    }

    // Disable WebGPU when profile omits `webgpu` (matches real Linux Chrome).
    let webgpu_present = raw.get("webgpu").map(|v| !v.is_null()).unwrap_or(false);
    let mut disabled_features = Vec::new();
    if !webgpu_present {
        disabled_features.push("WebGPU");
    }
    #[cfg(target_os = "windows")]
    disabled_features.push("CalculateNativeWinOcclusion");
    if !disabled_features.is_empty() {
        cmd.arg(format!("--disable-features={}", disabled_features.join(",")));
    }

    // Interactive launches: suppress the crash bubble. Restoring the session is
    // the browser's own "On startup" setting — forcing it here overrode it.
    if !headless && !enable_cdp {
        cmd.arg("--hide-crash-restore-bubble");
    }

    if let Some(proxy_server) = browser_proxy.as_deref() {
        // Keep the local Docker service reachable when profile or upstream
        // proxies are enabled. Private-LAN IPs otherwise use this proxy too.
        for arg in browser_proxy_args(proxy_server) {
            cmd.arg(arg);
        }

        // QUIC: enable only when proxy UDP relay verified; rely on Alt-Svc upgrade path.
        if proxy_udp_ok {
            cmd.arg("--enable-quic");
            eprintln!(
                "[launcher] QUIC enabled (Alt-Svc upgrade path): UDP relay verified"
            );
        } else {
            cmd.arg("--disable-quic");
            eprintln!("[launcher] QUIC disabled: UDP relay is unavailable or unverified for this route");
        }
    }

    // WebRTC IP policy: block / tcp_only / auto (auto = relay if UDP, else tcp_only).
    let webrtc_mode = raw.get("webrtc").and_then(|v| v.as_str()).unwrap_or("auto");
    let latest = bound_proxy.as_ref().and_then(|p| proxy::latest_test(&p.id));
    // Reuse the IP already fetched for auto fields. Otherwise look it up only
    // when TCP-only WebRTC actually needs an address for its ICE candidates.
    let has_proxy = bound_proxy.is_some() || browser_proxy.is_some();
    let needs_public_ip = needs_webrtc_public_ip(webrtc_mode, has_proxy, proxy_udp_ok);
    let webrtc_geo_started = std::time::Instant::now();
    let proxy_public_ip = if needs_webrtc_geo_lookup(needs_public_ip, auto_geo.lookup_attempted) {
        if let Some(ip) = auto_geo.public_ip.filter(|ip| !ip.is_empty()) {
            Some(ip)
        } else if let Some(local_proxy) = browser_proxy.as_deref() {
            geo_check_for_launch(None, Some(local_proxy))
                .await
                .ok()
                .map(|info| info.ip)
        } else if let Some(p) = bound_proxy.as_ref() {
            match geo_check_for_launch(Some(p), None).await {
                Ok(g) if !g.ip.is_empty() => Some(g.ip),
                _ => latest
                    .as_ref()
                    .map(|s| s.ip.clone())
                    .filter(|ip| !ip.is_empty()),
            }
        } else {
            None
        }
    } else {
        auto_geo
            .public_ip
            .or_else(|| latest.as_ref().map(|s| s.ip.clone()).filter(|ip| !ip.is_empty()))
    };
    eprintln!(
        "[launcher] launch phase=webrtc_geo needed={needs_public_ip} elapsed_ms={}",
        webrtc_geo_started.elapsed().as_millis()
    );
    match webrtc_mode {
        "block" => {
            cmd.arg("--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
            cmd.arg("--shardx-webrtc-policy=block");
            eprintln!("[launcher] WebRTC blocked (servers stripped, relay-only, UDP off)");
        }
        "tcp_only" => {
            cmd.arg("--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
            cmd.arg("--shardx-webrtc-policy=tcp_only");
            if let Some(ip) = proxy_public_ip.as_deref() {
                cmd.arg(format!("--shardx-webrtc-public-ip={ip}"));
            }
            eprintln!("[launcher] WebRTC: TCP-only (servers stripped, mDNS host only, UDP off)");
        }
        _ => {
            if bound_proxy.is_none() && browser_proxy.is_none() {
                // No proxy bound — let WebRTC use the host network natively
                // (real IP shows in ICE candidates, which is what the user wants
                // when they explicitly didn't bind a proxy).
                eprintln!("[launcher] WebRTC auto -> native (no proxy bound)");
            } else if !proxy_udp_ok {
                cmd.arg("--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
                cmd.arg("--shardx-webrtc-policy=tcp_only");
                if let Some(ip) = proxy_public_ip.as_deref() {
                    cmd.arg(format!("--shardx-webrtc-public-ip={ip}"));
                }
                eprintln!("[launcher] WebRTC auto -> TCP-only (no proxied UDP available)");
            } else {
                eprintln!("[launcher] WebRTC auto -> through proxy UDP relay");
            }
        }
    }

    // Screen resolution mode: presence-only switch to use host monitor.
    if s.screen_resolution_mode.as_deref() == Some("real") {
        cmd.arg("--shardx-real-screen");
    }

    // The bus is the process's link to the launcher, not the group's — the page
    // helper reports over it on launches that belong to no group at all.
    if bus_port != 0 {
        cmd.arg(format!("--shardx-bus=127.0.0.1:{bus_port}"));
        cmd.arg(format!("--shardx-bus-token={bus_token}"));
        cmd.arg(format!("--shardx-sync-profile={profile_id}"));
    }
    if let Some(group) = sync_group {
        cmd.arg(format!("--shardx-sync-group={group}"));
    }
    if s.helper_enabled {
        // In a group too: the fill travels as a command, not as input, so each
        // window fills with its own generated person.
        cmd.arg("--shardx-helper");
    }
    if s.camera_enabled {
        // No value — the picture is chosen in the running browser. Without the
        // switch the machine's own camera answers.
        cmd.arg("--shardx-camera");
    }

    // CDP: port=0 makes Chrome pick free port and write DevToolsActivePort.
    if enable_cdp {
        let _ = std::fs::remove_file(udd.join("DevToolsActivePort"));
        cmd.arg("--remote-debugging-port=0");
        if native.is_none() { cmd.arg("--remote-allow-origins=*"); }
        cmd.arg("--remote-debugging-address=127.0.0.1");
        // Gates the Motion domain, which every automated click and keystroke goes
        // through. Free when unused: it is absent from Schema.getDomains and /json/protocol.
        cmd.arg("--shardx-automation");
    }

    if headless {
        cmd.arg("--headless=new");
    }

    // Pin X11 (XWayland under Wayland): a Wayland client may not place its own windows,
    // so SetBounds moves nothing. Not without DISPLAY — forcing x11 then opens no window.
    #[cfg(target_os = "linux")]
    {
        let chosen = settings::parse_extra_args(&s.extra_args)
            .iter()
            .any(|a| a.starts_with("--ozone-platform"));
        if !chosen && std::env::var_os("DISPLAY").is_some() {
            cmd.arg("--ozone-platform=x11");
        }
    }

    // Answer media questions the Android way. Gated on the profile claiming a phone
    // as well as on the setting: the flag does nothing in the engine on a desktop one.
    if stored.meta.android_media && profile::claims_mobile(&stored.config) {
        cmd.arg("--shardx-android-media");
    }

    // Operator's own switches, last so they win a repeat.
    for a in settings::parse_extra_args(&s.extra_args) {
        cmd.arg(a);
    }
    if let Some(native) = native {
        native.configure(&mut cmd)?;
    }

    eprintln!(
        "[launcher] launch phase=browser_preparation elapsed_ms={}",
        phase_started.elapsed().as_millis()
    );
    cmd.stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // 0x08000000 = CREATE_NO_WINDOW — suppress the brief console flash
        // when a Tauri GUI app spawns the engine binary.
        cmd.creation_flags(0x08000000);
    }
    let spawn_started = std::time::Instant::now();
    anyhow::ensure!(!Tracker::shared().is_shutting_down(), "软件正在退出 / Launcher is shutting down");
    let child = cmd.spawn().context("spawn niuniu")?;
    if let Some(session) = notification_session.as_mut() {
        if let Err(error) = session.attach(child.id().unwrap_or(0)) {
            eprintln!("[launcher] browser icon notification module: {error:#}");
            session.load_error = Some(format!("{error:#}"));
        }
    }
    let pid = Tracker::shared().track(
        profile_id.to_string(),
        child,
        stored.meta.temporary,
        proxy_shutdown,
        notification_session,
    );
    eprintln!(
        "[launcher] launch phase=spawn elapsed_ms={} total_ms={}",
        spawn_started.elapsed().as_millis(),
        launch_started.elapsed().as_millis()
    );

    if let Err(error) = profile::touch_launched(profile_id, None) {
        // The browser is already running and tracked; reporting a failed
        // launch here invites retries against the same user-data directory.
        eprintln!("[launcher] could not update launch timestamp: {error}");
        crate::notify_warning("浏览器已启动，但启动记录无法保存，请检查磁盘空间 / Browser started, but launch history could not be saved; check disk space");
    }

    let mut cdp_error = None;
    let cdp = if enable_cdp {
        match read_devtools_endpoint(&udd).await {
            Some(c) => {
                eprintln!(
                    "[launcher] CDP ready for {profile_id}: {}",
                    c.web_socket_debugger_url
                );
                Tracker::shared().set_cdp(profile_id, c.clone());
                Some(c)
            }
            None => {
                let msg = format!(
                    "the browser did not report a debugging port within {}s; \
                     read DevToolsActivePort in the profile's user-data dir, \
                     or ask this endpoint again",
                    CDP_WAIT.as_secs()
                );
                eprintln!("[launcher] CDP: {msg}");
                cdp_error = Some(msg);
                None
            }
        }
    } else {
        None
    };

    Ok(LaunchOutcome {
        pid,
        cdp,
        cdp_error,
    })
}

/// How long a launch waits for the browser to publish its debugging port. Six
/// seconds was not enough for a cold start on Windows with a large profile.
const CDP_WAIT: std::time::Duration = std::time::Duration::from_secs(30);
// Keep the existing Docker subnet and the independent LAN service direct.
// Only the explicit LAN host is added; public traffic keeps the configured proxy.
const LOCAL_BROWSER_PROXY_BYPASS_LIST: &str = "10.0.0.0/24;localhost;127.0.0.1;[::1]";

fn browser_proxy_args(proxy_server: &str) -> [String; 2] {
    [
        format!("--proxy-server={proxy_server}"),
        format!("--proxy-bypass-list={LOCAL_BROWSER_PROXY_BYPASS_LIST}"),
    ]
}

fn resolve_bound_proxy(
    meta: &profile::StoredMeta,
    lookup: impl FnOnce(&str) -> Result<Option<proxy::ProxyEntry>>,
) -> Result<Option<proxy::ProxyEntry>> {
    match meta.proxy_id.as_deref() {
        Some(id) => Ok(Some(lookup(id)?.context(
            "绑定的代理不存在，请重新选择代理 / Bound proxy is missing; select a proxy before launching",
        )?)),
        None => Ok(meta.inline_proxy.clone()),
    }
}

/// Poll `<udd>/DevToolsActivePort`; line 1 = port, line 2 = ws path.
async fn read_devtools_endpoint(udd: &Path) -> Option<process::CdpInfo> {
    let file = udd.join("DevToolsActivePort");
    let deadline = std::time::Instant::now() + CDP_WAIT;
    while std::time::Instant::now() < deadline {
        if let Ok(txt) = std::fs::read_to_string(&file) {
            let mut lines = txt.lines();
            if let (Some(port_s), Some(path)) = (lines.next(), lines.next()) {
                if let Ok(port) = port_s.trim().parse::<u16>() {
                    return Some(process::CdpInfo {
                        port,
                        http_url: format!("http://127.0.0.1:{port}"),
                        web_socket_debugger_url: format!("ws://127.0.0.1:{port}{}", path.trim()),
                    });
                }
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    None
}

/// Resolve "auto" sentinels using the effective network route, then cached geo.
async fn resolve_auto_fields(
    cfg: &mut serde_json::Map<String, serde_json::Value>,
    proxy_opt: Option<&proxy::ProxyEntry>,
    chained_proxy: Option<&str>,
) -> AutoGeoResult {
    let want_tz_auto = cfg.get("timezone").and_then(|v| v.as_str()) == Some("auto");
    let want_lang_auto = cfg
        .get("navigator")
        .and_then(|n| n.get("language"))
        .and_then(|v| v.as_str())
        == Some("auto");
    let want_geo_auto = matches!(
        cfg.get("geolocation")
            .and_then(|g| g.get("mode"))
            .and_then(|v| v.as_str()),
        Some("auto")
    );

    if !(want_tz_auto || want_lang_auto || want_geo_auto) {
        return AutoGeoResult::default();
    }

    eprintln!(
        "[launcher] resolving auto fields (tz={} lang={} geo={} proxy={})",
        want_tz_auto,
        want_lang_auto,
        want_geo_auto,
        proxy_opt
            .map(|p| format!("{}:{}", p.host, p.port))
            .unwrap_or_else(|| "(direct)".into()),
    );

    // ---- geo source ----
    let mut source = "";
    let routed_through_proxy = chained_proxy.is_some() || proxy_opt.is_some();
    let geo: Option<proxy::GeoInfo> = if let Some(chained_proxy) = chained_proxy {
        match geo_check_for_launch(None, Some(chained_proxy)).await {
            Ok(info) => { source = "global-proxy-chain"; Some(info) }
            Err(error) => {
                eprintln!("[launcher] global proxy geo failed: {error}");
                proxy_opt.and_then(|bound| proxy::latest_test(&bound.id)).filter(|snap| !snap.country_code.is_empty()).map(|snap| proxy::GeoInfo {
                    ip: snap.ip, country: snap.country, country_code: snap.country_code, region: snap.region,
                    city: snap.city, isp: snap.isp, timezone: snap.timezone, latitude: snap.latitude,
                    longitude: snap.longitude, provider: snap.provider,
                })
            }
        }
    } else { match proxy_opt {
        Some(p) => match geo_check_for_launch(Some(p), None).await {
            Ok(g) => {
                source = "proxy-live";
                Some(g)
            }
            Err(e) => {
                eprintln!("[launcher] proxy geo failed: {e} — falling back to cached snapshot");
                if let Some(snap) = proxy::latest_test(&p.id) {
                    if !snap.country_code.is_empty() || !snap.timezone.is_empty() {
                        source = "cached-snapshot";
                        Some(proxy::GeoInfo {
                            ip: snap.ip,
                            country: snap.country,
                            country_code: snap.country_code,
                            region: snap.region,
                            city: snap.city,
                            isp: snap.isp,
                            timezone: snap.timezone,
                            latitude: snap.latitude,
                            longitude: snap.longitude,
                            provider: snap.provider,
                        })
                    } else {
                        None
                    }
                } else {
                    None
                }
                .or_else(|| {
                    if !p.country.is_empty() {
                        source = "country-tag";
                        Some(proxy::GeoInfo {
                            ip: String::new(),
                            country: String::new(),
                            country_code: p.country.clone(),
                            region: String::new(),
                            city: String::new(),
                            isp: String::new(),
                            timezone: String::new(),
                            latitude: 0.0,
                            longitude: 0.0,
                            provider: String::new(),
                        })
                    } else {
                        None
                    }
                })
            }
        },
        None => match geo_check_for_launch(None, None).await {
            Ok(g) => {
                source = "direct-live";
                Some(g)
            }
            Err(e) => {
                eprintln!("[launcher] direct geo failed: {e} — falling back to host TZ/locale");
                None
            }
        },
    }};

    let geo_ip = geo
        .as_ref()
        .map(|g| g.ip.trim().to_string())
        .filter(|ip| !ip.is_empty());

    // ---- concrete tz/locale/lat/lng ----
    let (resolved_tz, resolved_locale, resolved_lat, resolved_lng) = match geo {
        Some(ref g) => {
            let tz = resolve_geo_timezone(&g.timezone, &g.country_code, routed_through_proxy);
            let locale = proxy::country_to_locale(&g.country_code).to_string();
            let lat = if g.latitude != 0.0 {
                Some(g.latitude)
            } else {
                None
            };
            let lng = if g.longitude != 0.0 {
                Some(g.longitude)
            } else {
                None
            };
            (tz, locale, lat, lng)
        }
        None => {
            if let Some(key) = proxy_geo_warning(routed_through_proxy, want_tz_auto, want_lang_auto, want_geo_auto) {
                crate::notify_warning(key);
            }
            if routed_through_proxy {
                // A profile behind a proxy must never answer with this
                // computer's clock. Before, the Windows branch had no way to
                // read the host zone and landed on UTC by accident; now that
                // it can read it, handing it over would be a real leak of
                // where the operator is. UTC is wrong too, but it is not
                // anybody's address.
                (crate::DEFAULT_TIMEZONE.into(), "en-US".into(), None, None)
            } else {
                (
                    host_timezone().unwrap_or_else(|| "UTC".into()),
                    host_locale().unwrap_or_else(|| "en-US".into()),
                    None,
                    None,
                )
            }
        }
    };

    eprintln!("[launcher] resolved tz={resolved_tz} locale={resolved_locale} (source={source})");

    if want_tz_auto {
        cfg.insert(
            "timezone".into(),
            serde_json::Value::String(resolved_tz.clone()),
        );
    }

    if want_lang_auto {
        let base = resolved_locale
            .split('-')
            .next()
            .unwrap_or(&resolved_locale)
            .to_string();
        let accept = if resolved_locale == "en-US" {
            "en-US,en;q=0.9".to_string()
        } else {
            format!("{resolved_locale},{base};q=0.9,en-US;q=0.8,en;q=0.7")
        };
        let languages = if resolved_locale == "en-US" {
            vec![
                serde_json::Value::String("en-US".into()),
                serde_json::Value::String("en".into()),
            ]
        } else {
            vec![
                serde_json::Value::String(resolved_locale.clone()),
                serde_json::Value::String(base),
                serde_json::Value::String("en-US".into()),
                serde_json::Value::String("en".into()),
            ]
        };
        if let Some(nav) = cfg.get_mut("navigator").and_then(|v| v.as_object_mut()) {
            nav.insert(
                "language".into(),
                serde_json::Value::String(resolved_locale.clone()),
            );
            nav.insert("accept_language".into(), serde_json::Value::String(accept));
            nav.insert("languages".into(), serde_json::Value::Array(languages));
        }
        // Always overwrite icu_locale so it matches resolved navigator.language.
        cfg.insert(
            "icu_locale".into(),
            serde_json::Value::String(resolved_locale),
        );
    }

    if want_geo_auto {
        if let (Some(lat), Some(lng)) = (resolved_lat, resolved_lng) {
            cfg.insert(
                "geolocation".into(),
                serde_json::json!({
                    "mode": "manual",
                    "latitude": lat,
                    "longitude": lng,
                    "accuracy": 50.0,
                }),
            );
        } else {
            cfg.remove("geolocation");
        }
    }

    AutoGeoResult {
        lookup_attempted: true,
        public_ip: geo_ip,
    }
}

fn needs_webrtc_public_ip(mode: &str, has_proxy: bool, proxy_udp_ok: bool) -> bool {
    has_proxy && (mode == "tcp_only" || (mode != "block" && !proxy_udp_ok))
}

fn needs_webrtc_geo_lookup(needs_public_ip: bool, auto_geo_attempted: bool) -> bool {
    needs_public_ip && !auto_geo_attempted
}

fn proxy_geo_warning(routed_through_proxy: bool, timezone_auto: bool, language_auto: bool, geolocation_auto: bool) -> Option<&'static str> {
    if !routed_through_proxy { return None; }
    if timezone_auto { Some("launcherWarning.proxyAutoTimezoneFallback") }
    else if language_auto || geolocation_auto { Some("launcherWarning.proxyLocationFallback") }
    else { None }
}

fn resolve_geo_timezone(timezone: &str, country_code: &str, routed_through_proxy: bool) -> String {
    if !timezone.is_empty() {
        return timezone.to_string();
    }
    let country_timezone = proxy::country_to_timezone(country_code);
    if routed_through_proxy && country_timezone == "UTC" {
        crate::DEFAULT_TIMEZONE.to_string()
    } else {
        country_timezone.to_string()
    }
}

#[cfg(test)]
mod timezone_tests {
    use super::*;

    #[test]
    fn browser_proxy_keeps_local_docker_subnet_direct() {
        let args = browser_proxy_args("http://127.0.0.1:12345");
        assert_eq!(args[0], "--proxy-server=http://127.0.0.1:12345");
        assert_eq!(args[1], "--proxy-bypass-list=10.0.0.0/24;localhost;127.0.0.1;[::1]");
    }

    #[test]
    fn lan_service_bypass_preserves_http_and_socks_profile_proxies() {
        for proxy in ["http://127.0.0.1:12345", "socks5://proxy.example:1080"] {
            let args = browser_proxy_args(proxy);
            assert_eq!(args[0], format!("--proxy-server={proxy}"));
            let bypass = args[1].strip_prefix("--proxy-bypass-list=").unwrap();
            let hosts: Vec<_> = bypass.split(';').collect();
            assert!(hosts.contains(&"10.0.0.0/24"));
            assert!(!hosts.contains(&"*"));
            assert!(!hosts.contains(&"192.168.0.0/16"));
            assert!(!hosts.contains(&"web.whatsapp.com"));
        }
    }

    #[test]
    fn a_missing_or_unreadable_bound_proxy_never_becomes_direct() {
        let meta = profile::StoredMeta { proxy_id: Some("deleted-proxy".into()), ..Default::default() };
        assert!(resolve_bound_proxy(&meta, |_| Ok(None)).is_err());
        assert!(resolve_bound_proxy(&meta, |_| Err(anyhow::anyhow!("unreadable proxy file"))).is_err());
        assert!(resolve_bound_proxy(&profile::StoredMeta::default(), |_| panic!("No lookup for an explicit direct profile")).unwrap().is_none());
    }

    #[test]
    fn missing_proxy_timezone_uses_country_or_shanghai_without_host_leak() {
        assert_eq!(resolve_geo_timezone("", "JP", true), "Asia/Tokyo");
        assert_eq!(resolve_geo_timezone("", "", true), "Asia/Shanghai");
        assert_eq!(resolve_geo_timezone("", "ZZ", true), "Asia/Shanghai");
        assert_eq!(resolve_geo_timezone("Europe/Paris", "", true), "Europe/Paris");
        assert_eq!(resolve_geo_timezone("", "ZZ", false), "UTC");
    }

    #[test]
    fn proxy_geo_warning_describes_only_fields_that_actually_fall_back() {
        assert_eq!(proxy_geo_warning(true, true, false, false), Some("launcherWarning.proxyAutoTimezoneFallback"));
        assert_eq!(proxy_geo_warning(true, false, true, true), Some("launcherWarning.proxyLocationFallback"));
        assert_eq!(proxy_geo_warning(true, false, false, true), Some("launcherWarning.proxyLocationFallback"));
        assert_eq!(proxy_geo_warning(true, false, true, false), Some("launcherWarning.proxyLocationFallback"));
        assert_eq!(proxy_geo_warning(true, false, false, false), None);
        assert_eq!(proxy_geo_warning(false, true, true, true), None);
    }

    #[test]
    fn webrtc_public_ip_is_queried_only_when_proxy_candidates_need_it() {
        assert!(!needs_webrtc_public_ip("block", true, false));
        assert!(!needs_webrtc_public_ip("block", true, true));
        assert!(!needs_webrtc_public_ip("auto", false, false));
        assert!(!needs_webrtc_public_ip("auto", true, true));
        assert!(needs_webrtc_public_ip("auto", true, false));
        assert!(needs_webrtc_public_ip("tcp_only", true, true));
        assert!(!needs_webrtc_public_ip("tcp_only", false, false));
        assert!(!needs_webrtc_geo_lookup(true, true));
        assert!(needs_webrtc_geo_lookup(true, false));
        assert!(!needs_webrtc_geo_lookup(false, false));
    }
}

/// Version string as numbers, so "4.10.2891.0" sorts above "4.9.9999.0".
fn cdm_version(v: &str) -> Vec<u64> {
    v.split('.').map(|p| p.parse().unwrap_or(0)).collect()
}

fn cdm_version_of(dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(dir.join("manifest.json")).ok()?;
    let manifest: serde_json::Value = serde_json::from_str(&text).ok()?;
    manifest.get("version")?.as_str().map(String::from)
}

/// Take the CDM the engine downloaded for itself into the cache, so the next
/// profile does not have to download its own. The engine's component updater is
/// the only thing that writes `<udd>/WidevineCdm/<version>/`, and it keeps that
/// copy current — which is why the CDM is not shipped from the CDN at all: its
/// version would have to be chased there forever.
fn harvest_widevine(udd: &Path) -> Result<()> {
    let root = udd.join("WidevineCdm");
    if !root.exists() {
        return Ok(());
    }
    let mut newest: Option<(Vec<u64>, String, PathBuf)> = None;
    for entry in std::fs::read_dir(&root)?.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let Some(version) = cdm_version_of(&p) else {
            continue;
        };
        let parsed = cdm_version(&version);
        if newest.as_ref().is_none_or(|(best, _, _)| parsed > *best) {
            newest = Some((parsed, version, p));
        }
    }
    let Some((found, version, src)) = newest else {
        return Ok(());
    };

    let cache = store::widevine_cache_dir()?;
    if let Some(have) = cdm_version_of(&cache) {
        if cdm_version(&have) >= found {
            return Ok(());
        }
    }
    // Into a sibling first: a half-copied cache is worse than none, because
    // install_widevine reads it without knowing it is unfinished.
    let staging = cache.with_extension("incoming");
    let _ = std::fs::remove_dir_all(&staging);
    copy_dir_recursive(&src, &staging)?;
    let _ = std::fs::remove_dir_all(&cache);
    std::fs::rename(&staging, &cache)?;
    eprintln!("[launcher] widevine cached from a profile: {version}");
    Ok(())
}

/// Copy cached Widevine CDM into `<udd>/WidevineCdm/<version>/` (versioned layout
/// required by Chromium's DefaultComponentInstaller). No-op if cache absent.
fn install_widevine(udd: &Path) -> Result<()> {
    let src = store::widevine_cache_dir()?;
    if !src.exists() {
        anyhow::bail!("cache dir absent ({})", src.display());
    }
    let manifest_path = src.join("manifest.json");
    if !manifest_path.exists() {
        anyhow::bail!("cache missing manifest.json — re-seed from a real Chrome");
    }
    let manifest_text = std::fs::read_to_string(&manifest_path)?;
    let manifest: serde_json::Value =
        serde_json::from_str(&manifest_text).context("parse widevine manifest.json")?;
    let version = manifest
        .get("version")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow::anyhow!("widevine manifest missing `version`"))?;

    let widevine_root = udd.join("WidevineCdm");
    let versioned = widevine_root.join(version);
    if versioned.exists() {
        return write_widevine_hint(&widevine_root, &versioned);
    }
    // Clean up any stale flat layout from older launcher versions.
    let flat_manifest = widevine_root.join("manifest.json");
    if flat_manifest.exists() {
        for stray in ["manifest.json", "LICENSE", "_platform_specific"] {
            let p = widevine_root.join(stray);
            if p.is_dir() {
                let _ = std::fs::remove_dir_all(&p);
            } else if p.exists() {
                let _ = std::fs::remove_file(&p);
            }
        }
    }
    copy_dir_recursive(&src, &versioned)
        .with_context(|| format!("copy {} → {}", src.display(), versioned.display()))?;
    write_widevine_hint(&widevine_root, &versioned)?;
    eprintln!("[launcher] widevine pre-warmed: {}", versioned.display());
    Ok(())
}

/// Chromium on Linux reads this marker before the component updater sandbox
/// starts. Keeping it current is harmless on other platforms and makes a
/// cached CDM usable on the first launch after pre-warming.
fn write_widevine_hint(root: &Path, versioned: &Path) -> Result<()> {
    let hint = root.join("latest-component-updated-widevine-cdm");
    let body = serde_json::json!({ "Path": versioned.to_string_lossy() }).to_string();
    if std::fs::read_to_string(&hint).ok().as_deref() != Some(body.as_str()) {
        std::fs::write(&hint, body)?;
    }
    if let Some(version) = versioned.file_name().and_then(|v| v.to_str()) {
        let marker = root.join("latest-component-updated-version");
        if std::fs::read_to_string(&marker).ok().as_deref() != Some(version) {
            std::fs::write(marker, version)?;
        }
    }
    Ok(())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        let ty = entry.file_type()?;
        if ty.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else if ty.is_symlink() {
            // Resolve symlinks so dst tree stays portable across hosts.
            let target = std::fs::read_link(&from)?;
            let resolved = if target.is_absolute() {
                target
            } else {
                from.parent().unwrap().join(target)
            };
            if resolved.is_dir() {
                copy_dir_recursive(&resolved, &to)?;
            } else {
                std::fs::copy(&resolved, &to)?;
            }
        } else {
            std::fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

/// Read host TZ from /etc/localtime symlink, fall back to $TZ.
fn host_timezone() -> Option<String> {
    if let Ok(target) = std::fs::read_link("/etc/localtime") {
        let path = target.to_string_lossy().into_owned();
        for prefix in ["/usr/share/zoneinfo/", "/var/db/timezone/zoneinfo/"] {
            if let Some(tz) = path.strip_prefix(prefix) {
                return Some(tz.to_string());
            }
        }
    }
    if let Ok(tz) = std::env::var("TZ") {
        if !tz.is_empty() {
            return Some(tz);
        }
    }
    // Windows has neither of the above, and answering "UTC" there put every
    // profile on a clock almost nobody really keeps.
    iana_time_zone::get_timezone()
        .ok()
        .filter(|s| !s.is_empty())
}

/// Extract BCP-47 locale from $LANG/$LC_ALL ("en_US.UTF-8" → "en-US").
fn host_locale() -> Option<String> {
    for var in ["LANG", "LC_ALL", "LC_MESSAGES"] {
        if let Ok(v) = std::env::var(var) {
            let stripped = v.split('.').next().unwrap_or("").replace('_', "-");
            if stripped.contains('-') {
                return Some(stripped);
            }
        }
    }
    None
}

#[cfg(test)]
#[path = "launch/widevine_tests.rs"]
mod widevine_tests;

#[cfg(test)]
mod failed_route_probe_tests {
    use super::*;
    #[test]
    fn negative_udp_cache_is_short_lived_and_route_scoped() {
        let route = crate::licensing::ProxyRoute { primary: "socks5://one:1080".into(), pre_proxy: None };
        let key = route_probe_key(&route, None);
        let mut cache = FailedRouteProbes::default();
        assert!(!cache.recent(&key));
        cache.record(key.clone());
        assert!(cache.recent(&key));
        let changed = crate::licensing::ProxyRoute { primary: "socks5://two:1080".into(), pre_proxy: None };
        assert!(!cache.recent(&route_probe_key(&changed, None)));
        cache.0.insert(key.clone(), std::time::Instant::now() - std::time::Duration::from_secs(31));
        assert!(!cache.recent(&key));
    }
}
