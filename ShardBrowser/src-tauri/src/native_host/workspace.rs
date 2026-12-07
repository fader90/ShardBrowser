use super::{SpawnConfig, ViewBinding};
use anyhow::{ensure, Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
#[cfg(target_os = "macos")]
use sha2::{Digest, Sha256};
use std::{collections::{HashMap, HashSet}, path::{Path, PathBuf}, sync::OnceLock, time::Duration};
use tokio::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering};

#[path = "file_dialog.rs"]
mod file_dialog;

#[cfg(target_os = "windows")]
#[path = "windows.rs"]
mod windows;

#[cfg(target_os = "macos")]
extern "C" {
    fn shardx_native_host_create(parent: *mut std::ffi::c_void, control: *const i8, output: *const i8) -> *mut std::ffi::c_void;
    fn shardx_native_host_frame(host: *mut std::ffi::c_void, x: f64, y: f64, w: f64, h: f64, visible: bool);
    fn shardx_native_host_destroy(host: *mut std::ffi::c_void);
    fn shardx_native_host_exit_handler(handler: Option<extern "C" fn()>);
}

#[cfg(target_os = "macos")]
extern "C" fn request_native_exit() {
    if let Some(app) = crate::app_handle() { app.exit(0); }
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
    popup_target: Option<String>,
    tab_order: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    tabs: std::sync::Arc<std::sync::Mutex<Vec<Value>>>,
    pending_tab_selection: std::sync::Arc<AtomicBool>,
    commands: std::sync::Arc<Mutex<()>>,
}
impl Source {
    fn matches(&self, binding: &ViewBinding) -> bool {
        self.profile_id == binding.profile_id && self.view_id == binding.view_id
            && self.session == binding.session
    }
    fn order_tabs(&self, pages: Vec<Value>) -> Vec<Value> {
        // /json/list follows activation order, not the browser tab strip.
        // Cloned sources share the same order across polling and actions.
        let mut order = self.tab_order.lock().unwrap_or_else(|error| error.into_inner());
        let mut remaining: HashMap<String, Value> = pages.iter().filter_map(|page|
            page["id"].as_str().map(|id| (id.to_owned(), page.clone()))).collect();
        order.retain(|id| remaining.contains_key(id));
        for page in pages {
            if let Some(id) = page["id"].as_str() {
                if !order.iter().any(|known| known == id) { order.push(id.to_owned()); }
            }
        }
        order.iter().filter_map(|id| remaining.remove(id)).collect()
    }
    fn needs_visible_target(&self, pages: &[Value]) -> bool {
        // targets() also runs for background probes and commands. Its ordering
        // cache is not the last state published to the workspace.
        let previous: Vec<String> = self.tabs.lock().unwrap_or_else(|error| error.into_inner())
            .iter().filter_map(|page| page["id"].as_str().map(str::to_owned)).collect();
        let active_is_live = self.target_id.as_ref().is_some_and(|target|
            pages.iter().any(|page| page["id"].as_str() == Some(target)));
        if page_ids_changed(&previous, pages) || !active_is_live {
            self.pending_tab_selection.store(true, Ordering::Release);
        }
        self.pending_tab_selection.load(Ordering::Acquire)
    }
}
struct Host {
    root: PathBuf,
    mount: usize,
    sequence: u64,
    active: Option<String>,
    selection: Option<Value>,
    sources: HashMap<String, Source>,
}
static HOST: OnceLock<Mutex<Option<Host>>> = OnceLock::new();
static EXIT_STAGE: AtomicU8 = AtomicU8::new(0);
static VIEWPORT_REVISION: AtomicU64 = AtomicU64::new(0);
fn host() -> &'static Mutex<Option<Host>> { HOST.get_or_init(|| Mutex::new(None)) }
fn client() -> Result<reqwest::Client> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    if let Some(client) = CLIENT.get() { return Ok(client.clone()); }
    let client = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(5)).build()?;
    let _ = CLIENT.set(client.clone());
    Ok(client)
}
#[cfg(target_os = "macos")]
fn atomic(path: &Path, value: &Value) -> Result<()> {
    let pending = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&pending, serde_json::to_vec(value)?)?;
    std::fs::rename(pending, path)?;
    Ok(())
}
#[cfg(target_os = "windows")]
fn descriptor(source: &Source) -> Result<Value> { windows::descriptor(source) }

#[cfg(target_os = "macos")]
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
    let windows = value["nativeWindows"].as_array().context("missing native window inventory")?;
    ensure!(windows.iter().all(|window| window["hasWebContent"].as_bool().is_some()
        && (window["hasWebContent"] == false || window["id"].as_i64() == Some(-1))),
        "native browser unexpectedly created an additional web window");
    Ok(value)
}

async fn wait_for_descriptor(source: &Source, timeout: Duration) -> Result<()> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        match descriptor(source) {
            Ok(_) => return Ok(()),
            Err(error) if tokio::time::Instant::now() >= deadline => {
                return Err(error.context("native view creation timed out"));
            }
            Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
        }
    }
}

fn launch_failure(error: anyhow::Error) -> anyhow::Error {
    anyhow::anyhow!("原生视图创建未完成；该档案已停止：{error:#}")
}

impl Host {
    fn detach(&mut self) -> Result<()> {
        VIEWPORT_REVISION.fetch_add(1, Ordering::AcqRel);
        self.sequence += 1;
        #[cfg(target_os = "windows")]
        windows::select(None)?;
        #[cfg(target_os = "macos")]
        atomic(&self.root.join("control.json"), &json!({
            "sequence": self.sequence, "action": "detach",
        }))?;
        self.active = None;
        self.selection = None;
        Ok(())
    }
    fn select(&mut self, id: &str) -> Result<()> {
        let source = self.sources.get(id).context("profile has no native view")?;
        descriptor(source)?;
        let mut selection = json!({
            "profile": source.profile_id, "pid": source.pid,
            "session": source.session, "generation": 1, "snapshot": source.snapshot,
            "targetId": source.target_id,
            "extensionPopup": source.popup_target.is_some() && source.popup_target == source.target_id,
        });
        if self.selection.as_ref() == Some(&selection) { return Ok(()); }
        if self.active.as_deref() != Some(id) {
            VIEWPORT_REVISION.fetch_add(1, Ordering::AcqRel);
        }
        let key = selection.clone();
        self.sequence += 1;
        selection["sequence"] = json!(self.sequence);
        #[cfg(target_os = "windows")]
        windows::select(Some(source.pid))?;
        #[cfg(target_os = "macos")]
        atomic(&self.root.join("control.json"), &selection)?;
        self.selection = Some(key);
        self.active = Some(id.into());
        Ok(())
    }
}
async fn mount_host() -> Result<Host> {
    #[cfg(target_os = "macos")]
    use std::os::unix::fs::PermissionsExt;
    let root = crate::runtime::runtime_dir()?.join("native-host").join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir_all(&root)?;
    #[cfg(target_os = "macos")]
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700))?;
    #[cfg(target_os = "macos")]
    let control = std::ffi::CString::new(root.join("control.json").to_string_lossy().as_bytes())?;
    #[cfg(target_os = "macos")]
    let output = std::ffi::CString::new(root.join("host.json").to_string_lossy().as_bytes())?;
    let window = crate::main_window().context("main workspace window is not ready")?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let native_window = window.clone();
    window.run_on_main_thread(move || {
        #[cfg(target_os = "macos")]
        let result = native_window.ns_view().map(|parent| unsafe {
            let mount = shardx_native_host_create(parent, control.as_ptr(), output.as_ptr()) as usize;
            if mount != 0 { shardx_native_host_exit_handler(Some(request_native_exit)); }
            mount
        }).map_err(|error| error.to_string());
        #[cfg(target_os = "windows")]
        let result = native_window.hwnd().map_err(|error| error.to_string())
            .and_then(|parent| windows::mount(parent.0 as usize).map_err(|error| error.to_string()));
        let _ = tx.send(result);
    })?;
    let mount = rx.await?.map_err(anyhow::Error::msg)?;
    ensure!(mount != 0, "native host mount failed");
    Ok(Host { root, mount, sequence: 0, active: None, selection: None, sources: HashMap::new() })
}
async fn targets(source: &Source) -> Result<Vec<Value>> {
    let values: Vec<Value> = client()?.get(format!("http://127.0.0.1:{}/json/list", source.port))
        .send().await?.error_for_status()?.json().await?;
    Ok(source.order_tabs(values.into_iter().filter(|value| value["type"] == "page").collect()))
}
fn next_tab_after_close(pages: &[Value], target: &str) -> Option<String> {
    let index = pages.iter().position(|page| page["id"].as_str() == Some(target))?;
    pages.get(index + 1).or_else(|| index.checked_sub(1).and_then(|left| pages.get(left)))
        .and_then(|page| page["id"].as_str()).map(str::to_owned)
}
async fn page_command(source: &Source, target: &str, method: &str, params: Value) -> Result<Value> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(1);
    loop {
        let page = targets(source).await?.into_iter().find(|value| value["id"] == target)
            .context("tab closed or belongs to another profile")?;
        let address = page["webSocketDebuggerUrl"].as_str().context("tab has no debugging endpoint")?;
        match debug_commands(source, address, vec![(method, params.clone())]).await {
            Err(error) if error.downcast_ref::<DebugCommandError>().is_some_and(|error|
                error.0["code"] == -32000 && error.0["message"] == "Not attached to an active page")
                && tokio::time::Instant::now() < deadline => {
                // Chromium can publish a target before its replacement renderer
                // is attached during navigation. This rejection did not execute
                // the command; retry it briefly against the same live target.
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            result => return result,
        }
    }
}

#[derive(Debug)]
struct DebugCommandError(Value);
impl std::fmt::Display for DebugCommandError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "browser command failed: {}", self.0)
    }
}
impl std::error::Error for DebugCommandError {}

fn is_logged_in_whatsapp(sample: &Value) -> bool {
    sample["login"] == "loggedIn"
        && sample["url"].as_str().and_then(|value| url::Url::parse(value).ok())
            .is_some_and(|url| url.scheme() == "https" && url.host_str() == Some("web.whatsapp.com"))
}

async fn restored_whatsapp_target(source: &Source) -> Result<Option<String>> {
    Ok(restored_whatsapp_target_with_budget(source, Duration::from_secs(15)).await)
}

async fn restored_whatsapp_target_with_budget(source: &Source, budget: Duration) -> Option<String> {
    // Session targets and their renderers can appear after the chooser. Keep a
    // short discovery grace for fresh profiles, and a hard bound for slow or
    // unresponsive restored tabs without turning a probe failure into a crash.
    let discovery = tokio::time::Instant::now() + Duration::from_secs(1);
    tokio::time::timeout(budget, async {
        let mut awakened = HashSet::new();
        loop {
            let pages = match targets(source).await {
                Ok(pages) => pages,
                Err(_) => {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    continue;
                }
            };
            let whatsapp: Vec<_> = pages.iter().filter(|page| {
                page["url"].as_str().and_then(|value| url::Url::parse(value).ok())
                    .is_some_and(|url| url.scheme() == "https" && url.host_str() == Some("web.whatsapp.com"))
            }).collect();
            let mut pending = false;
            for page in whatsapp {
                let Some(target) = page["id"].as_str() else { continue; };
                if !awakened.contains(target) {
                    // Restored background tabs may be frozen or lazily loaded.
                    // Wake them before inspecting login, without reloading or
                    // changing their persisted navigation/session state.
                    let _ = tokio::time::timeout(Duration::from_millis(500),
                        page_command(source, target, "Page.setWebLifecycleState", json!({"state":"active"}))).await;
                    if matches!(tokio::time::timeout(Duration::from_secs(1),
                        page_command(source, target, "Page.bringToFront", json!({}))).await, Ok(Ok(_))) {
                        awakened.insert(target.to_owned());
                    }
                }
                let result = tokio::time::timeout(Duration::from_millis(1500),
                    page_command(source, target, "Runtime.evaluate", json!({
                        "expression": include_str!("page_environment.js"), "returnByValue": true,
                    }))).await;
                let Ok(Ok(result)) = result else { pending = true; continue; };
                let sample = &result["result"]["value"];
                if is_logged_in_whatsapp(sample) { return Some(target.to_owned()); }
                // One signed-out tab must not hide another authenticated tab.
                pending |= sample["login"] != "loggedOut";
            }
            if !pending && tokio::time::Instant::now() >= discovery { return None; }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }).await.unwrap_or(None)
}

async fn debug_commands(source: &Source, address: &str, commands: Vec<(&str, Value)>) -> Result<Value> {
    ensure!(address.starts_with(&format!("ws://127.0.0.1:{}/", source.port)), "foreign debugging endpoint");
    let (mut socket, _) = tokio_tungstenite::connect_async(address).await?;
    let response = tokio::time::timeout(Duration::from_secs(10), async {
        let mut result = Value::Null;
        for (index, (method, params)) in commands.into_iter().enumerate() {
            let id = index + 1;
            socket.send(tokio_tungstenite::tungstenite::Message::Text(json!({
                "id": id, "method": method, "params": params,
            }).to_string())).await?;
            loop {
                let message = socket.next().await.context("tab connection closed")??;
                if !message.is_text() { continue; }
                let value: Value = serde_json::from_str(message.to_text()?)?;
                if value["id"] == id {
                    if let Some(error) = value.get("error") {
                        return Err(DebugCommandError(error.clone()).into());
                    }
                    result = value["result"].clone();
                    break;
                }
            }
        }
        Ok::<_, anyhow::Error>(result)
    }).await??;
    let _ = socket.close(None).await;
    Ok(response)
}

fn browser_url(value: &str) -> Result<url::Url> {
    let parsed = url::Url::parse(value)?;
    let allowed = match parsed.scheme() {
        "https" | "http" => true,
        "about" => parsed.path() == "blank",
        "chrome" => matches!(parsed.host_str(), Some("settings" | "extensions" | "bookmarks" | "history" | "downloads" | "password-manager" | "version" | "newtab")),
        "chrome-extension" => parsed.host_str().is_some_and(|id|
            id.len() == 32 && id.bytes().all(|byte| (b'a'..=b'p').contains(&byte))),
        _ => false,
    };
    ensure!(allowed && parsed.username().is_empty() && parsed.password().is_none(), "unsupported browser address");
    Ok(parsed)
}

fn same_tool_page(requested: &url::Url, existing: &str) -> bool {
    requested.scheme() == "chrome" && url::Url::parse(existing).is_ok_and(|existing|
        existing.scheme() == "chrome" && existing.host_str() == requested.host_str())
}

async fn browser_command(source: &Source, method: &str, params: Value) -> Result<Value> {
    let version: Value = client()?.get(format!("http://127.0.0.1:{}/json/version", source.port))
        .send().await?.error_for_status()?.json().await?;
    debug_commands(source, version["webSocketDebuggerUrl"].as_str().context("browser endpoint missing")?,
        vec![(method, params)]).await
}

// A worker target can be published before background.js installs its handlers.
// Yield in that worker's event loop, and never send a tool action until ready.
const WORKSPACE_TOOLS_READY: &str = r#"new Promise(resolve => {
    const deadline = Date.now() + 3000;
    const check = () => {
        if (typeof globalThis.workspaceTools === "function") resolve(true);
        else if (Date.now() >= deadline) resolve(false);
        else setTimeout(check, 25);
    };
    check();
})"#;

async fn extension_tools(source: &Source, target: &str, inventory: &Value, action: &str, value: Option<&str>) -> Result<Value> {
    let extension = inventory["extensions"].as_array().context("extension inventory missing")?.iter()
        .find(|item| item["path"].as_str().is_some_and(|path| Path::new(path).file_name().is_some_and(|name| name == "NativeWorkspace")))
        .context("native workspace extension is not loaded")?;
    let id = extension["id"].as_str().context("native workspace extension id missing")?;
    let worker_url = format!("chrome-extension://{id}/background.js");
    let list_url = format!("http://127.0.0.1:{}/json/list", source.port);
    let mut workers: Vec<Value> = client()?.get(&list_url).send().await?.error_for_status()?.json().await?;
    if !workers.iter().any(|item| item["type"] == "service_worker" && item["url"] == worker_url) {
        let page = targets(source).await?.into_iter().find(|page| page["id"] == target).context("browser tab closed")?;
        debug_commands(source, page["webSocketDebuggerUrl"].as_str().context("page endpoint missing")?, vec![
            ("ServiceWorker.enable", json!({})),
            ("ServiceWorker.startWorker", json!({"scopeURL":format!("chrome-extension://{id}/")})),
        ]).await?;
        workers = client()?.get(&list_url).send().await?.error_for_status()?.json().await?;
    }
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    let worker = loop {
        if let Some(worker) = workers.iter().find(|item| item["type"] == "service_worker" && item["url"] == worker_url) {
            break worker.clone();
        }
        ensure!(tokio::time::Instant::now() < deadline, "native workspace extension worker is not ready");
        tokio::time::sleep(Duration::from_millis(25)).await;
        workers = client()?.get(&list_url).send().await?.error_for_status()?.json().await?;
    };
    let address = worker["webSocketDebuggerUrl"].as_str().context("worker endpoint missing")?;
    let initialized = debug_commands(source, address, vec![("Runtime.evaluate", json!({
        "expression":WORKSPACE_TOOLS_READY,"awaitPromise":true,"returnByValue":true
    }))]).await?;
    ensure!(initialized["result"]["value"] == true,
        "native workspace extension handlers did not initialize: {}", initialized);
    let expression = format!("globalThis.workspaceTools({},{})", serde_json::to_string(action)?, serde_json::to_string(&value)?);
    let result = debug_commands(source, address,
        vec![("Runtime.evaluate", json!({"expression":expression,"awaitPromise":true,"returnByValue":true}))]).await?;
    ensure!(result.get("exceptionDetails").is_none(), "browser tool failed: {}", result["exceptionDetails"]);
    Ok(result["result"]["value"].clone())
}

// Chrome's settings API changes the persisted browser default without opening
// the transient native zoom bubble used by tabs.setZoom in headless mode.
async fn default_zoom(source: &Source, target: &str, inventory: &Value, action: &str, value: Option<&str>) -> Result<f64> {
    let pages = targets(source).await?;
    let existing = pages.iter().find(|page| page["url"].as_str().is_some_and(|url| url.starts_with("chrome://settings/")))
        .and_then(|page| page["id"].as_str()).map(str::to_owned);
    let temporary = existing.is_none();
    let settings = if let Some(id) = existing { id } else {
        let marker = format!("about:blank#{}", uuid::Uuid::new_v4());
        extension_tools(source, target, inventory, "newBackgroundTab", Some(&marker)).await?;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        let id = loop {
            if let Some(page) = targets(source).await?.iter().find(|page| page["url"] == marker) {
                break page["id"].as_str().context("settings tab missing")?.to_owned();
            }
            ensure!(tokio::time::Instant::now() < deadline, "settings tab did not become ready");
            tokio::time::sleep(Duration::from_millis(25)).await;
        };
        page_command(source, &id, "Page.navigate", json!({"url":"chrome://settings/"})).await?;
        id
    };
    let result = async {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        loop {
            let state = page_command(source, &settings, "Runtime.evaluate", json!({
                "expression":"typeof chrome.settingsPrivate?.getDefaultZoom === 'function'", "returnByValue":true})).await?;
            if state["result"]["value"] == true { break; }
            ensure!(tokio::time::Instant::now() < deadline, "browser settings API did not become ready");
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        let read = "new Promise(resolve => chrome.settingsPrivate.getDefaultZoom(resolve))";
        let current = page_command(source, &settings, "Runtime.evaluate", json!({
            "expression":read,"awaitPromise":true,"returnByValue":true})).await?;
        let current = current["result"]["value"].as_f64().context("browser default zoom missing")?;
        let next = match action {
            "zoom" => value.context("zoom missing")?.parse::<f64>()?,
            "zoomIn" => ((current + 0.1) * 100.0).round().min(500.0) / 100.0,
            "zoomOut" => ((current - 0.1) * 100.0).round().max(25.0) / 100.0,
            "resetZoom" => 1.0,
            _ => return Ok(current),
        };
        ensure!(next.is_finite() && (0.25..=5.0).contains(&next), "invalid browser zoom");
        let expression = format!("new Promise((resolve, reject) => chrome.settingsPrivate.setDefaultZoom({next}, () => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : chrome.settingsPrivate.getDefaultZoom(resolve)))");
        let changed = page_command(source, &settings, "Runtime.evaluate", json!({
            "expression":expression,"awaitPromise":true,"returnByValue":true})).await?;
        ensure!(changed.get("exceptionDetails").is_none(), "browser zoom failed: {}", changed["exceptionDetails"]);
        changed["result"]["value"].as_f64().context("browser default zoom missing")
    }.await;
    if temporary {
        let _ = client()?.get(format!("http://127.0.0.1:{}/json/close/{settings}", source.port)).send().await;
    }
    result
}

async fn account_login(source: &Source, target: &str, account: &crate::accounts::Account) -> Result<Value> {
    let expected = url::Url::parse(&account.url)?.origin().ascii_serialization();
    let payload = json!({"origin":expected,"username":account.username,"password":account.password});
    let expression = format!("({})({})",include_str!("page_login.js"),serde_json::to_string(&payload)?);
    let result = page_command(source,target,"Runtime.evaluate",json!({"expression":expression,"returnByValue":true})).await?;
    // A website exception may contain field values; never return its body.
    ensure!(result.get("exceptionDetails").is_none(),"website login form rejected input");
    Ok(result["result"]["value"].clone())
}

pub(super) async fn tools(binding: &ViewBinding, action: &str, value: Option<&str>) -> Result<Value> {
    ensure!(matches!(action, "preview" | "state" | "latency" | "environment" | "network" | "services" | "accountLogin" | "bookmark" | "zoom" | "zoomIn" | "zoomOut" | "resetZoom" | "extensionAction"), "unknown browser tool");
    let owned_source = {
        let guard = host().lock().await;
        let host = guard.as_ref().context("native workspace is not running")?;
        let source = host.sources.get(&binding.profile_id).context("profile has no native view")?;
        ensure!(source.matches(binding) && host.active.as_deref() == Some(&binding.profile_id),
            "closed or stale native view session");
        source.clone()
    };
    if action == "preview" {
        // One still image only while HTML temporarily covers the native layer.
        // Normal scrolling/input continues to use the live compositor, not frames.
        descriptor(&owned_source)?;
        let target = owned_source.target_id.as_deref().context("no active browser tab")?;
        let result = tokio::time::timeout(Duration::from_secs(2), page_command(&owned_source, target,
            "Page.captureScreenshot", json!({"format":"jpeg","quality":70,"fromSurface":true,"captureBeyondViewport":false}))).await??;
        let data = result["data"].as_str().context("browser preview missing")?;
        ensure!(data.len() <= 8 * 1024 * 1024, "browser preview too large");
        let guard = host().lock().await;
        let host = guard.as_ref().context("native workspace closed")?;
        ensure!(host.active.as_deref() == Some(&binding.profile_id)
            && host.sources.get(&binding.profile_id).is_some_and(|source|
                source.matches(binding) && source.target_id.as_deref() == Some(target)), "stale browser preview");
        return Ok(json!(format!("data:image/jpeg;base64,{data}")));
    }
    if matches!(action,"environment" | "network" | "services") {
        descriptor(&owned_source)?;
        let request: Value = serde_json::from_str(value.context("measurement target missing")?)?;
        let target = owned_source.target_id.as_deref().context("no active browser tab")?;
        ensure!(request["targetId"].as_str() == Some(target), "stale measurement target");
        let result = if action == "environment" {
            let result = page_command(&owned_source,target,"Runtime.evaluate",json!({"expression":include_str!("page_environment.js"),"returnByValue":true})).await?;
            ensure!(result.get("exceptionDetails").is_none(),"environment detection failed");
            let sample = result["result"]["value"].clone();
            ensure!(sample["url"] == request["url"], "page navigated during detection");
            sample
        } else if action == "network" {
            let inventory = browser_command(&owned_source,"Extensions.getExtensions",json!({})).await?;
            extension_tools(&owned_source,target,&inventory,"network",None).await?
        } else {
            let workers: Vec<Value> = client()?.get(format!("http://127.0.0.1:{}/json/list",owned_source.port)).send().await?.error_for_status()?.json().await?;
            let mut snapshot = json!({"connections":[],"status":"not-reported","measuredAt":crate::accounts::now()*1000});
            for worker in workers.iter().filter(|worker| worker["type"] == "service_worker" && worker["url"].as_str().is_some_and(|u|u.starts_with("chrome-extension://"))) {
                let Some(address) = worker["webSocketDebuggerUrl"].as_str() else { continue; };
                let expression = "typeof connectionSnapshot === 'function' ? connectionSnapshot({}).then(s => ({status:'reported',measuredAt:s.checkedAt,connections:s.connections.map(c => ({key:c.key,status:c.status,mode:c.mode,url:c.url,checkedAt:c.checkedAt,latencyMs:c.latencyMs,error:c.error}))})) : null";
                let result = tokio::time::timeout(Duration::from_secs(18),debug_commands(&owned_source,address,vec![("Runtime.evaluate",json!({"expression":expression,"awaitPromise":true,"returnByValue":true}))])).await??;
                if result["result"]["value"].is_object() { snapshot = result["result"]["value"].clone(); break; }
            }
            snapshot
        };
        let guard = host().lock().await;
        let host = guard.as_ref().context("native workspace is not running")?;
        ensure!(host.active.as_deref() == Some(&binding.profile_id) && host.sources.get(&binding.profile_id).is_some_and(|s| s.matches(binding) && s.target_id.as_deref() == Some(target)),"closed or stale measurement session");
        return Ok(result);
    }
    if action == "accountLogin" {
        let account_id = value.context("account id missing")?;
        let account = crate::accounts::load(&binding.profile_id)?.into_iter().find(|a| a.id == account_id).context("account not found")?;
        let _command = owned_source.commands.lock().await;
        descriptor(&owned_source)?;
        let target = owned_source.target_id.as_deref().context("no active browser tab")?;
        return account_login(&owned_source,target,&account).await;
    }
    if action == "latency" {
        // A read-only probe must never queue navigation, keystrokes or account
        // switches behind its network timeout.
        descriptor(&owned_source)?;
        let request: Value = serde_json::from_str(value.context("latency target missing")?)?;
        let target = owned_source.target_id.as_deref().context("no active browser tab")?;
        ensure!(request["targetId"].as_str() == Some(target), "stale latency target");
        let expected_url = request["url"].as_str().context("latency URL missing")?;
        let parsed = url::Url::parse(expected_url)?;
        ensure!(matches!(parsed.scheme(), "http" | "https"), "latency needs a website");
        let result = page_command(&owned_source, target, "Runtime.evaluate", json!({
            "expression": include_str!("page_latency.js"), "awaitPromise": true, "returnByValue": true,
        })).await?;
        ensure!(result.get("exceptionDetails").is_none(), "page latency probe failed");
        let sample = result["result"]["value"].clone();
        ensure!(sample["url"].as_str() == Some(expected_url), "page navigated during latency probe");
        let guard = host().lock().await;
        let host = guard.as_ref().context("native workspace is not running")?;
        ensure!(host.active.as_deref() == Some(&binding.profile_id)
            && host.sources.get(&binding.profile_id).is_some_and(|current|
                current.matches(binding) && current.target_id.as_deref() == Some(target)),
            "closed or stale latency session");
        return Ok(sample);
    }
    // Slow extension/settings requests serialize only this browser, never
    // the global host used for viewport updates and account switching.
    let _command = owned_source.commands.lock().await;
    let source = &owned_source;
    descriptor(source)?;
    let target = source.target_id.as_deref().context("no active browser tab")?;
    let inventory = browser_command(source, "Extensions.getExtensions", json!({})).await?;
    if action == "extensionAction" {
        let id = value.context("extension id missing")?;
        ensure!(id.len() == 32 && id.bytes().all(|byte| (b'a'..=b'p').contains(&byte)), "invalid extension id");
        let tabs = browser_command(source, "Target.getTargets", json!({"filter":[{"type":"tab"},{"exclude":true}]})).await?;
        let active: Vec<&Value> = tabs["targetInfos"].as_array().context("browser tabs missing")?.iter()
            .filter(|tab| tab["embedderData"]["tabActive"] == true).collect();
        ensure!(active.len() == 1, "browser has no unique active tab");
        let before = targets(source).await?;
        browser_command(source, "Extensions.triggerAction", json!({"id":id, "targetId":active[0]["targetId"]})).await?;
        let deadline = tokio::time::Instant::now() + Duration::from_millis(750);
        loop {
            let pages = targets(source).await?;
            if let Some(created) = pages.iter().find(|page| page["url"].as_str().is_some_and(|url|
                url.starts_with(&format!("chrome-extension://{id}/")))
                && !before.iter().any(|old| old["id"] == page["id"])) {
                let tabs = browser_command(source, "Target.getTargets", json!({"filter":[{"type":"tab"},{"exclude":true}]})).await?;
                let is_tab = tabs["targetInfos"].as_array().is_some_and(|tabs| tabs.iter().any(|tab| tab["url"] == created["url"] && tab["embedderData"]["tabStripIndex"].is_number()));
                let mut guard = host().lock().await;
                let host = guard.as_mut().context("native workspace is not running")?;
                let current = host.sources.get_mut(&binding.profile_id)
                    .filter(|current| current.matches(binding)).context("closed or stale native view session")?;
                current.target_id = created["id"].as_str().map(str::to_owned);
                if !is_tab { current.popup_target = current.target_id.clone(); }
                if host.active.as_deref() == Some(&binding.profile_id) { host.select(&binding.profile_id)?; }
                break;
            }
            if tokio::time::Instant::now() >= deadline { break; }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        return Ok(json!({"ok":true}));
    }
    let zoom = if action.starts_with("zoom") || action == "resetZoom" {
        Some(default_zoom(source, target, &inventory, action, value).await?)
    } else { None };
    let tool = if action.starts_with("zoom") || action == "resetZoom" { "state" } else { action };
    let mut state = extension_tools(source, target, &inventory, tool, value).await?;
    if let Some(zoom) = zoom { state["zoom"] = json!(zoom); }
    if let Some(extensions) = state["extensions"].as_array_mut() {
        for extension in extensions {
            let manifest = inventory["extensions"].as_array().and_then(|items| items.iter().find(|item| item["id"] == extension["id"]))
                .and_then(|item| item["path"].as_str()).map(|path| Path::new(path).join("manifest.json"))
                .and_then(|path| std::fs::read(path).ok()).and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
            extension["hasAction"] = json!(manifest.as_ref().is_none_or(|manifest|
                ["action", "browser_action", "page_action"].iter().any(|key| manifest.get(key).is_some())));
        }
    }
    Ok(state)
}

fn unique_visible_target(observations: Vec<(String, bool)>) -> Option<String> {
    let mut visible = observations.into_iter().filter_map(|(id, visible)| visible.then_some(id));
    let first = visible.next()?;
    if visible.next().is_some() { None } else { Some(first) }
}

fn page_ids_changed(previous: &[String], pages: &[Value]) -> bool {
    let current: Vec<&str> = pages.iter().filter_map(|page| page["id"].as_str()).collect();
    previous.iter().map(String::as_str).ne(current)
}

async fn visible_target(source: &Source, pages: &[Value]) -> Option<String> {
    // CDP's target list order is not an active-tab indication. A page-created
    // tab can become visible without a workbench activateTab command.
    if pages.len() == 1 { return pages[0]["id"].as_str().map(str::to_owned); }
    let ids: Vec<String> = pages.iter().filter_map(|page| page["id"].as_str().map(str::to_owned)).collect();
    let observations = futures_util::stream::iter(ids)
        .map(|id: String| {
            let source = source.clone();
            async move {
            let result = tokio::time::timeout(Duration::from_millis(500),
                page_command(&source, &id, "Runtime.evaluate", json!({
                    "expression": "document.visibilityState", "returnByValue": true,
                }))).await;
            let visible = matches!(result, Ok(Ok(ref value)) if value["result"]["value"] == "visible");
            (id, visible)
            }
        }).buffer_unordered(8).collect::<Vec<_>>().await;
    // Multiple visible pages may mean a separate popup; never guess its
    // compositor or route input based on target-list ordering.
    unique_visible_target(observations)
}

pub(super) async fn launch(profile_id: &str, activate: bool) -> Result<u32> {
    static STARTS: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
    let slots = STARTS.get_or_init(|| tokio::sync::Semaphore::new(
        super::launch_parallelism(crate::host_logical_cores(), crate::host_ram_gb())));
    let _startup = slots.acquire().await.context("browser startup queue closed")?;
    static NEXT_START: OnceLock<Mutex<tokio::time::Instant>> = OnceLock::new();
    let next_start = NEXT_START.get_or_init(|| Mutex::new(tokio::time::Instant::now()));
    if crate::host_logical_cores() <= 4 {
        let deadline = *next_start.lock().await;
        tokio::time::sleep_until(deadline).await;
    }
    ensure!(EXIT_STAGE.load(Ordering::Acquire) == 0, "native workspace is shutting down");
    ensure!(!profile_id.is_empty() && profile_id.len() <= 128
        && profile_id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')),
        "invalid profile id");
    let config = {
        let mut guard = host().lock().await;
        if guard.is_none() { *guard = Some(mount_host().await?); }
        let host = guard.as_mut().unwrap();
        if let Some(source) = host.sources.get(profile_id).cloned() {
            if crate::process::Tracker::shared().is_running(profile_id) {
                if activate || host.active.is_none() { host.select(profile_id)?; }
                return Ok(source.pid);
            }
            host.sources.remove(profile_id);
        }
        ensure!(!crate::process::Tracker::shared().is_running(profile_id),
            "请先停止此档案的独立窗口，再使用单窗口启动");
        #[cfg(target_os = "macos")]
        let library = {
        let bytes = include_bytes!(concat!(env!("OUT_DIR"), "/NativeBrowserHost.dylib"));
        let digest = format!("{:x}", Sha256::digest(bytes));
        let library = host.root.join(format!("NativeBrowserHost-{digest}.dylib"));
        if !std::fs::read(&library).is_ok_and(|existing| existing == bytes) {
            std::fs::write(&library, bytes)?;
        }
        library
        };
        #[cfg(target_os = "windows")]
        let library = host.root.join(profile_id).join("native-windows");
        let snapshot = host.root.join(format!("source-{profile_id}.json"));
        std::fs::create_dir_all(snapshot.with_extension("json.commands"))?;
        SpawnConfig { library, snapshot, host_state: host.root.join("host.json"),
            profile_id: profile_id.into(), session: uuid::Uuid::new_v4().to_string() }
    };
    // No global host lock across network preparation, process spawn or CDP.
    // Existing browsers, bounds and management remain responsive during launch.
    let snapshot = config.snapshot.clone();
    let session = config.session.clone();
    let bus = crate::bus().await.map_err(anyhow::Error::msg)?;
    let launched = crate::launch::launch_profile_native(profile_id, bus.port, &bus.token, &config).await?;
    let ready: Result<Source> = async {
        let mut source = Source { profile_id: profile_id.into(), view_id: uuid::Uuid::new_v4().to_string(),
            pid: launched.pid, session, snapshot, port: launched.cdp.context("native browser CDP not ready")?.port,
            target_id: None, popup_target: None, tab_order: Default::default(),
            tabs: Default::default(), pending_tab_selection: Default::default(), commands: Default::default() };
        #[cfg(target_os = "windows")]
        windows::register(source.pid, &source.session)?;
        wait_for_descriptor(&source, Duration::from_secs(15)).await?;
        let pages = targets(&source).await?;
        source.target_id = pages.iter().find(|page| page["url"] == super::START_PAGE_URL)
            .and_then(|page| page["id"].as_str()).map(str::to_owned);
        if source.target_id.is_none() {
            // A restored session can ignore a positional startup URL. Create
            // the chooser in its existing Chrome window before publishing the
            // source, preserving every restored tab and avoiding an old-page
            // flash while the launcher waits for its first state poll.
            let target = pages.first().and_then(|page| page["id"].as_str())
                .context("native browser has no page target")?;
            let inventory = browser_command(&source, "Extensions.getExtensions", json!({})).await?;
            extension_tools(&source, target, &inventory, "newTab", Some(super::START_PAGE_URL)).await?;
            let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
            loop {
                source.target_id = targets(&source).await?.iter()
                    .find(|page| page["url"] == super::START_PAGE_URL)
                    .and_then(|page| page["id"].as_str()).map(str::to_owned);
                if source.target_id.is_some() { break; }
                ensure!(tokio::time::Instant::now() < deadline, "website start page did not become ready");
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        }
        let saved = crate::profile::load_raw(profile_id)?;
        let mut startup: Vec<String> = saved.config.get("startup_urls").and_then(Value::as_array).into_iter().flatten()
            .filter_map(Value::as_str).take(20).map(str::to_owned).collect();
        // A damaged account vault never prevents opening existing browser data.
        if let Ok(accounts) = crate::accounts::load(profile_id) {
            startup.extend(accounts.into_iter().filter(|a| a.auto_login).map(|a| a.url));
        }
        let mut existing: Vec<String> = targets(&source).await?.iter().filter_map(|p| p["url"].as_str().map(str::to_owned)).collect();
        if !startup.is_empty() {
            let inventory = browser_command(&source,"Extensions.getExtensions",json!({})).await?;
            for url in startup {
                let parsed = url::Url::parse(&url)?;
                ensure!(matches!(parsed.scheme(),"http"|"https") && parsed.username().is_empty() && parsed.password().is_none(),"invalid startup website");
                if !existing.contains(&url) {
                    extension_tools(&source,source.target_id.as_deref().unwrap(),&inventory,"newBackgroundTab",Some(&url)).await?;
                    existing.push(url);
                }
            }
        }
        // The chooser remains the default for fresh or signed-out profiles.
        // A persisted WhatsApp tab is restored only when the page proves its
        // own authenticated state; URL history alone never counts as login.
        if let Some(target) = restored_whatsapp_target(&source).await? {
            source.target_id = Some(target);
        }
        client()?.get(format!("http://127.0.0.1:{}/json/activate/{}", source.port, source.target_id.as_deref().unwrap()))
            .send().await?.error_for_status()?;
        let initial_tabs = targets(&source).await?;
        *source.tabs.lock().unwrap_or_else(|error| error.into_inner()) = initial_tabs;
        Ok(source)
    }.await;
    let source = match ready {
        Ok(source) => source,
        Err(error) => {
            #[cfg(target_os = "windows")]
            windows::remove(launched.pid);
            let _ = crate::process::Tracker::shared().kill(profile_id).await;
            return Err(launch_failure(error));
        }
    };
    let dialog_source = source.clone();
    let selected = {
        let mut guard = host().lock().await;
        match guard.as_mut().filter(|_| EXIT_STAGE.load(Ordering::Acquire) == 0) {
            Some(host) => {
                host.sources.insert(profile_id.into(), source);
                let selected = if activate || host.active.is_none() { host.select(profile_id) } else { Ok(()) };
                if selected.is_err() { host.sources.remove(profile_id); }
                selected
            }
            None => Err(anyhow::anyhow!("native workspace closed during launch")),
        }
    };
    if let Err(error) = selected {
        let _ = crate::process::Tracker::shared().kill(profile_id).await;
        return Err(error);
    }
    if let Err(error) = file_dialog::start(dialog_source).await {
        {
            let mut guard = host().lock().await;
            if let Some(host) = guard.as_mut() { host.sources.remove(profile_id); }
        }
        let _ = crate::process::Tracker::shared().kill(profile_id).await;
        return Err(launch_failure(error));
    }
    let login_source = {
        let guard = host().lock().await;
        guard.as_ref().and_then(|host| host.sources.get(profile_id)).cloned()
    };
    if let Some(source) = login_source {
        tokio::spawn(async move {
            let Ok(accounts) = crate::accounts::load(&source.profile_id) else { return; };
            for account in accounts.into_iter().filter(|account| account.auto_login) {
                for _ in 0..12 {
                    if descriptor(&source).is_err() { return; }
                    let Ok(pages) = targets(&source).await else { break; };
                    let origin = url::Url::parse(&account.url).ok().map(|u| u.origin());
                    let page = pages.iter().find(|p| p["url"].as_str().and_then(|v| url::Url::parse(v).ok()).map(|u|u.origin()) == origin);
                    if let Some(target) = page.and_then(|p| p["id"].as_str()) {
                        let _command = source.commands.lock().await;
                        if let Ok(result) = account_login(&source,target,&account).await {
                            if result["status"] != "noLoginForm" { break; }
                        }
                    }
                    tokio::time::sleep(Duration::from_millis(750)).await;
                }
            }
        });
    }
    // Readiness only means the first native frame exists. Give four-core hosts
    // a brief settling gap before the next cold renderer is started.
    if crate::host_logical_cores() <= 4 {
        *next_start.lock().await = tokio::time::Instant::now() + Duration::from_millis(750);
    }
    Ok(launched.pid)
}

pub(super) async fn stop(profile_id: &str) -> Result<bool> {
    let removed = {
        let mut guard = host().lock().await;
        let Some(host) = guard.as_mut() else {
            return crate::process::Tracker::shared().kill(profile_id).await;
        };
        let removed = host.sources.remove(profile_id).is_some();
        if removed && host.active.as_deref() == Some(profile_id) {
            let next = host.sources.keys().next().cloned();
            if let Some(next) = next {
                if host.select(&next).is_err() {
                    host.detach()?;
                }
            } else {
                host.detach()?;
            }
        }
        removed
    };
    if removed {
        VIEWPORT_REVISION.fetch_add(1, Ordering::AcqRel);
    }
    let stopped = crate::process::Tracker::shared().kill(profile_id).await?;
    Ok(removed || stopped)
}

#[cfg(target_os = "macos")]
pub(super) fn handle_exit_request(app: &tauri::AppHandle, event: tauri::RunEvent) {
    let tauri::RunEvent::ExitRequested { api, code, .. } = event else { return; };
    if HOST.get().is_none() || EXIT_STAGE.load(Ordering::Acquire) == 2 { return; }
    api.prevent_exit();
    if EXIT_STAGE.compare_exchange(0, 1, Ordering::AcqRel, Ordering::Acquire).is_err() { return; }
    crate::process::Tracker::shared().begin_shutdown();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let current = host().lock().await.take();
        if let Some(current) = current {
            VIEWPORT_REVISION.fetch_add(1, Ordering::AcqRel);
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
    #[cfg(target_os = "windows")]
    let identity = host.sources.get(&binding.profile_id).map(|source| (source.pid, source.session.clone())).unwrap();
    ensure!([x, y, width, height].iter().all(|value| value.is_finite()), "invalid native viewport");
    let revision = VIEWPORT_REVISION.fetch_add(1, Ordering::AcqRel) + 1;
    let window = crate::main_window().context("main window closed")?;
    window.run_on_main_thread(move || {
        if VIEWPORT_REVISION.load(Ordering::Acquire) == revision {
            #[cfg(target_os = "macos")]
            unsafe { shardx_native_host_frame(mount as *mut _, x, y, width, height, visible && width >= 64.0 && height >= 64.0); }
            #[cfg(target_os = "windows")]
            if let Err(error) = windows::bounds_for_session(mount, identity.0, &identity.1, x, y, width, height, visible && width >= 64.0 && height >= 64.0) {
                eprintln!("[native-host] viewport: {error:#}");
            }
        }
    })?;
    Ok(())
}
pub(super) async fn contains_profile(id: &str) -> bool {
    host().lock().await.as_ref().is_some_and(|host| host.sources.contains_key(id))
}

pub(super) async fn cached_state() -> Result<Value> {
    let guard = host().lock().await;
    Ok(match guard.as_ref() {
        Some(host) => state_snapshot(host),
        None => json!({"sources": [], "activeId": null, "tabs": []}),
    })
}

pub(super) async fn workspace_state() -> Result<Value> {
    let (source, sequence) = {
        let mut guard = host().lock().await;
        let Some(host) = guard.as_mut() else { return Ok(json!({"sources": [], "activeId": null, "tabs": []})); };
        host.sources.retain(|id, _| crate::process::Tracker::shared().is_running(id));
        #[cfg(target_os = "windows")]
        windows::prune();
        if host.active.as_ref().is_some_and(|id| !host.sources.contains_key(id)) { host.detach()?; }
        (host.active.as_ref().and_then(|id| host.sources.get(id)).cloned(), host.sequence)
    };
    // Polling must not hold the host lock while localhost/CDP responds.
    // When a tool is busy, return its last coherent tab snapshot instead.
    let command = source.as_ref().and_then(|source| source.commands.clone().try_lock_owned().ok());
    let tabs = match source.as_ref() {
        Some(source) if command.is_some() => match targets(source).await {
            Ok(tabs) => tabs,
            Err(error) => {
                // A stop request tears down Chromium's CDP listener before
                // the process tracker observes its exit. Keep the last
                // coherent snapshot for this poll instead of surfacing a
                // transient transport error through the workspace UI.
                if crate::process::Tracker::shared().is_running(&source.profile_id) {
                    eprintln!("[native-host] tab poll deferred for {}: {error:#}", source.profile_id);
                }
                source.tabs.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
            }
        },
        Some(source) => source.tabs.lock().unwrap_or_else(|error| error.into_inner()).clone(),
        None => vec![],
    };
    let mut next_target = None;
    if let Some(source) = source.as_ref().filter(|_| command.is_some()) {
        let popup_selected = source.popup_target.is_some() && source.popup_target == source.target_id
            && tabs.iter().any(|page| page["id"].as_str() == source.popup_target.as_deref());
        let should_resolve_visible_tab = source.needs_visible_target(&tabs);
        next_target = if popup_selected {
            source.target_id.clone()
        } else if should_resolve_visible_tab {
            visible_target(source, &tabs).await
        } else {
            source.target_id.clone()
        };
    }
    let mut guard = host().lock().await;
    let Some(host) = guard.as_mut() else { return Ok(json!({"sources": [], "activeId": null, "tabs": []})); };
    if let Some(source) = source.as_ref().filter(|source| host.sequence == sequence
        && host.active.as_deref() == Some(&source.profile_id)
        && host.sources.get(&source.profile_id).is_some_and(|current| current.session == source.session)) {
        *source.tabs.lock().unwrap_or_else(|error| error.into_inner()) = tabs;
        // A popup can be visible alongside its opener until the extension has
        // moved it into the primary window. Keep resolving on subsequent polls
        // when visibility is ambiguous, even though the target IDs are stable.
        if next_target.is_some() {
            source.pending_tab_selection.store(false, Ordering::Release);
        }
        if let Some(target) = next_target.filter(|target| source.target_id.as_ref() != Some(target)) {
            host.sources.get_mut(&source.profile_id).unwrap().target_id = Some(target);
            host.select(&source.profile_id)?;
        }
    }
    Ok(state_snapshot(host))
}

fn state_snapshot(host: &Host) -> Value {
    let source = host.active.as_ref().and_then(|id| host.sources.get(id));
    let tabs = source.map(|source| source.tabs.lock().unwrap_or_else(|error| error.into_inner()).clone()).unwrap_or_default();
    let sources: Vec<Value> = host.sources.values().map(|source| {
        #[cfg(target_os = "windows")]
        let ready = windows::is_ready(source);
        #[cfg(target_os = "macos")]
        let ready = descriptor(source).is_ok();
        json!({
            "profileId": source.profile_id, "viewId": source.view_id, "pid": source.pid,
            "session": source.session, "generation": 1, "targetId": source.target_id, "ready": ready,
        })
    }).collect();
    #[cfg(target_os = "macos")]
    let native: Value = std::fs::read(host.root.join("host.json")).ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or(Value::Null);
    #[cfg(target_os = "windows")]
    let native = windows::state(source);
    let current = source.as_ref().is_some_and(|source| native["sourcePid"] == source.pid
        && native["session"] == source.session && native["profile"] == source.profile_id);
    json!({"sources": sources, "activeId": host.active, "tabs": tabs,
        "keyboardSequence": if current { native["keyboardSequence"].clone() } else { Value::Null },
        "shortcut": if current { native["shortcut"].clone() } else { Value::Null },
        "shortcutSequence": if current { native["shortcutSequence"].clone() } else { Value::Null }})
}
pub(super) async fn action(binding: &ViewBinding, action: &str, target_id: Option<&str>, url: Option<&str>) -> Result<()> {
    let profile_id = binding.profile_id.as_str();
    let source = {
        let mut guard = host().lock().await;
        let host = guard.as_mut().context("native workspace is not running")?;
        let source = host.sources.get(profile_id).context("profile has no native view")?.clone();
        ensure!(source.matches(binding), "closed or stale native view session");
        if action == "activateProfile" { return host.select(profile_id); }
        source
    };
    let _command = source.commands.lock().await;
    // Another command may have changed the selected tab while this one queued.
    let source = {
        let guard = host().lock().await;
        guard.as_ref().and_then(|host| host.sources.get(profile_id))
            .filter(|source| source.matches(binding)).context("closed or stale native view session")?.clone()
    };
    descriptor(&source)?;
    let target = target_id.or(source.target_id.as_deref()).context("no active browser tab")?;
    let pages = targets(&source).await?;
    ensure!(pages.iter().any(|value| value["id"] == target), "tab closed or belongs to another profile");
    match action {
        "activateTab" | "closeTab" => {
            let operation = if action == "activateTab" { "activate" } else { "close" };
            client()?.get(format!("http://127.0.0.1:{}/json/{operation}/{target}", source.port))
                .send().await?.error_for_status()?;
            let next = if action == "activateTab" { Some(target.into()) }
                else { next_tab_after_close(&pages, target) };
            if next.is_none() {
                // Closing the final page ends this profile instead of selecting
                // an expired compositor or reporting a spurious CDP error.
                {
                    let mut guard = host().lock().await;
                    if let Some(host) = guard.as_mut() {
                        if host.sources.get(profile_id).is_some_and(|source| source.matches(binding)) {
                            host.sources.remove(profile_id);
                            if host.active.as_deref() == Some(profile_id) { host.detach()?; }
                        }
                    }
                }
                crate::process::Tracker::shared().kill(profile_id).await?;
                return Ok(());
            }
            if action == "closeTab" {
                client()?.get(format!("http://127.0.0.1:{}/json/activate/{}", source.port, next.as_deref().unwrap()))
                    .send().await?.error_for_status()?;
            }
            commit_target(binding, next).await?;
        }
        "newTab" => {
            let url = browser_url(url.unwrap_or("https://www.google.com/"))?;
            if url.scheme() == "chrome" {
                if let Some(existing) = pages.iter().find(|page| page["url"].as_str().is_some_and(|existing|
                    same_tool_page(&url, existing))) {
                    let id = existing["id"].as_str().context("browser page has no target id")?;
                    if existing["url"].as_str() != Some(url.as_str()) {
                        page_command(&source, id, "Page.navigate", json!({"url":url.as_str()})).await?;
                    }
                    client()?.get(format!("http://127.0.0.1:{}/json/activate/{id}", source.port))
                        .send().await?.error_for_status()?;
                    return commit_target(binding, Some(id.into())).await;
                }
            }
            // Use Chrome's tab API with an explicit existing window, keeping
            // creation on the same tab strip as page-created tabs and popups.
            let marker = format!("about:blank#{}", uuid::Uuid::new_v4());
            let inventory = browser_command(&source, "Extensions.getExtensions", json!({})).await?;
            extension_tools(&source, target, &inventory, "newTab", Some(&marker)).await?;
            let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
            let created = loop {
                if let Some(page) = targets(&source).await?.iter().find(|page| page["url"] == marker) {
                    break page["id"].as_str().context("new tab has no target id")?.to_owned();
                }
                ensure!(tokio::time::Instant::now() < deadline, "new browser tab did not become ready");
                tokio::time::sleep(Duration::from_millis(25)).await;
            };
            let navigation = page_command(&source, &created, "Page.navigate", json!({"url":url.as_str()})).await?;
            ensure!(navigation.get("errorText").is_none(), "navigation failed: {}", navigation["errorText"]);
            client()?.get(format!("http://127.0.0.1:{}/json/activate/{created}", source.port))
                .send().await?.error_for_status()?;
            commit_target(binding, Some(created)).await?;
        }
        "navigate" => {
            let url = url.context("missing navigation URL")?;
            let parsed = browser_url(url)?;
            let result = page_command(&source, target, "Page.navigate", json!({"url": parsed.as_str()})).await?;
            ensure!(result.get("errorText").is_none(), "navigation failed: {}", result["errorText"]);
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

async fn commit_target(binding: &ViewBinding, target: Option<String>) -> Result<()> {
    let mut guard = host().lock().await;
    let host = guard.as_mut().context("native workspace is not running")?;
    let source = host.sources.get_mut(&binding.profile_id).filter(|source| source.matches(binding))
        .context("closed or stale native view session")?;
    source.target_id = target;
    // A delayed tab/tool operation must never steal another account's focus.
    if host.active.as_deref() == Some(&binding.profile_id) { host.select(&binding.profile_id)?; }
    Ok(())
}

#[cfg(test)]
mod command_tests {
    use super::*;
    use std::sync::{Arc, atomic::AtomicUsize};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    async fn fixture(rejections: usize, message: &'static str) -> (Source, Arc<AtomicUsize>, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let attempts = Arc::new(AtomicUsize::new(0));
        let calls = attempts.clone();
        let server = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let calls = calls.clone();
                tokio::spawn(async move {
                    let mut header = [0; 1024];
                    let length = stream.peek(&mut header).await.unwrap();
                    if header[..length].starts_with(b"GET /json/list ") {
                        let _ = stream.read(&mut header).await.unwrap();
                        let body = json!([{"id":"page","type":"page","webSocketDebuggerUrl":
                            format!("ws://127.0.0.1:{port}/devtools/page/page")}]).to_string();
                        let response = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                        stream.write_all(response.as_bytes()).await.unwrap();
                    } else {
                        let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
                        let request = socket.next().await.unwrap().unwrap();
                        let request: Value = serde_json::from_str(request.to_text().unwrap()).unwrap();
                        assert_eq!(request["method"], "Page.reload");
                        assert_eq!(request["params"], json!({"ignoreCache":true}));
                        let attempt = calls.fetch_add(1, Ordering::SeqCst);
                        let response = if attempt < rejections {
                            json!({"id":request["id"],"error":{"code":-32000,"message":message}})
                        } else {
                            json!({"id":request["id"],"result":{"accepted":true}})
                        };
                        socket.send(tokio_tungstenite::tungstenite::Message::Text(response.to_string())).await.unwrap();
                    }
                });
            }
        });
        let source = Source { profile_id: "fixture".into(), view_id: "view".into(), session: "session".into(),
            snapshot: PathBuf::new(), pid: 1, port, target_id: Some("page".into()), popup_target: None,
            tab_order: Default::default(), tabs: Default::default(), pending_tab_selection: Default::default(), commands: Default::default() };
        (source, attempts, server)
    }

    #[tokio::test]
    async fn navigation_attachment_rejection_retries_the_same_command_until_ready() {
        let (source, attempts, server) = fixture(2, "Not attached to an active page").await;
        let result = page_command(&source, "page", "Page.reload", json!({"ignoreCache":true})).await;
        server.abort();
        assert_eq!(result.unwrap()["accepted"], true);
        assert_eq!(attempts.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn executed_or_unrelated_command_errors_are_never_repeated() {
        let (source, attempts, server) = fixture(usize::MAX, "Execution context was destroyed.").await;
        let result = page_command(&source, "page", "Page.reload", json!({"ignoreCache":true})).await;
        server.abort();
        assert!(result.unwrap_err().to_string().contains("Execution context was destroyed."));
        assert_eq!(attempts.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn attachment_retries_end_with_the_original_error_within_a_bounded_wait() {
        let (source, attempts, server) = fixture(usize::MAX, "Not attached to an active page").await;
        let result = tokio::time::timeout(Duration::from_secs(3),
            page_command(&source, "page", "Page.reload", json!({"ignoreCache":true}))).await;
        server.abort();
        assert!(result.unwrap().unwrap_err().to_string().contains("Not attached to an active page"));
        assert!(attempts.load(Ordering::SeqCst) > 1);
    }
}

#[cfg(test)]
mod whatsapp_restore_tests {
    use super::*;

    async fn whatsapp_restore_fixture(mode: &'static str) -> (Source, tokio::task::JoinHandle<()>, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let calls = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let recorded = calls.clone();
        let started = tokio::time::Instant::now();
        let server = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { break; };
                let calls = recorded.clone();
                tokio::spawn(async move {
                    let mut prefix = [0u8; 1024];
                    let count = socket.peek(&mut prefix).await.unwrap();
                    let request = String::from_utf8_lossy(&prefix[..count]);
                    if request.starts_with("GET /json/list ") {
                        let mut buffer = [0u8; 4096];
                        let _ = socket.read(&mut buffer).await;
                        let ids = if mode == "empty" || (mode == "delayed" && started.elapsed() < Duration::from_millis(100)) { vec![] }
                            else if matches!(mode, "mixed" | "hung-first") { vec!["signed-out", "signed-in"] }
                            else if mode == "signed-out" { vec!["signed-out"] }
                            else { vec!["signed-in"] };
                        let pages: Vec<_> = ids.iter().map(|id| json!({"id":id,"type":"page",
                            "url":if mode == "non-whatsapp" {"https://web.whatsapp.com.evil.example/"} else {"https://web.whatsapp.com/"},
                            "webSocketDebuggerUrl":format!("ws://127.0.0.1:{port}/devtools/page/{id}")})).collect();
                        let body = serde_json::to_string(&pages).unwrap();
                        let response = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                        socket.write_all(response.as_bytes()).await.unwrap();
                    } else {
                        let signed_out = request.contains("/signed-out ");
                        let mut ws = tokio_tungstenite::accept_async(socket).await.unwrap();
                        while let Some(Ok(message)) = ws.next().await {
                            if !message.is_text() { continue; }
                            let command: Value = serde_json::from_str(message.to_text().unwrap()).unwrap();
                            let method = command["method"].as_str().unwrap();
                            let active = {
                                let mut methods = calls.lock().unwrap();
                                methods.push(method.into());
                                mode != "background" || methods.iter().any(|m| m == "Page.bringToFront")
                            };
                            if mode == "hung-first" && signed_out && method == "Runtime.evaluate" { continue; }
                            let result = if method == "Runtime.evaluate" { json!({"result":{"value":{
                                "url":if mode == "navigated-away" {"https://example.com/"} else {"https://web.whatsapp.com/"},
                                "login":if signed_out {"loggedOut"} else if mode == "pending" && started.elapsed() < Duration::from_millis(300) {"unsupported"} else if active {"loggedIn"} else {"unsupported"}
                            }}}) } else { json!({}) };
                            let response = if (mode == "probe-error" && method == "Runtime.evaluate")
                                || (mode == "no-lifecycle" && method == "Page.setWebLifecycleState") {
                                json!({"id":command["id"],"error":{"code":-32601,"message":"Command not available"}})
                            } else { json!({"id":command["id"],"result":result}) };
                            if ws.send(tokio_tungstenite::tungstenite::Message::Text(response.to_string())).await.is_err() { break; }
                        }
                    }
                });
            }
        });
        (Source { profile_id: "restore-test".into(), view_id: "view".into(), session: "session".into(),
            snapshot: PathBuf::new(), pid: 1, port, target_id: None, popup_target: None,
            tab_order: Default::default(), tabs: Default::default(), pending_tab_selection: Default::default(), commands: Default::default() }, server, calls)
    }

    #[tokio::test]
    async fn whatsapp_restore_checks_other_tabs_after_a_signed_out_tab() {
        let (source, server, _) = whatsapp_restore_fixture("mixed").await;
        let result = restored_whatsapp_target(&source).await;
        server.abort();
        assert_eq!(result.unwrap().as_deref(), Some("signed-in"));
    }

    #[tokio::test]
    async fn whatsapp_restore_waits_for_late_session_targets() {
        let (source, server, _) = whatsapp_restore_fixture("delayed").await;
        let result = restored_whatsapp_target(&source).await;
        server.abort();
        assert_eq!(result.unwrap().as_deref(), Some("signed-in"));
    }

    #[tokio::test]
    async fn whatsapp_restore_wakes_background_pages_before_login_inspection() {
        let (source, server, calls) = whatsapp_restore_fixture("background").await;
        let result = restored_whatsapp_target(&source).await;
        server.abort();
        assert_eq!(result.unwrap().as_deref(), Some("signed-in"));
        let calls = calls.lock().unwrap();
        assert!(calls.iter().position(|m| m == "Page.bringToFront").unwrap()
            < calls.iter().position(|m| m == "Runtime.evaluate").unwrap());
    }

    #[tokio::test]
    async fn whatsapp_restore_preserves_the_chooser_for_fresh_or_signed_out_profiles() {
        for mode in ["empty", "signed-out", "non-whatsapp"] {
            let (source, server, calls) = whatsapp_restore_fixture(mode).await;
            let result = restored_whatsapp_target(&source).await;
            server.abort();
            assert_eq!(result.unwrap(), None, "{mode}");
            if mode != "signed-out" { assert!(calls.lock().unwrap().is_empty()); }
        }
    }

    #[tokio::test]
    async fn whatsapp_restore_retries_loading_without_repeated_foreground_changes() {
        let (source, server, calls) = whatsapp_restore_fixture("pending").await;
        let result = restored_whatsapp_target(&source).await;
        server.abort();
        assert_eq!(result.unwrap().as_deref(), Some("signed-in"));
        let calls = calls.lock().unwrap();
        assert_eq!(calls.iter().filter(|m| *m == "Page.bringToFront").count(), 1);
        assert!(calls.iter().filter(|m| *m == "Runtime.evaluate").count() > 1);
    }

    #[tokio::test]
    async fn whatsapp_restore_checks_other_tabs_after_an_unresponsive_renderer() {
        let (source, server, _) = whatsapp_restore_fixture("hung-first").await;
        let result = tokio::time::timeout(Duration::from_secs(5), restored_whatsapp_target(&source)).await;
        server.abort();
        assert_eq!(result.unwrap().unwrap().as_deref(), Some("signed-in"));
    }

    #[tokio::test]
    async fn whatsapp_restore_tolerates_unavailable_lifecycle_commands() {
        let (source, server, _) = whatsapp_restore_fixture("no-lifecycle").await;
        let result = restored_whatsapp_target(&source).await;
        server.abort();
        assert_eq!(result.unwrap().as_deref(), Some("signed-in"));
    }

    #[tokio::test]
    async fn whatsapp_restore_bounds_probe_errors_and_rejects_navigated_pages() {
        for mode in ["probe-error", "navigated-away"] {
            let (source, server, _) = whatsapp_restore_fixture(mode).await;
            let result = tokio::time::timeout(Duration::from_secs(2),
                restored_whatsapp_target_with_budget(&source, Duration::from_millis(200))).await;
            server.abort();
            assert_eq!(result.unwrap(), None, "{mode}");
        }
    }

    #[test]
    fn whatsapp_restore_requires_authenticated_state_on_the_exact_site() {
        assert!(is_logged_in_whatsapp(&json!({
            "url": "https://web.whatsapp.com/", "login": "loggedIn",
        })));
        assert!(!is_logged_in_whatsapp(&json!({
            "url": "https://web.whatsapp.com/", "login": "loggedOut",
        })));
        assert!(!is_logged_in_whatsapp(&json!({
            "url": "https://web.whatsapp.com.evil.example/", "login": "loggedIn",
        })));
        assert!(!is_logged_in_whatsapp(&json!({
            "url": "https://example.com/", "login": "loggedIn",
        })));
    }

}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn browser_addresses_allow_real_tools_and_reject_command_schemes() {
        for value in ["chrome://settings/privacy", "chrome://extensions/", "chrome://bookmarks/",
            "chrome://history/", "chrome://downloads/", "about:blank", "https://example.test/",
            "chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html"] {
            browser_url(value).unwrap();
        }
        for value in ["chrome://crash", "javascript:alert(1)", "file:///etc/passwd", "about:crash",
            "chrome-extension://invalid/options.html", "chrome://user@settings/"] {
            assert!(browser_url(value).is_err(), "{value}");
        }
    }

    #[test]
    fn browser_tool_pages_reuse_canonical_routes_and_changed_queries() {
        assert!(same_tool_page(&browser_url("chrome://password-manager/").unwrap(),
            "chrome://password-manager/passwords"));
        assert!(same_tool_page(&browser_url("chrome://extensions/?id=one").unwrap(),
            "chrome://extensions/?id=two"));
        assert!(!same_tool_page(&browser_url("chrome://settings/").unwrap(), "chrome://extensions/"));
        assert!(!same_tool_page(&browser_url("https://example.test/").unwrap(), "https://example.test/"));
        assert!(!same_tool_page(&browser_url("chrome://settings/").unwrap(), "not a URL"));
    }

    #[tokio::test]
    async fn startup_errors_keep_the_window_allocation_cause_and_reject_extra_windows() {
        let directory = std::env::temp_dir().join(format!("native-startup-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let source = Source { profile_id: "restored".into(), view_id: "view".into(),
            session: "session".into(), snapshot: directory.join("source.json"),
            pid: 42, port: 1, target_id: None, popup_target: None, tab_order: Default::default(),
            tabs: Default::default(), pending_tab_selection: Default::default(), commands: Default::default() };
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap()
            .as_secs_f64() * 1000.0;
        let mut snapshot = json!({
            "pid": 42, "profile": "restored", "session": "session", "generation": 1,
            "contextId": 100, "timestamp": now, "currentSourceWindowId": 123,
            "nativeWindows": [{"id": -1, "hasWebContent": true}],
        });
        atomic(&source.snapshot, &snapshot).unwrap();
        let error = wait_for_descriptor(&source, Duration::ZERO).await.unwrap_err();
        let message = launch_failure(error).to_string();
        assert!(message.contains("该档案已停止"));
        assert!(message.contains("native view creation timed out"));
        assert!(message.contains("native browser unexpectedly created a main window"));
        snapshot["currentSourceWindowId"] = json!(-1);
        atomic(&source.snapshot, &snapshot).unwrap();
        wait_for_descriptor(&source, Duration::ZERO).await.unwrap();
        snapshot["nativeWindows"] = json!([{"id": 99, "hasWebContent": true}]);
        atomic(&source.snapshot, &snapshot).unwrap();
        assert!(descriptor(&source).unwrap_err().to_string().contains("additional web window"));
        snapshot["nativeWindows"] = json!([{"id": 99, "hasWebContent": false}]);
        atomic(&source.snapshot, &snapshot).unwrap();
        descriptor(&source).unwrap();
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn visible_tab_selection_never_guesses_from_target_order_or_multiple_windows() {
        assert_eq!(unique_visible_target(vec![("old".into(), false), ("popup".into(), true)]),
            Some("popup".into()));
        assert_eq!(unique_visible_target(vec![("popup".into(), true), ("old".into(), false)]),
            Some("popup".into()));
        assert_eq!(unique_visible_target(vec![("a".into(), true), ("b".into(), true)]), None);
        assert_eq!(unique_visible_target(vec![("a".into(), false)]), None);
        assert_eq!(unique_visible_target(vec![]), None);
    }

    #[test]
    fn stable_tab_lists_do_not_repeat_visibility_round_trips() {
        let current = vec![json!({"id":"tab-a"}), json!({"id":"tab-b"})];
        assert!(!page_ids_changed(&["tab-a".into(), "tab-b".into()], &current));
        assert!(page_ids_changed(&["tab-a".into()], &current));
        assert!(page_ids_changed(&[], &current));
    }

    fn tab_selection_fixture() -> Source {
        let source = Source { profile_id: "a".into(), view_id: "view-a".into(), session: "session-a".into(),
            snapshot: PathBuf::new(), pid: 1, port: 1, target_id: Some("chat".into()), popup_target: None,
            tab_order: Default::default(), tabs: Default::default(),
            pending_tab_selection: Default::default(), commands: Default::default() };
        *source.tabs.lock().unwrap() = vec![json!({"id":"chat"})];
        source
    }

    #[test]
    fn background_target_queries_do_not_consume_new_map_tab_detection() {
        let source = tab_selection_fixture();
        let pages = vec![json!({"id":"chat"}), json!({"id":"map"})];
        // A page probe or a command can observe the new map before the UI poll.
        source.clone().order_tabs(pages.clone());
        assert!(!page_ids_changed(&source.tab_order.lock().unwrap(), &pages));
        assert!(source.needs_visible_target(&pages));
        assert!(source.clone().pending_tab_selection.load(Ordering::Acquire));
    }

    #[test]
    fn popup_consolidation_retries_after_an_ambiguous_visibility_poll() {
        let source = tab_selection_fixture();
        let pages = vec![json!({"id":"chat"}), json!({"id":"map"})];
        assert!(source.needs_visible_target(&pages));
        assert_eq!(unique_visible_target(vec![("chat".into(), true), ("map".into(), true)]), None);
        // Publishing the tab strip must not consume the unresolved selection.
        *source.tabs.lock().unwrap() = pages.clone();
        assert!(source.needs_visible_target(&pages));
        assert_eq!(unique_visible_target(vec![("chat".into(), false), ("map".into(), true)]),
            Some("map".into()));
        source.pending_tab_selection.store(false, Ordering::Release);
        assert!(!source.needs_visible_target(&pages));
    }

    #[test]
    fn background_tabs_keep_the_chat_selected_and_stable_polls_stay_idle() {
        let source = tab_selection_fixture();
        let pages = vec![json!({"id":"chat"}), json!({"id":"background-map"})];
        assert!(source.needs_visible_target(&pages));
        assert_eq!(unique_visible_target(vec![("chat".into(), true), ("background-map".into(), false)]),
            Some("chat".into()));
        *source.tabs.lock().unwrap() = pages.clone();
        source.pending_tab_selection.store(false, Ordering::Release);
        assert!(!source.needs_visible_target(&pages));
        // Closing the selected page still requires resolving the surviving tab.
        assert!(source.needs_visible_target(&pages[1..]));
    }

    #[test]
    fn view_commands_reject_previous_sessions_and_other_profiles() {
        let source = Source { profile_id: "a".into(), view_id: "view-a".into(), session: "session-a".into(),
            snapshot: PathBuf::new(), pid: 1, port: 1, target_id: None, popup_target: None, tab_order: Default::default(),
            tabs: Default::default(), pending_tab_selection: Default::default(), commands: Default::default() };
        let binding = |profile: &str, view: &str, session: &str| ViewBinding {
            profile_id: profile.into(), view_id: view.into(), session: session.into(),
        };
        assert!(source.matches(&binding("a", "view-a", "session-a")));
        assert!(!source.matches(&binding("b", "view-a", "session-a")));
        assert!(!source.matches(&binding("a", "view-old", "session-a")));
        assert!(!source.matches(&binding("a", "view-a", "session-old")));
    }

    #[test]
    fn tab_positions_survive_activation_polling_and_metadata_changes() {
        let source = Source { profile_id: "a".into(), view_id: "view-a".into(), session: "session-a".into(),
            snapshot: PathBuf::new(), pid: 1, port: 1, target_id: None, popup_target: None, tab_order: Default::default(),
            tabs: Default::default(), pending_tab_selection: Default::default(), commands: Default::default() };
        let pages = |ids: &[&str]| ids.iter().map(|id| json!({"id":id,"title":id})).collect();
        let ids = |pages: Vec<Value>| pages.iter().map(|page| page["id"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
        assert_eq!(ids(source.order_tabs(pages(&["a", "b", "c"]))), ["a", "b", "c"]);
        assert_eq!(ids(source.clone().order_tabs(pages(&["c", "a", "b"]))), ["a", "b", "c"]);
        let renamed = source.order_tabs(vec![json!({"id":"b","title":"new title"}), json!({"id":"c"}), json!({"id":"a"})]);
        assert_eq!(renamed[1]["title"], "new title");
        assert_eq!(ids(source.order_tabs(pages(&["d", "c", "b", "a"]))), ["a", "b", "c", "d"]);
        assert_eq!(ids(source.order_tabs(pages(&["d", "c", "a"]))), ["a", "c", "d"]);
        assert_eq!(ids(source.order_tabs(vec![])), Vec::<String>::new());
        assert_eq!(ids(source.order_tabs(pages(&["new"]))), ["new"]);
        let separate = Source { tab_order: Default::default(), ..source };
        assert_eq!(ids(separate.order_tabs(pages(&["x", "y"]))), ["x", "y"]);
    }

    #[test]
    fn closing_a_tab_selects_its_right_neighbor_then_left_neighbor() {
        let pages = vec![json!({"id":"a"}), json!({"id":"b"}), json!({"id":"c"})];
        assert_eq!(next_tab_after_close(&pages, "b").as_deref(), Some("c"));
        assert_eq!(next_tab_after_close(&pages, "c").as_deref(), Some("b"));
        assert_eq!(next_tab_after_close(&pages[..1], "a"), None);
        assert_eq!(next_tab_after_close(&pages, "missing"), None);
    }
}
