use anyhow::{bail, Result};
use serde::Serialize;
use std::path::PathBuf;

#[cfg(target_os = "macos")]
mod macos;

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

impl SpawnConfig {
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
                .arg("--disable-renderer-backgrounding").arg("--disable-component-update");
            return Ok(());
        }
        #[cfg(not(target_os = "macos"))]
        { let _ = command; bail!("本平台原生承载尚未通过验收") }
    }
}

pub(crate) fn configure_preview(app: &tauri::AppHandle) -> Result<()> {
    #[cfg(target_os = "macos")]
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
    #[cfg(not(target_os = "macos"))]
    let _ = app;
    Ok(())
}

/// The verified macOS bridge is exposed only in the pinned, opt-in preview.
/// Other engines and platforms fail before creating an independent window.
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
    match crate::engine_lock::load_configured() {
        Ok(Some(locked)) => {
            let available = cfg!(target_os = "macos")
                && std::env::var("NIUNIU_NATIVE_HOST_PREVIEW").as_deref() == Ok("1")
                && locked.binary_sha256 == "75ba13c6bc6e78d95878b29fab0d586a2a19ce29c155c369c82c50c6fe98ba29";
            return Status {
            available,
            transport: if available { "macos_native_layer_preview" } else { "engine_native_abi_pending" },
            reason: if available { "macOS 原生单窗口预览：独立档案进程共享工作台窗口；完整双端验收尚未完成。".into() } else { format!(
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

pub async fn launch_profile(_profile_id: &str) -> Result<u32> {
    let current = status();
    #[cfg(target_os = "macos")]
    if current.available { return macos::launch(_profile_id).await; }
    bail!(
        "单窗口启动不可用：{} 请先接入该内核的创建、挂载、激活、输入、尺寸调整和释放接口。",
        current.reason
    )
}

pub async fn workspace_state() -> Result<serde_json::Value> {
    #[cfg(target_os = "macos")]
    { return macos::workspace_state().await; }
    #[cfg(not(target_os = "macos"))]
    { Ok(serde_json::json!({"sources": [], "activeId": null, "tabs": []})) }
}

pub async fn workspace_action(binding: &ViewBinding, action: &str, target_id: Option<&str>, url: Option<&str>) -> Result<()> {
    #[cfg(target_os = "macos")]
    { return macos::action(binding, action, target_id, url).await; }
    #[cfg(not(target_os = "macos"))]
    { let _ = (binding, action, target_id, url); bail!("本平台原生承载尚未通过验收") }
}

pub async fn workspace_bounds(binding: &ViewBinding, x: f64, y: f64, width: f64, height: f64, visible: bool) -> Result<()> {
    anyhow::ensure!([x, y, width, height].into_iter().all(f64::is_finite)
        && x >= 0.0 && y >= 0.0 && width >= 0.0 && height >= 0.0
        && width <= 16384.0 && height <= 16384.0, "invalid native viewport");
    #[cfg(target_os = "macos")]
    { return macos::bounds(binding, x, y, width, height, visible).await; }
    #[cfg(not(target_os = "macos"))]
    { let _ = (binding, visible); Ok(()) }
}

#[cfg(target_os = "macos")]
pub(crate) fn handle_exit_request(app: &tauri::AppHandle, event: tauri::RunEvent) {
    macos::handle_exit_request(app, event);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_engine_is_fail_closed_until_native_abi_is_verified() {
        let current = status();
        assert!(!current.available);
        assert_eq!(current.transport, "engine_native_abi_pending");
        assert_eq!(current.engine_version, "158.0.8127.36");
        assert_eq!(current.engine_build, "4");
        assert!(current.reason.contains("原生视图"));
    }

    #[tokio::test]
    async fn launch_does_not_create_an_independent_window() {
        let error = launch_profile("profile-a").await.unwrap_err().to_string();
        assert!(error.contains("单窗口启动不可用"));
        assert!(error.contains("创建、挂载"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn native_configuration_preserves_notification_module_and_profile_inputs() {
        let config = SpawnConfig { library: "/preview/host.dylib".into(), snapshot: "/preview/source.json".into(),
            host_state: "/preview/host.json".into(), profile_id: "profile-a".into(), session: "session-a".into() };
        let mut command = tokio::process::Command::new("/engine/ShardX");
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
