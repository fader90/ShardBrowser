// Windows portable builds must release their own process tree on real quit.
// Hiding to the tray is intentionally not a quit. No user-data cleanup belongs
// here: replacing the program must leave profiles/cookies/settings untouched.

use anyhow::{Context, Result};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::OnceLock;
use windows_sys::Win32::Foundation::CloseHandle;
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::GetCurrentProcess;

/// Keep this handle open until Windows tears down the launcher itself. Child
/// processes inherit job membership, not the handle, including WebView2 and
/// Chromium descendants. Only this launcher's tree belongs to this unnamed job.
pub fn install_child_job() -> Result<()> {
    static JOB: OnceLock<usize> = OnceLock::new();
    if JOB.get().is_some() { return Ok(()); }
    // SAFETY: null attributes/name create a non-inheritable unnamed job. The
    // initialized limit structure remains valid throughout SetInformation.
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() { return Err(std::io::Error::last_os_error()).context("create child job"); }
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(job, JobObjectExtendedLimitInformation,
            &limits as *const _ as *const _, std::mem::size_of_val(&limits) as u32) == 0
            || AssignProcessToJobObject(job, GetCurrentProcess()) == 0
        {
            let error = std::io::Error::last_os_error();
            CloseHandle(job);
            return Err(error).context("contain launcher child processes");
        }
        // Do not close this handle early: the launcher is a job member too.
        let _ = JOB.set(job as usize);
    }
    Ok(())
}

pub fn handle_exit_request(app: &tauri::AppHandle, event: tauri::RunEvent) {
    static EXIT_STAGE: AtomicU8 = AtomicU8::new(0);
    let tauri::RunEvent::ExitRequested { api, code, .. } = event else { return; };
    // The second request is issued only after the asynchronous graceful drain.
    if EXIT_STAGE.load(Ordering::Acquire) == 2 { return; }
    api.prevent_exit();
    if EXIT_STAGE.compare_exchange(0, 1, Ordering::AcqRel, Ordering::Acquire).is_err() { return; }
    crate::process::Tracker::shared().begin_shutdown();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = crate::process::Tracker::shared().shutdown().await {
            eprintln!("[launcher] {error:#}");
        }
        EXIT_STAGE.store(2, Ordering::Release);
        app.exit(code.unwrap_or(0));
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

    #[test]
    fn job_child_fixture() {
        if std::env::var_os("NIUNIU_JOB_CHILD_FIXTURE").is_some() {
            std::thread::sleep(Duration::from_secs(30));
        }
    }

    #[test]
    fn job_parent_fixture() {
        let Some(root) = std::env::var_os("NIUNIU_JOB_PARENT_FIXTURE") else { return; };
        let root = std::path::PathBuf::from(root);
        install_child_job().unwrap();
        let child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "windows_lifecycle::tests::job_child_fixture"])
            .env_remove("NIUNIU_JOB_PARENT_FIXTURE")
            .env("NIUNIU_JOB_CHILD_FIXTURE", "1")
            .current_dir(&root)
            .stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        std::fs::write(root.join("child.pid"), child.id().to_string()).unwrap();
        // Hold the process until the outer test has opened the child handle.
        let started = Instant::now();
        while !root.join("exit-now").exists() {
            assert!(started.elapsed() < Duration::from_secs(10));
            std::thread::sleep(Duration::from_millis(20));
        }
        std::process::exit(0); // no explicit child kill: exercise job teardown
    }

    #[test]
    fn portable_quit_releases_descendants_and_directory_without_deleting_data() {
        let root = std::env::temp_dir().join(format!("niuniu-portable-job-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("Cookies"), b"keep-cookie-data").unwrap();
        let mut parent = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "windows_lifecycle::tests::job_parent_fixture"])
            .env("NIUNIU_JOB_PARENT_FIXTURE", &root)
            .stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        let started = Instant::now();
        while !root.join("child.pid").exists() {
            assert!(started.elapsed() < Duration::from_secs(10));
            std::thread::sleep(Duration::from_millis(20));
        }
        let pid: u32 = std::fs::read_to_string(root.join("child.pid")).unwrap().parse().unwrap();
        // SAFETY: acquire a wait-only handle to the fixture's known child.
        let child = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        assert!(!child.is_null());
        std::fs::write(root.join("exit-now"), b"exit").unwrap();
        assert!(parent.wait().unwrap().success());
        let wait = unsafe { WaitForSingleObject(child, 5000) };
        unsafe { CloseHandle(child); }
        assert_eq!(wait, 0, "descendant outlived the launcher job");
        let moved = root.with_extension("released");
        std::fs::rename(&root, &moved).unwrap();
        assert_eq!(std::fs::read(moved.join("Cookies")).unwrap(), b"keep-cookie-data");
        println!("PASS: Windows descendant exited, portable directory renamed, cookie bytes retained");
    }
}
