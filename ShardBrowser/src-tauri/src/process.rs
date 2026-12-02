// Tracker for launched ShardX child processes; keyed by profile_id.

use anyhow::{ensure, Result};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::Instant;
use tokio::sync::oneshot;
use tokio::process::Child;

pub struct Tracker {
    inner: Mutex<HashMap<String, ChildEntry>>,
    pending: Mutex<PendingOperations>,
}

#[derive(Default)]
struct PendingOperations {
    profiles: HashSet<String>,
    exclusive: bool,
    shutting_down: bool,
}

/// Holds a profile across asynchronous launch preparation or destructive file
/// operations. Dropping an unsuccessful operation always releases the slot.
pub struct ProfileGuard<'a> {
    tracker: &'a Tracker,
    profile_id: String,
}
impl ProfileGuard<'_> {
    pub fn profile_id(&self) -> &str { &self.profile_id }
}
impl Drop for ProfileGuard<'_> {
    fn drop(&mut self) {
        self.tracker
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .profiles
            .remove(&self.profile_id);
    }
}

pub struct ExclusiveGuard<'a> {
    tracker: &'a Tracker,
}
impl Drop for ExclusiveGuard<'_> {
    fn drop(&mut self) {
        self.tracker
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .exclusive = false;
    }
}

struct ChildEntry {
    pid: u32,
    killer: tokio::sync::mpsc::Sender<()>,
    notification_session: Option<crate::browser_notifications::Session>,
    unread_count: u32,
    /// Set once DevToolsActivePort is read; None for UI launches.
    cdp: Option<CdpInfo>,
    proxy_shutdown: Option<oneshot::Sender<()>>,
    /// Process start; serialised as elapsed ms in RunningProfile.
    started_at: Instant,
}

/// CDP endpoint for an API-launched profile.
#[derive(Debug, Clone, serde::Serialize)]
pub struct CdpInfo {
    pub port: u16,
    pub http_url: String,
    /// ws://127.0.0.1:<port>/devtools/browser/<id> for Puppeteer/Playwright.
    pub web_socket_debugger_url: String,
}

impl Tracker {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(HashMap::new()),
            pending: Mutex::new(PendingOperations::default()),
        }
    }

    pub fn reserve(&self, profile_id: &str) -> Result<ProfileGuard<'_>> {
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        ensure!(!pending.shutting_down, "软件正在退出 / Launcher is shutting down");
        ensure!(!pending.exclusive && !pending.profiles.contains(profile_id) && !self.is_running(profile_id),
            "配置正在运行或处理中，请停止或等待后重试 / Profile is running or busy: {profile_id}");
        pending.profiles.insert(profile_id.into());
        Ok(ProfileGuard { tracker: self, profile_id: profile_id.into() })
    }

    pub fn reserve_exclusive(&self) -> Result<ExclusiveGuard<'_>> {
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        ensure!(!pending.shutting_down, "软件正在退出 / Launcher is shutting down");
        let has_running = !self.inner.lock().unwrap_or_else(|e| e.into_inner()).is_empty();
        ensure!(
            !pending.exclusive && pending.profiles.is_empty() && !has_running,
            "关闭所有运行中的配置后再进行工作区操作 / Close all running profiles before a workspace operation"
        );
        pending.exclusive = true;
        Ok(ExclusiveGuard { tracker: self })
    }

    pub fn is_busy(&self, profile_id: &str) -> bool {
        let pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        pending.exclusive || pending.profiles.contains(profile_id)
            || self.is_running(profile_id)
    }

    pub fn has_active(&self) -> bool {
        let pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        pending.exclusive
            || !pending.profiles.is_empty()
            || !self.inner.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
    }

    pub fn is_shutting_down(&self) -> bool {
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).shutting_down
    }

    pub fn begin_shutdown(&self) {
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).shutting_down = true;
    }

    /// Reject new launches, stop only this launcher's tracked children, and
    /// let their monitors flush profiles and stop proxy relays before exit.
    /// No profile/data directory is removed by application shutdown.
    pub async fn shutdown(&self) -> Result<()> {
        self.begin_shutdown();
        tokio::time::timeout(std::time::Duration::from_secs(12), async {
            loop {
                {
                    let entries = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                    for entry in entries.values() { let _ = entry.killer.try_send(()); }
                }
                if !self.has_active() { break; }
                tokio::time::sleep(std::time::Duration::from_millis(25)).await;
            }
        }).await.map_err(|_| anyhow::anyhow!("Browser shutdown timed out; Windows child job will close remaining processes"))
    }

    /// Take a spawned child + monitor it; entry removed on exit/kill.
    pub fn track(
        self: &'static Self,
        profile_id: String,
        mut child: Child,
        temporary: bool,
        proxy_shutdown: Option<oneshot::Sender<()>>,
        notification_session: Option<crate::browser_notifications::Session>,
    ) -> u32 {
        let pid = child.id().unwrap_or(0);
        let (tx, mut rx) = tokio::sync::mpsc::channel::<()>(1);

        {
            let mut g = self.inner.lock().unwrap();
            let previous = g.insert(
                profile_id.clone(),
                ChildEntry {
                    pid,
                    killer: tx,
                    notification_session,
                    unread_count: 0,
                    cdp: None,
                    proxy_shutdown,
                    started_at: Instant::now(),
                },
            );
            // Replacing the entry drops the old killer and orphans that browser.
            // `launch` refuses a second launch up front; this is the backstop.
            if let Some(prev) = previous {
                eprintln!(
                    "[tracker] {profile_id} was already tracked as pid {}; stopping it",
                    prev.pid
                );
                let _ = prev.killer.try_send(());
                if let Some(shutdown) = prev.proxy_shutdown { let _ = shutdown.send(()); }
            }
        }

        // Graceful shutdown (SIGTERM / taskkill WM_CLOSE) → 5s → hard kill.
        // Graceful path flushes session state so next launch skips the restore prompt.
        let started_at = Instant::now();
        tokio::spawn(async move {
            tokio::select! {
                _ = child.wait() => {}
                _ = rx.recv() => {
                    #[cfg(unix)]
                    {
                        if let Some(p) = child.id() {
                            // SAFETY: libc::kill on a child pid we own.
                            unsafe { libc::kill(p as libc::pid_t, libc::SIGTERM); }
                        }
                    }
                    #[cfg(windows)]
                    {
                        use std::os::windows::process::CommandExt;
                        if let Some(p) = child.id() {
                            // taskkill /PID without /F posts WM_CLOSE for clean shutdown.
                            // 0x08000000 = CREATE_NO_WINDOW — suppress the console flash.
                            let _ = std::process::Command::new("taskkill")
                                .args(["/PID", &p.to_string()])
                                .creation_flags(0x08000000)
                                .stdout(std::process::Stdio::null())
                                .stderr(std::process::Stdio::null())
                                .status();
                        }
                    }
                    let graceful = tokio::time::timeout(
                        std::time::Duration::from_secs(5),
                        child.wait(),
                    ).await;
                    if graceful.is_err() {
                        #[cfg(windows)]
                        if let Some(p) = child.id() {
                            use std::os::windows::process::CommandExt;
                            let _ = std::process::Command::new("taskkill")
                                .args(["/PID", &p.to_string(), "/T", "/F"])
                                .creation_flags(0x08000000)
                                .stdout(std::process::Stdio::null())
                                .stderr(std::process::Stdio::null())
                                .status();
                        }
                        let _ = child.kill().await;
                        let _ = child.wait().await;
                    }
                }
            }
            // A replaced monitor must never remove a newer process's entry or
            // delete its profile. Keep this entry busy until file cleanup ends.
            let owns_entry = self.inner.lock().map(|g| g.get(&profile_id).is_some_and(|entry| entry.pid == pid)).unwrap_or(false);
            if !owns_entry { return; }
            // Bump the persisted total runtime; non-temporary only (temp
            // profiles get deleted next line so their counter is moot).
            if !temporary {
                let elapsed_ms = started_at.elapsed().as_millis() as u64;
                if let Err(e) = crate::profile::add_runtime(&profile_id, elapsed_ms) {
                    eprintln!("[launcher] add_runtime({profile_id}) failed: {e}");
                }
            }
            // Tear down temporary profile (config + udd) on close.
            if temporary && !self.is_shutting_down() {
                match crate::profile::delete(&profile_id) {
                    Ok(()) => {
                        eprintln!("[launcher] temporary profile {profile_id} deleted on close")
                    }
                    Err(e) => {
                        eprintln!("[launcher] temporary profile {profile_id} cleanup failed: {e}")
                    }
                }
            }

            if let Ok(mut g) = self.inner.lock() {
                if g.get(&profile_id).is_some_and(|entry| entry.pid == pid) {
                    if let Some(entry) = g.remove(&profile_id) {
                        if let Some(shutdown) = entry.proxy_shutdown { let _ = shutdown.send(()); }
                    }
                }
            }
        });

        pid
    }

    /// Attach CDP to a tracked profile; no-op if the profile already exited.
    pub fn set_cdp(&self, profile_id: &str, cdp: CdpInfo) {
        if let Ok(mut g) = self.inner.lock() {
            if let Some(e) = g.get_mut(profile_id) {
                e.cdp = Some(cdp);
            }
        }
    }

    /// CDP endpoint when the profile was launched with remote debugging.
    /// Whether a child is live for this profile.
    pub fn is_running(&self, profile_id: &str) -> bool {
        self.inner
            .lock()
            .map(|g| g.contains_key(profile_id))
            .unwrap_or(false)
    }

    pub fn cdp(&self, profile_id: &str) -> Option<CdpInfo> {
        self.inner.lock().ok()?.get(profile_id)?.cdp.clone()
    }

    pub fn update_unread(
        &self,
        profile_id: &str,
        token: &str,
        unread: u32,
    ) -> Result<Option<(u32, u32)>, ()> {
        let mut g = self.inner.lock().map_err(|_| ())?;
        let entry = g.get_mut(profile_id).ok_or(())?;
        if entry.notification_session.as_ref().map(|session| session.token.as_str()) != Some(token) {
            return Err(());
        }
        let previous = entry.unread_count;
        if unread != previous {
            entry.notification_session.as_mut().ok_or(())?
                .publish(unread, unread > previous).map_err(|error| {
                    eprintln!("[launcher] browser notification delivery failed: {error:#}");
                })?;
        }
        entry.unread_count = unread;
        Ok(Some((entry.pid, previous)))
    }

    pub fn running(&self) -> Vec<RunningProfile> {
        let g = self.inner.lock().unwrap();
        g.iter()
            .map(|(id, e)| RunningProfile {
                profile_id: id.clone(),
                pid: e.pid,
                cdp: e.cdp.clone(),
                uptime_ms: e.started_at.elapsed().as_millis() as u64,
                upstream_proxy: e.proxy_shutdown.is_some(),
                unread_count: e.unread_count,
            })
            .collect()
    }

    pub fn notification_status(&self, profile_id: &str, token: &str) -> Result<serde_json::Value, ()> {
        let entries = self.inner.lock().map_err(|_| ())?;
        let entry = entries.get(profile_id).ok_or(())?;
        let session = entry.notification_session.as_ref().filter(|session| session.token == token).ok_or(())?;
        Ok(session.status(entry.pid, entry.unread_count))
    }

    pub async fn kill(&self, profile_id: &str) -> Result<bool> {
        let killer = {
            let g = self.inner.lock().unwrap();
            g.get(profile_id).map(|e| (e.pid, e.killer.clone()))
        };
        if let Some((pid, k)) = killer {
            let _ = k.try_send(());
            tokio::time::timeout(std::time::Duration::from_secs(8), async {
                loop {
                    let running = self.inner.lock().unwrap_or_else(|e| e.into_inner())
                        .get(profile_id).is_some_and(|entry| entry.pid == pid);
                    if !running { break; }
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }
            }).await.map_err(|_| anyhow::anyhow!("Browser is still flushing profile data; stop has not completed"))?;
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn shared() -> &'static Tracker {
        static INSTANCE: std::sync::OnceLock<Tracker> = std::sync::OnceLock::new();
        INSTANCE.get_or_init(Tracker::new)
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RunningProfile {
    pub profile_id: String,
    pub pid: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cdp: Option<CdpInfo>,
    /// Milliseconds since the engine was spawned; frontend formats as
    /// "1h 23m" / "12m 30s" / "45s".
    pub uptime_ms: u64,
    pub upstream_proxy: bool,
    /// Latest authenticated notification-bridge count for this live session.
    pub unread_count: u32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concurrent_preparation_allows_only_one_owner_and_releases_on_failure() {
        let tracker = Tracker::new();
        let barrier = std::sync::Barrier::new(8);
        let winners = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    let guard = tracker.reserve("same-profile").ok();
                    if guard.is_some() { winners.fetch_add(1, std::sync::atomic::Ordering::SeqCst); }
                    barrier.wait();
                    drop(guard);
                });
            }
        });
        assert_eq!(winners.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert!(!tracker.has_active());
        assert!(tracker.reserve("same-profile").is_ok());
    }

    #[test]
    fn exclusive_workspace_operation_blocks_profiles_until_released() {
        let tracker = Tracker::new();
        let exclusive = tracker.reserve_exclusive().unwrap();

        assert!(tracker.has_active());
        assert!(tracker.is_busy("profile"));
        assert!(tracker.reserve("profile").is_err());
        assert!(tracker.reserve_exclusive().is_err());

        drop(exclusive);
        assert!(!tracker.has_active());
        let profile = tracker.reserve("profile").unwrap();
        assert!(tracker.reserve_exclusive().is_err());
        drop(profile);
    }

    #[test]
    fn child_process_fixture() {
        if std::env::var_os("NIUNIU_PROCESS_TEST_CHILD").is_some() {
            std::thread::sleep(std::time::Duration::from_secs(30));
        }
    }

    #[tokio::test]
    async fn shutdown_preserves_data_fixture() {
        let Some(root) = std::env::var_os("NIUNIU_SHUTDOWN_DATA_FIXTURE") else { return; };
        let root = std::path::PathBuf::from(root);
        crate::store::set_data_root(Some(root.clone()));
        let tracker = Box::leak(Box::new(Tracker::new()));
        let mut relays = Vec::new();
        for temporary in [false, true] {
            let id = format!("shutdown-{temporary}");
            let mut profile = crate::profile::StoredProfile::default();
            profile.meta.id = id.clone();
            profile.meta.temporary = temporary;
            crate::profile::save_raw(&mut profile).unwrap();
            let udd = crate::store::user_data_root().unwrap().join(&id);
            std::fs::create_dir_all(&udd).unwrap();
            std::fs::write(udd.join("Cookies"), b"cookie-fixture-do-not-delete").unwrap();
            let child = tokio::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "process::tests::child_process_fixture"])
                .env("NIUNIU_PROCESS_TEST_CHILD", "1")
                .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
                .spawn().unwrap();
            let (relay, closed) = oneshot::channel();
            relays.push(closed);
            tracker.track(id, child, temporary, Some(relay), None);
        }
        tracker.shutdown().await.unwrap();
        for closed in relays { closed.await.unwrap(); }
        assert!(tracker.running().is_empty());
        assert!(tracker.reserve("new-launch").is_err());
        assert!(tracker.reserve_exclusive().is_err());
        for temporary in [false, true] {
            let id = format!("shutdown-{temporary}");
            let profile = crate::profile::load_raw(&id).unwrap();
            assert_eq!(profile.meta.temporary, temporary);
            assert_eq!(std::fs::read(root.join("user-data").join(id).join("Cookies")).unwrap(), b"cookie-fixture-do-not-delete");
        }
        println!("PASS: shutdown drained 2 children, 2 proxy signals; regular/temporary profiles and cookies retained");
    }

    #[tokio::test]
    async fn shutdown_blocks_new_work_and_waits_for_preparing_launches() {
        let tracker = Tracker::new();
        let guard = tracker.reserve("preparing").unwrap();
        let stopping = tracker.shutdown();
        tokio::pin!(stopping);
        assert!(tokio::time::timeout(std::time::Duration::from_millis(50), &mut stopping).await.is_err());
        assert!(tracker.is_shutting_down());
        assert!(tracker.reserve("another").is_err());
        assert!(tracker.reserve_exclusive().is_err());
        drop(guard);
        stopping.await.unwrap();
        tracker.shutdown().await.unwrap(); // repeated quit is harmless
    }

    #[tokio::test]
    async fn shutdown_retains_profile_and_cookie_files_in_an_isolated_process() {
        // The subprocess prevents the fixture data_root from affecting any
        // other tests or the operator's real profile directory.
        let root = std::env::temp_dir().join(format!("niuniu-shutdown-data-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let output = tokio::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "process::tests::shutdown_preserves_data_fixture", "--nocapture"])
            .env("NIUNIU_SHUTDOWN_DATA_FIXTURE", &root)
            .output().await.unwrap();
        assert!(output.status.success(), "{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(stdout.contains("PASS: shutdown drained 2 children"), "{stdout}");
        for temporary in [false, true] {
            let id = format!("shutdown-{temporary}");
            assert!(root.join("profiles").join(format!("{id}.json")).is_file());
            assert_eq!(std::fs::read(root.join("user-data").join(id).join("Cookies")).unwrap(), b"cookie-fixture-do-not-delete");
        }
        println!("{}", stdout.trim());
        // Leave this isolated data fixture intact as preservation evidence.
        println!("Preserved shutdown test data: {}", root.display());
    }

    #[tokio::test]
    async fn stopped_process_releases_its_own_tracker_and_proxy_relay() {
        let tracker = Box::leak(Box::new(Tracker::new()));
        let id = format!("process-test-{}", uuid::Uuid::new_v4());
        let child = tokio::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "process::tests::child_process_fixture"])
            .env("NIUNIU_PROCESS_TEST_CHILD", "1")
            .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
            .spawn().unwrap();
        let (relay, closed) = oneshot::channel();
        tracker.track(id.clone(), child, false, Some(relay), None);
        assert!(tracker.reserve(&id).is_err());
        tracker.kill(&id).await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(12), closed).await.unwrap().unwrap();
        assert!(!tracker.is_running(&id));
        assert!(tracker.reserve(&id).is_ok());
    }

    #[tokio::test]
    async fn unread_updates_require_the_live_profile_token_and_only_return_changes() {
        let tracker = Box::leak(Box::new(Tracker::new()));
        let id = format!("unread-test-{}", uuid::Uuid::new_v4());
        let token = uuid::Uuid::new_v4().to_string();
        let child = tokio::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "process::tests::child_process_fixture"])
            .env("NIUNIU_PROCESS_TEST_CHILD", "1")
            .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
            .spawn().unwrap();
        let root = std::env::temp_dir().join(&id);
        let session = crate::browser_notifications::Session::prepare(&root, token.clone()).unwrap();
        tracker.track(id.clone(), child, false, None, Some(session));

        assert_eq!(tracker.running()[0].unread_count, 0);
        assert!(tracker.update_unread(&id, "wrong-token", 3).is_err());
        assert_eq!(tracker.running()[0].unread_count, 0);
        assert_eq!(tracker.update_unread(&id, &token, 3).unwrap().map(|(_, old)| old), Some(0));
        let serialized = serde_json::to_value(tracker.running()).unwrap();
        assert_eq!(serialized[0]["profile_id"], id);
        assert_eq!(serialized[0]["unread_count"], 3);
        assert!(!serialized.to_string().contains(&token));
        assert_eq!(tracker.update_unread(&id, &token, 3).unwrap().map(|(_, old)| old), Some(3));
        assert_eq!(tracker.update_unread(&id, &token, 1).unwrap().map(|(_, old)| old), Some(3));
        assert_eq!(tracker.running()[0].unread_count, 1);
        assert!(tracker.update_unread(&id, &token, 10000).is_err());
        assert_eq!(tracker.running()[0].unread_count, 1);
        tracker.update_unread(&id, &token, 0).unwrap();
        assert_eq!(tracker.running()[0].unread_count, 0);
        tracker.update_unread(&id, &token, 9999).unwrap();
        assert_eq!(tracker.running()[0].unread_count, 9999);
        tracker.kill(&id).await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(12), async {
            while tracker.is_running(&id) { tokio::time::sleep(std::time::Duration::from_millis(50)).await; }
        }).await.unwrap();
        assert!(tracker.running().is_empty());
        assert!(tracker.update_unread(&id, &token, 7).is_err());
    }

    #[test]
    fn trash_rejects_a_profile_while_launch_is_preparing() {
        let id = format!("trash-test-{}", uuid::Uuid::new_v4());
        let _guard = Tracker::shared().reserve(&id).unwrap();
        let error = crate::trash::move_to_trash(&id).unwrap_err();
        assert!(error.to_string().contains("busy"), "Must reject before touching profile data: {error}");
    }
}
