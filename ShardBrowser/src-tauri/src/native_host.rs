use anyhow::{bail, Result};
use serde::Serialize;
use std::path::PathBuf;

#[cfg(any(target_os = "macos", target_os = "windows"))]
mod workspace;
#[cfg(any(target_os = "windows", test))]
#[path = "native_host/windows_model.rs"]
mod windows_model;

pub(crate) const START_PAGE_URL: &str = "about:blank#niuniu-start";

fn launch_parallelism(cores: u32, memory_gib: Option<u32>) -> usize {
    if cores >= 8 && memory_gib.is_some_and(|memory| memory >= 16) { 2 } else { 1 }
}

pub(crate) struct SpawnConfig {
    pub library: PathBuf,
    pub snapshot: PathBuf,
    pub host_state: PathBuf,
    pub profile_id: String,
    pub session: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ViewBinding {
    pub profile_id: String,
    pub view_id: String,
    pub session: String,
}

#[cfg(target_os = "macos")]
fn configure_display(command: &mut tokio::process::Command, width: u32, height: u32, scale: f64) {
    if (64..=32768).contains(&width) && (64..=32768).contains(&height)
        && scale.is_finite() && (1.0..=4.0).contains(&scale) {
        command.arg(format!("--force-device-scale-factor={scale}"))
            .arg(format!("--screen-info={{{width}x{height} devicePixelRatio={scale}}}"));
    }
}

#[cfg(any(target_os = "windows", test))]
fn configure_windows(command: &mut tokio::process::Command) {
    // The chooser URL alone suppresses Chromium's normal last-session restore
    // on Windows. Restore the profile's own tabs before selecting its start page.
    command.arg("--start-minimized")
        .arg("--restore-last-session")
        .arg("--hide-crash-restore-bubble")
        .arg("--disable-backgrounding-occluded-windows")
        .arg(START_PAGE_URL);
}

impl SpawnConfig {
    pub(crate) fn headless(&self) -> bool {
        // The macOS bridge exports headless compositor layers. Windows embeds
        // the actual browser HWND, which must render through a headed browser.
        cfg!(target_os = "macos")
    }

    pub(crate) fn stage_extension(&self) -> Result<PathBuf> {
        let directory = self.library.parent().ok_or_else(|| anyhow::anyhow!("native library has no parent"))?
            .join("NativeWorkspace");
        std::fs::create_dir_all(&directory)?;
        std::fs::write(directory.join("manifest.json"),
            include_str!("../browser-extension/shardx-native-workspace/manifest.json"))?;
        std::fs::write(directory.join("background.js"),
            include_str!("../browser-extension/shardx-native-workspace/background.js"))?;
        Ok(directory)
    }

    pub(crate) fn configure(&self, command: &mut tokio::process::Command) -> Result<()> {
        #[cfg(target_os = "macos")]
        {
            let existing = command.as_std().get_envs()
                .find(|(key, _)| *key == "DYLD_INSERT_LIBRARIES")
                .and_then(|(_, value)| value).map(|value| value.to_string_lossy().into_owned());
            let libraries = match existing {
                Some(value) if !value.is_empty() => format!("{}:{value}", self.library.display()),
                _ => self.library.display().to_string(),
            };
            command.env("DYLD_INSERT_LIBRARIES", libraries)
                .env("SHARDX_LAYER_BRIDGE_SNAPSHOT", &self.snapshot)
                .env("SHARDX_LAYER_BRIDGE_HOST_STATE", &self.host_state)
                .env("SHARDX_LAYER_BRIDGE_PROFILE", &self.profile_id)
                .env("SHARDX_LAYER_BRIDGE_SESSION", &self.session)
                .env("SHARDX_LAYER_BRIDGE_WINDOWLESS", "1")
                .env("SHARDX_LAYER_BRIDGE_NO_ACK", "1")
                .arg("--headless=new").arg("--disable-backgrounding-occluded-windows")
                .arg("--disable-renderer-backgrounding").arg("--disable-component-update")
                // Clipboard selection needs native accessibility, but forcing
                // the screen-reader bundle serializes inline text boxes for
                // every page update. Basic keeps native APIs without that cost.
                .arg("--force-renderer-accessibility=basic").arg(START_PAGE_URL);
            // Headless defaults to 1x even on Retina. Render at the actual
            // workbench density before exporting its compositor layers.
            if let Some(monitor) = crate::main_window().and_then(|window| window.current_monitor().ok().flatten()) {
                let size = monitor.size();
                configure_display(command, size.width, size.height, monitor.scale_factor());
            }
            return Ok(());
        }
        #[cfg(target_os = "windows")]
        {
            configure_windows(command);
            return Ok(());
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        { let _ = command; bail!("本平台原生承载尚未通过验收") }
    }
}

pub(crate) fn configure_preview(app: &tauri::AppHandle) -> Result<()> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        use tauri::Manager;
        if crate::engine_lock::configured() { return Ok(()); }
        let path = app.path().resource_dir()?.join("native-host-preview.json");
        if !path.exists() { return Ok(()); }
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Preview { engine_lock: PathBuf, enable_native_host: bool }
        let bytes = std::fs::read(path)?;
        anyhow::ensure!(bytes.len() <= 16384, "native preview metadata is too large");
        let preview: Preview = serde_json::from_slice(&bytes)?;
        anyhow::ensure!(preview.enable_native_host, "invalid native preview metadata");
        let lock = if preview.engine_lock.is_absolute() {
            preview.engine_lock
        } else {
            anyhow::ensure!(preview.engine_lock.components().all(|part|
                matches!(part, std::path::Component::Normal(_))), "invalid bundled engine path");
            let resources = app.path().resource_dir()?.canonicalize()?;
            let lock = resources.join(preview.engine_lock).canonicalize()?;
            anyhow::ensure!(lock.starts_with(&resources), "bundled engine path escapes resources");
            lock
        };
        std::env::set_var(crate::engine_lock::ENVIRONMENT_KEY, lock);
        std::env::set_var("NIUNIU_NATIVE_HOST_PREVIEW", "1");
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = app;
    Ok(())
}

/// macOS uses its pinned compositor bridge. Windows mounts Chromium child
/// windows with the existing per-profile engine, data and extensions.
#[derive(Debug, Clone, Serialize)]
pub struct Status {
    pub available: bool,
    pub transport: &'static str,
    pub engine_version: String,
    pub engine_build: String,
    pub reason: String,
}

fn pending_reason(version: &str, build: &str) -> String {
    let detail = if cfg!(target_os = "macos") {
        "原生视图、无源主窗口及输入已有实验验证；固定内核预览需显式启用，完整产品和双端验收尚未完成。"
    } else {
        "跨进程原生视图的创建、挂载、输入及窗口生命周期尚未通过本平台实机验收。"
    };
    format!("固定内核 {version} / build {build}：{detail}")
}

pub fn status() -> Status {
    #[cfg(target_os = "windows")]
    {
        return match crate::launch::resolve_binary() {
            Ok(_) => Status {
                available: true, transport: "windows_native_child",
                engine_version: crate::runtime::engine_version()
                    .unwrap_or_else(|| crate::runtime::CHROMIUM_VERSION.into()),
                engine_build: String::new(),
                reason: "Windows 原生子窗口工作台；各账号保留独立内核进程和数据目录。".into(),
            },
            Err(error) => Status {
                available: false, transport: "windows_engine_missing",
                engine_version: crate::runtime::CHROMIUM_VERSION.into(),
                engine_build: String::new(), reason: format!("{error:#}"),
            },
        };
    }
    #[cfg(not(target_os = "windows"))]
    {
    match crate::engine_lock::load_configured() {
        Ok(Some(locked)) => {
            let available = cfg!(target_os = "macos")
                && std::env::var("NIUNIU_NATIVE_HOST_PREVIEW").as_deref() == Ok("1")
                && locked.binary_sha256 == "75ba13c6bc6e78d95878b29fab0d586a2a19ce29c155c369c82c50c6fe98ba29";
            return Status {
            available,
            transport: if available { "macos_native_layer_preview" } else { "engine_native_abi_pending" },
            reason: if available { "macOS 原生单窗口：独立档案进程共享工作台窗口。".into() } else { format!(
                "实验内核文件锁校验通过。{}",
                pending_reason(&locked.chromium_version, &locked.engine_build)
            ) },
            engine_version: locked.chromium_version,
            engine_build: locked.engine_build,
        }; },
        Err(error) => return Status {
            available: false,
            transport: "engine_lock_invalid",
            engine_version: String::new(),
            engine_build: String::new(),
            reason: format!("{error:#}"),
        },
        Ok(None) => {}
    }
    Status {
        available: false,
        transport: "engine_native_abi_pending",
        engine_version: crate::runtime::CHROMIUM_VERSION.into(),
        engine_build: "4".into(),
        reason: pending_reason(crate::runtime::CHROMIUM_VERSION, "4"),
    }
    }
}

pub async fn launch_profile(profile_id: &str) -> Result<u32> {
    launch_profile_with_activation(profile_id, true).await
}

pub async fn launch_profile_with_activation(_profile_id: &str, _activate: bool) -> Result<u32> {
    let current = status();
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if current.available { return workspace::launch(_profile_id, _activate).await; }
    bail!(
        "单窗口启动不可用：{} 请先接入该内核的创建、挂载、激活、输入、尺寸调整和释放接口。",
        current.reason
    )
}

pub async fn stop_profile(profile_id: &str) -> Result<bool> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        return workspace::stop(profile_id).await;
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Ok(crate::process::Tracker::shared().kill(profile_id).await?)
    }
}

pub async fn contains_profile(_id: &str) -> bool {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    { return workspace::contains_profile(_id).await; }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    { false }
}

pub async fn cached_state() -> Result<serde_json::Value> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    { return workspace::cached_state().await; }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    { Ok(serde_json::json!({"sources": [], "activeId": null, "tabs": []})) }
}

pub async fn workspace_state() -> Result<serde_json::Value> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    { return workspace::workspace_state().await; }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    { Ok(serde_json::json!({"sources": [], "activeId": null, "tabs": []})) }
}

pub async fn workspace_action(binding: &ViewBinding, action: &str, target_id: Option<&str>, url: Option<&str>) -> Result<()> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    { return workspace::action(binding, action, target_id, url).await; }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    { let _ = (binding, action, target_id, url); bail!("本平台原生承载尚未通过验收") }
}

pub async fn workspace_tools(binding: &ViewBinding, action: &str, value: Option<&str>) -> Result<serde_json::Value> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    { return workspace::tools(binding, action, value).await; }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    { let _ = (binding, action, value); bail!("本平台原生承载尚未通过验收") }
}

pub async fn workspace_bounds(binding: &ViewBinding, x: f64, y: f64, width: f64, height: f64, visible: bool) -> Result<()> {
    anyhow::ensure!([x, y, width, height].into_iter().all(f64::is_finite)
        && x >= 0.0 && y >= 0.0 && width >= 0.0 && height >= 0.0
        && width <= 16384.0 && height <= 16384.0, "invalid native viewport");
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    { return workspace::bounds(binding, x, y, width, height, visible).await; }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    { let _ = (binding, visible); Ok(()) }
}

#[cfg(target_os = "macos")]
pub(crate) fn handle_exit_request(app: &tauri::AppHandle, event: tauri::RunEvent) {
    workspace::handle_exit_request(app, event);
}

#[cfg(test)]
mod tests {
    #[test]
    fn windows_native_launch_preserves_profile_proxy_and_extensions() {
        let config = super::SpawnConfig { library: "C:/workspace/native-windows".into(),
            snapshot: "C:/workspace/source.json".into(), host_state: "C:/workspace/host.json".into(),
            profile_id: "profile-a".into(), session: "session-a".into() };
        let mut command = tokio::process::Command::new("chrome.exe");
        #[cfg(target_os = "windows")]
        assert!(!config.headless(), "a headless HWND cannot render the workspace");
        command.args(["--user-data-dir=C:/profiles/a", "--fingerprint-profile=C:/profiles/a/fingerprint.json",
            "--proxy-server=socks5://127.0.0.1:1080", "--load-extension=C:/workspace/NativeWorkspace"]);
        #[cfg(target_os = "windows")]
        config.configure(&mut command).unwrap();
        #[cfg(not(target_os = "windows"))]
        { let _ = config; super::configure_windows(&mut command); }
        let args: Vec<_> = command.as_std().get_args().map(|arg| arg.to_string_lossy().to_string()).collect();
        assert!(args.contains(&"--start-minimized".into()));
        assert!(args.contains(&"--restore-last-session".into()));
        assert!(args.contains(&super::START_PAGE_URL.into()));
        assert!(args.contains(&"--user-data-dir=C:/profiles/a".into()));
        assert!(args.contains(&"--fingerprint-profile=C:/profiles/a/fingerprint.json".into()));
        assert!(args.contains(&"--proxy-server=socks5://127.0.0.1:1080".into()));
        assert!(args.contains(&"--load-extension=C:/workspace/NativeWorkspace".into()));
        assert!(!args.iter().any(|arg| arg.starts_with("--headless")));
    }
    #[test]
    fn low_memory_startup_queue_is_bounded_without_throttling_live_pages() {
        for (cores, memory) in [(2, Some(4)), (4, Some(32)), (16, Some(8)), (8, None)] {
            assert_eq!(super::launch_parallelism(cores, memory), 1);
        }
        assert_eq!(super::launch_parallelism(8, Some(16)), 2);
        assert_eq!(super::launch_parallelism(64, Some(256)), 2);
    }
    use super::*;

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn fixed_engine_is_fail_closed_until_native_abi_is_verified() {
        let current = status();
        assert!(!current.available);
        assert_eq!(current.transport, "engine_native_abi_pending");
        assert_eq!(current.engine_version, "158.0.8127.36");
        assert_eq!(current.engine_build, "4");
        assert!(current.reason.contains("原生视图"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn launch_does_not_create_an_independent_window() {
        let error = launch_profile("profile-a").await.unwrap_err().to_string();
        assert!(error.contains("单窗口启动不可用"));
        assert!(error.contains("创建、挂载"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn native_workspace_extension_is_staged_from_embedded_sources() {
        let directory = std::env::temp_dir().join(format!("native-extension-{}", uuid::Uuid::new_v4()));
        let config = SpawnConfig { library: directory.join("host.dylib"), snapshot: directory.join("source.json"),
            host_state: directory.join("host.json"), profile_id: "profile-a".into(), session: "session-a".into() };
        let extension = config.stage_extension().unwrap();
        let manifest: serde_json::Value = serde_json::from_slice(
            &std::fs::read(extension.join("manifest.json")).unwrap()).unwrap();
        assert_eq!(manifest["manifest_version"], 3);
        assert_eq!(manifest["background"]["service_worker"], "background.js");
        assert_eq!(std::fs::read_to_string(extension.join("background.js")).unwrap(),
            include_str!("../browser-extension/shardx-native-workspace/background.js"));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn native_configuration_preserves_notification_module_and_profile_inputs() {
        let config = SpawnConfig { library: "/preview/host.dylib".into(), snapshot: "/preview/source.json".into(),
            host_state: "/preview/host.json".into(), profile_id: "profile-a".into(), session: "session-a".into() };
        let mut command = tokio::process::Command::new("/engine/ShardX");
        assert!(config.headless(), "the macOS compositor bridge requires headless mode");
        command.env("DYLD_INSERT_LIBRARIES", "/preview/notifications.dylib")
            .arg("--fingerprint-profile=/profiles/a/fingerprint.json").arg("--proxy-server=socks5://127.0.0.1:1080");
        config.configure(&mut command).unwrap();
        let environment: std::collections::HashMap<_, _> = command.as_std().get_envs().collect();
        assert_eq!(environment[std::ffi::OsStr::new("DYLD_INSERT_LIBRARIES")].unwrap(),
            "/preview/host.dylib:/preview/notifications.dylib");
        let args: Vec<_> = command.as_std().get_args().map(|arg| arg.to_string_lossy().to_string()).collect();
        assert!(args.contains(&"--fingerprint-profile=/profiles/a/fingerprint.json".into()));
        assert!(args.contains(&"--proxy-server=socks5://127.0.0.1:1080".into()));
        assert!(args.contains(&"--headless=new".into()));
        assert!(args.contains(&"--force-renderer-accessibility=basic".into()));
        assert!(!args.contains(&"--force-renderer-accessibility".into()));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn native_display_uses_monitor_pixels_and_density_without_changing_profile_flags() {
        let mut command = tokio::process::Command::new("/engine/ShardX");
        command.arg("--fingerprint-profile=/profiles/a/fingerprint.json");
        configure_display(&mut command, 3456, 2234, 2.0);
        let args: Vec<_> = command.as_std().get_args().map(|arg| arg.to_string_lossy().to_string()).collect();
        assert_eq!(args, ["--fingerprint-profile=/profiles/a/fingerprint.json",
            "--force-device-scale-factor=2", "--screen-info={3456x2234 devicePixelRatio=2}"]);
        for scale in [f64::NAN, f64::INFINITY, 0.0, 5.0] {
            let mut invalid = tokio::process::Command::new("/engine/ShardX");
            configure_display(&mut invalid, 3456, 2234, scale);
            assert_eq!(invalid.as_std().get_args().count(), 0);
        }
        let mut standard = tokio::process::Command::new("/engine/ShardX");
        configure_display(&mut standard, 1920, 1080, 1.0);
        assert!(standard.as_std().get_args().any(|arg| arg == "--force-device-scale-factor=1"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn windowless_preview_remains_explicit_before_product_acceptance() {
        let reason = pending_reason("158.0.8127.36", "4");
        assert!(reason.contains("原生视图"));
        assert!(reason.contains("无源主窗口"));
        assert!(reason.contains("完整产品和双端验收尚未完成"));
        assert!(!status().available);
    }
}
