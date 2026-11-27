use super::{SpawnConfig, ViewBinding};
use anyhow::{ensure, Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, ffi::CString, path::{Path, PathBuf}, sync::OnceLock, time::Duration};
use tokio::sync::Mutex;
use std::sync::atomic::{AtomicU8, Ordering};

extern "C" {
    fn shardx_native_host_create(parent: *mut std::ffi::c_void, control: *const i8, output: *const i8) -> *mut std::ffi::c_void;
    fn shardx_native_host_frame(host: *mut std::ffi::c_void, x: f64, y: f64, w: f64, h: f64, visible: bool);
    fn shardx_native_host_destroy(host: *mut std::ffi::c_void);
}

#[derive(Clone)]
struct Source {
    profile_id: String,
    view_id: String,
    session: String,
    snapshot: PathBuf,
    pid: u32,
    port: u16,
    target_id: Option<String>,
}
impl Source {
    fn matches(&self, binding: &ViewBinding) -> bool {
        self.profile_id == binding.profile_id && self.view_id == binding.view_id
            && self.session == binding.session
    }
}
struct Host {
    root: PathBuf,
    mount: usize,
    sequence: u64,
    active: Option<String>,
    sources: HashMap<String, Source>,
}
static HOST: OnceLock<Mutex<Option<Host>>> = OnceLock::new();
static EXIT_STAGE: AtomicU8 = AtomicU8::new(0);
fn host() -> &'static Mutex<Option<Host>> { HOST.get_or_init(|| Mutex::new(None)) }
fn client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(5)).build()?)
}
fn atomic(path: &Path, value: &Value) -> Result<()> {
    let pending = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&pending, serde_json::to_vec(value)?)?;
    std::fs::rename(pending, path)?;
    Ok(())
}
fn descriptor(source: &Source) -> Result<Value> {
    let bytes = std::fs::read(&source.snapshot)?;
    ensure!(bytes.len() <= 32768, "oversized native descriptor");
    let value: Value = serde_json::from_slice(&bytes)?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_secs_f64() * 1000.0;
    ensure!(value["pid"].as_u64() == Some(u64::from(source.pid))
        && value["session"] == source.session && value["profile"] == source.profile_id
        && value["generation"].as_u64() == Some(1)
        && value["contextId"].as_u64().is_some_and(|id| id > 0 && id <= u64::from(u32::MAX))
        && value["timestamp"].as_f64().is_some_and(|time| (time - now).abs() <= 2000.0),
        "native view session expired");
    ensure!(value["currentSourceWindowId"].as_i64() == Some(-1),
        "native browser unexpectedly created a main window");
    Ok(value)
}
impl Host {
    fn detach(&mut self) -> Result<()> {
        self.sequence += 1;
        atomic(&self.root.join("control.json"), &json!({
            "sequence": self.sequence, "action": "detach",
        }))?;
        self.active = None;
        Ok(())
    }
    fn select(&mut self, id: &str) -> Result<()> {
        let source = self.sources.get(id).context("profile has no native view")?;
        descriptor(source)?;
        self.sequence += 1;
        atomic(&self.root.join("control.json"), &json!({
            "sequence": self.sequence, "profile": source.profile_id, "pid": source.pid,
            "session": source.session, "generation": 1, "snapshot": source.snapshot,
            "targetId": source.target_id,
        }))?;
        self.active = Some(id.into());
        Ok(())
    }
}
async fn mount_host() -> Result<Host> {
    use std::os::unix::fs::PermissionsExt;
    let root = crate::runtime::runtime_dir()?.join("native-host").join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir_all(&root)?;
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700))?;
    let control = CString::new(root.join("control.json").to_string_lossy().as_bytes())?;
    let output = CString::new(root.join("host.json").to_string_lossy().as_bytes())?;
    let window = crate::main_window().context("main workspace window is not ready")?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let native_window = window.clone();
    window.run_on_main_thread(move || {
        let result = native_window.ns_view().map(|parent| unsafe {
            shardx_native_host_create(parent, control.as_ptr(), output.as_ptr()) as usize
        }).map_err(|error| error.to_string());
        let _ = tx.send(result);
    })?;
    let mount = rx.await?.map_err(anyhow::Error::msg)?;
    ensure!(mount != 0, "native host mount failed");
    Ok(Host { root, mount, sequence: 0, active: None, sources: HashMap::new() })
}
async fn targets(source: &Source) -> Result<Vec<Value>> {
    let values: Vec<Value> = client()?.get(format!("http://127.0.0.1:{}/json/list", source.port))
        .send().await?.error_for_status()?.json().await?;
    Ok(values.into_iter().filter(|value| value["type"] == "page").collect())
}
async fn page_command(source: &Source, target: &str, method: &str, params: Value) -> Result<Value> {
    let target = targets(source).await?.into_iter().find(|value| value["id"] == target)
        .context("tab closed or belongs to another profile")?;
    let address = target["webSocketDebuggerUrl"].as_str().context("tab has no debugging endpoint")?;
    ensure!(address.starts_with(&format!("ws://127.0.0.1:{}/", source.port)), "foreign debugging endpoint");
    let (mut socket, _) = tokio_tungstenite::connect_async(address).await?;
    socket.send(tokio_tungstenite::tungstenite::Message::Text(json!({
        "id": 1, "method": method, "params": params,
    }).to_string())).await?;
    let response = tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(message) = socket.next().await {
            let message = message?;
            if !message.is_text() { continue; }
            let value: Value = serde_json::from_str(message.to_text()?)?;
            if value["id"] == 1 {
                ensure!(value.get("error").is_none(), "browser command failed: {}", value["error"]);
                return Ok(value["result"].clone());
            }
        }
        anyhow::bail!("tab connection closed")
    }).await??;
    let _ = socket.close(None).await;
    Ok(response)
}

pub(super) async fn launch(profile_id: &str) -> Result<u32> {
    ensure!(EXIT_STAGE.load(Ordering::Acquire) == 0, "native workspace is shutting down");
    ensure!(!profile_id.is_empty() && profile_id.len() <= 128
        && profile_id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')),
        "invalid profile id");
    let mut guard = host().lock().await;
    if guard.is_none() { *guard = Some(mount_host().await?); }
    let host = guard.as_mut().unwrap();
    if let Some(source) = host.sources.get(profile_id).cloned() {
        if crate::process::Tracker::shared().is_running(profile_id) {
            host.select(profile_id)?;
            return Ok(source.pid);
        }
        host.sources.remove(profile_id);
    }
    ensure!(!crate::process::Tracker::shared().is_running(profile_id),
        "请先停止此档案的独立窗口，再使用单窗口启动");
    let bytes = include_bytes!(concat!(env!("OUT_DIR"), "/NativeBrowserHost.dylib"));
    let digest = format!("{:x}", Sha256::digest(bytes));
    let library = host.root.join(format!("NativeBrowserHost-{digest}.dylib"));
    std::fs::write(&library, bytes)?;
    let snapshot = host.root.join(format!("source-{profile_id}.json"));
    std::fs::create_dir_all(snapshot.with_extension("json.commands"))?;
    let session = uuid::Uuid::new_v4().to_string();
    let config = SpawnConfig { library, snapshot: snapshot.clone(), host_state: host.root.join("host.json"),
        profile_id: profile_id.into(), session: session.clone() };
    let bus = crate::bus().await.map_err(anyhow::Error::msg)?;
    let launched = crate::launch::launch_profile_native(profile_id, bus.port, &bus.token, &config).await?;
    let ready: Result<Source> = async {
        let mut source = Source { profile_id: profile_id.into(), view_id: uuid::Uuid::new_v4().to_string(),
            pid: launched.pid, session, snapshot, port: launched.cdp.context("native browser CDP not ready")?.port, target_id: None };
        tokio::time::timeout(Duration::from_secs(15), async {
            loop {
                if descriptor(&source).is_ok() { return; }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }).await.context("native view creation timed out")?;
        source.target_id = targets(&source).await?.first().and_then(|value| value["id"].as_str()).map(str::to_owned);
        ensure!(source.target_id.is_some(), "native browser has no page target");
        Ok(source)
    }.await;
    let source = match ready {
        Ok(source) => source,
        Err(error) => {
            let _ = crate::process::Tracker::shared().kill(profile_id).await;
            return Err(error.context("原生视图创建未完成；该档案已停止，独立窗口入口仍保留"));
        }
    };
    host.sources.insert(profile_id.into(), source);
    if let Err(error) = host.select(profile_id) {
        host.sources.remove(profile_id);
        let _ = crate::process::Tracker::shared().kill(profile_id).await;
        return Err(error);
    }
    Ok(launched.pid)
}

pub(super) fn handle_exit_request(app: &tauri::AppHandle, event: tauri::RunEvent) {
    let tauri::RunEvent::ExitRequested { api, code, .. } = event else { return; };
    if HOST.get().is_none() || EXIT_STAGE.load(Ordering::Acquire) == 2 { return; }
    api.prevent_exit();
    if EXIT_STAGE.compare_exchange(0, 1, Ordering::AcqRel, Ordering::Acquire).is_err() { return; }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let current = host().lock().await.take();
        if let Some(current) = current {
            for source in current.sources.values() {
                let _ = crate::process::Tracker::shared().kill(&source.profile_id).await;
            }
            let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
            while current.sources.keys().any(|id| crate::process::Tracker::shared().is_running(id))
                && tokio::time::Instant::now() < deadline {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            for source in current.sources.values() {
                if crate::process::Tracker::shared().running().iter()
                    .any(|entry| entry.profile_id == source.profile_id && entry.pid == source.pid) {
                    unsafe { libc::kill(source.pid as libc::pid_t, libc::SIGKILL); }
                }
            }
            let mount = current.mount;
            let (tx, rx) = tokio::sync::oneshot::channel();
            let _ = app.run_on_main_thread(move || {
                unsafe { shardx_native_host_destroy(mount as *mut _); }
                let _ = tx.send(());
            });
            let _ = tokio::time::timeout(Duration::from_secs(2), rx).await;
        }
        EXIT_STAGE.store(2, Ordering::Release);
        app.exit(code.unwrap_or(0));
    });
}

pub(super) async fn bounds(binding: &ViewBinding, x: f64, y: f64, width: f64, height: f64, visible: bool) -> Result<()> {
    let guard = host().lock().await;
    let Some(host) = guard.as_ref() else { return Ok(()); };
    ensure!(host.sources.get(&binding.profile_id).is_some_and(|source| source.matches(binding))
        && host.active.as_deref() == Some(binding.profile_id.as_str()), "stale native viewport");
    let mount = host.mount;
    let window = crate::main_window().context("main window closed")?;
    window.run_on_main_thread(move || unsafe {
        shardx_native_host_frame(mount as *mut _, x, y, width, height, visible && width >= 64.0 && height >= 64.0)
    })?;
    Ok(())
}
pub(super) async fn workspace_state() -> Result<Value> {
    let mut guard = host().lock().await;
    let Some(host) = guard.as_mut() else { return Ok(json!({"sources": [], "activeId": null, "tabs": []})); };
    host.sources.retain(|id, _| crate::process::Tracker::shared().is_running(id));
    if host.active.as_ref().is_some_and(|id| !host.sources.contains_key(id)) { host.detach()?; }
    let sources: Vec<Value> = host.sources.values().map(|source| json!({
        "profileId": source.profile_id, "viewId": source.view_id, "pid": source.pid,
        "session": source.session, "generation": 1, "targetId": source.target_id,
        "ready": descriptor(source).is_ok(),
    })).collect();
    let source = host.active.as_ref().and_then(|id| host.sources.get(id)).cloned();
    let tabs = match source.as_ref() { Some(source) => targets(source).await?, None => vec![] };
    let native: Value = std::fs::read(host.root.join("host.json")).ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or(Value::Null);
    let current = source.as_ref().is_some_and(|source| native["sourcePid"] == source.pid
        && native["session"] == source.session && native["profile"] == source.profile_id);
    Ok(json!({"sources": sources, "activeId": host.active, "tabs": tabs,
        "shortcut": if current { native["shortcut"].clone() } else { Value::Null },
        "shortcutSequence": if current { native["shortcutSequence"].clone() } else { Value::Null }}))
}
pub(super) async fn action(binding: &ViewBinding, action: &str, target_id: Option<&str>, url: Option<&str>) -> Result<()> {
    let mut guard = host().lock().await;
    let host = guard.as_mut().context("native workspace is not running")?;
    let profile_id = binding.profile_id.as_str();
    let source = host.sources.get(profile_id).context("profile has no native view")?.clone();
    ensure!(source.matches(binding), "closed or stale native view session");
    descriptor(&source)?;
    if action == "activateProfile" { return host.select(profile_id); }
    let target = target_id.or(source.target_id.as_deref()).context("no active browser tab")?;
    let pages = targets(&source).await?;
    ensure!(pages.iter().any(|value| value["id"] == target), "tab closed or belongs to another profile");
    match action {
        "activateTab" | "closeTab" => {
            let operation = if action == "activateTab" { "activate" } else { "close" };
            client()?.get(format!("http://127.0.0.1:{}/json/{operation}/{target}", source.port))
                .send().await?.error_for_status()?;
            let next = if action == "activateTab" { Some(target.into()) }
                else { pages.iter().filter_map(|value| value["id"].as_str()).find(|id| *id != target).map(str::to_owned) };
            if next.is_none() {
                // Closing the final page ends this profile instead of selecting
                // an expired compositor or reporting a spurious CDP error.
                host.sources.remove(profile_id);
                if host.active.as_deref() == Some(profile_id) { host.detach()?; }
                crate::process::Tracker::shared().kill(profile_id).await?;
                return Ok(());
            }
            if action == "closeTab" {
                client()?.get(format!("http://127.0.0.1:{}/json/activate/{}", source.port, next.as_deref().unwrap()))
                    .send().await?.error_for_status()?;
            }
            host.sources.get_mut(profile_id).unwrap().target_id = next;
            host.select(profile_id)?;
        }
        "newTab" => {
            let value = page_command(&source, target, "Target.createTarget", json!({"url":"about:blank", "newWindow":false})).await?;
            let created = value["targetId"].as_str().context("new tab has no target id")?;
            client()?.get(format!("http://127.0.0.1:{}/json/activate/{created}", source.port))
                .send().await?.error_for_status()?;
            host.sources.get_mut(profile_id).unwrap().target_id = Some(created.into());
            host.select(profile_id)?;
        }
        "navigate" => {
            let url = url.context("missing navigation URL")?;
            let parsed = url::Url::parse(url)?;
            ensure!(matches!(parsed.scheme(), "https" | "http" | "about"), "unsupported address scheme");
            page_command(&source, target, "Page.navigate", json!({"url": url})).await?;
        }
        "reload" => { page_command(&source, target, "Page.reload", json!({})).await?; }
        "back" | "forward" => {
            let value = page_command(&source, target, "Page.getNavigationHistory", json!({})).await?;
            let index = value["currentIndex"].as_i64().unwrap_or(0) + if action == "back" { -1 } else { 1 };
            if let Some(entry) = index.try_into().ok().and_then(|index: usize| value["entries"].get(index)) {
                page_command(&source, target, "Page.navigateToHistoryEntry", json!({"entryId":entry["id"]})).await?;
            }
        }
        _ => anyhow::bail!("unknown workspace action"),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn view_commands_reject_previous_sessions_and_other_profiles() {
        let source = Source { profile_id: "a".into(), view_id: "view-a".into(), session: "session-a".into(),
            snapshot: PathBuf::new(), pid: 1, port: 1, target_id: None };
        let binding = |profile: &str, view: &str, session: &str| ViewBinding {
            profile_id: profile.into(), view_id: view.into(), session: session.into(),
        };
        assert!(source.matches(&binding("a", "view-a", "session-a")));
        assert!(!source.matches(&binding("b", "view-a", "session-a")));
        assert!(!source.matches(&binding("a", "view-old", "session-a")));
        assert!(!source.matches(&binding("a", "view-a", "session-old")));
    }
}
