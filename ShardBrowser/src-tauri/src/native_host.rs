use anyhow::{bail, Result};
use serde::Serialize;

/// The fixed browser build has no verified cross-process view-hosting ABI.
/// Keeping this state in one adapter makes the UI fail closed instead of
/// accidentally starting another top-level browser window from the
/// single-window action.
#[derive(Debug, Clone, Serialize)]
pub struct Status {
    pub available: bool,
    pub transport: &'static str,
    pub engine_version: String,
    pub engine_build: String,
    pub reason: String,
}

pub fn status() -> Status {
    match crate::engine_lock::load_configured() {
        Ok(Some(locked)) => return Status {
            available: false,
            transport: "engine_native_abi_pending",
            reason: format!(
                "实验内核 {} / build {} 文件锁校验通过，但原生视图 SDK/ABI 尚未接入；文件保真不等于承载成功。",
                locked.chromium_version, locked.engine_build
            ),
            engine_version: locked.chromium_version,
            engine_build: locked.engine_build,
        },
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
        reason: "固定内核 158.0.8127.36 / build 4 尚未提供可验证的跨进程原生视图创建与挂载 ABI。".into(),
    }
}

pub async fn launch_profile(_profile_id: &str) -> Result<u32> {
    let current = status();
    bail!(
        "单窗口启动不可用：{} 请先接入该内核的创建、挂载、激活、输入、尺寸调整和释放接口。",
        current.reason
    )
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
}
