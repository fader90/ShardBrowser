//! A per-launch state channel consumed inside the browser process. Native badge
//! APIs cannot be called on behalf of another application's Dock/taskbar tile.
use anyhow::{Context, Result};
use std::path::{Path, PathBuf};

pub struct Session {
    pub token: String,
    path: PathBuf,
    generation: u64,
    pub load_error: Option<String>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    library: PathBuf,
}

impl Session {
    pub fn prepare(user_data: &Path, token: String) -> Result<Self> {
        let root = user_data.join("ShardXBrowserNotifications");
        std::fs::create_dir_all(&root).context("create browser notification channel")?;
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        let library = {
            use sha2::{Digest, Sha256};
            #[cfg(target_os = "macos")]
            let bytes: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/BrowserUnread.dylib"));
            #[cfg(target_os = "windows")]
            let bytes: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/BrowserUnread.dll"));
            #[cfg(target_os = "macos")]
            let extension = "dylib";
            #[cfg(target_os = "windows")]
            let extension = "dll";
            let digest = format!("{:x}", Sha256::digest(bytes));
            let path = root.join(format!("BrowserUnread-{}.{}", &digest[..16], extension));
            if !std::fs::read(&path).is_ok_and(|existing| existing == bytes) {
                std::fs::write(&path, bytes)
                    .context("install embedded browser notification module")?;
            }
            path
        };
        let mut session = Self {
            path: root.join(format!("{}.state", uuid::Uuid::new_v4())),
            token,
            generation: 0,
            load_error: None,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            library,
        };
        session.publish(0, false)?;
        Ok(session)
    }

    pub fn configure(&self, command: &mut tokio::process::Command) {
        command.env("SHARDX_BROWSER_UNREAD_STATE", &self.path);
        #[cfg(target_os = "macos")]
        command.env("DYLD_INSERT_LIBRARIES", &self.library);
    }

    pub fn attach(&self, pid: u32) -> Result<()> {
        #[cfg(target_os = "windows")]
        return windows::load_into_browser(pid, &self.library);
        #[cfg(not(target_os = "windows"))]
        let _ = pid;
        #[cfg(not(target_os = "windows"))]
        Ok(())
    }

    pub fn publish(&mut self, count: u32, flash: bool) -> Result<()> {
        anyhow::ensure!(count <= 9999, "invalid unread count");
        let generation = self.generation + u64::from(flash);
        let pending = self.path.with_extension("pending");
        std::fs::write(&pending, format!("{count} {generation}\n"))
            .context("write browser notification count")?;
        std::fs::rename(&pending, &self.path).context("publish browser notification count")?;
        self.generation = generation;
        Ok(())
    }

    pub fn status(&self, pid: u32, requested_count: u32) -> serde_json::Value {
        let ack = std::fs::read_to_string(self.path.with_extension("state.status"))
            .ok()
            .filter(|text| text.len() <= 256);
        let fields: Vec<u64> = ack
            .as_deref()
            .unwrap_or("")
            .split_whitespace()
            .zip(["pid", "count", "generation"])
            .filter_map(|(field, key)| {
                field
                    .strip_prefix(&format!("{key}="))
                    .and_then(|value| value.parse().ok())
            })
            .collect();
        let valid = fields.len() == 3 && fields[0] == u64::from(pid) && fields[1] <= 9999;
        let applied =
            valid && fields[1] == u64::from(requested_count) && fields[2] == self.generation;
        serde_json::json!({ "pid": pid, "requestedCount": requested_count,
            "generation": self.generation, "nativeReady": valid, "applied": applied,
            "appliedCount": if valid { Some(fields[1]) } else { None },
            "error": self.load_error })
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
        let _ = std::fs::remove_file(self.path.with_extension("state.status"));
        let _ = std::fs::remove_file(self.path.with_extension("pending"));
    }
}

#[cfg(target_os = "windows")]
mod windows {
    use super::*;
    use std::{os::windows::ffi::OsStrExt, ptr};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, GetLastError, HANDLE, WAIT_OBJECT_0},
        System::{
            Diagnostics::Debug::WriteProcessMemory,
            LibraryLoader::{GetModuleHandleW, GetProcAddress},
            Memory::{
                VirtualAllocEx, VirtualFreeEx, MEM_COMMIT, MEM_RELEASE, MEM_RESERVE, PAGE_READWRITE,
            },
            Threading::{
                CreateRemoteThread, GetExitCodeThread, OpenProcess, WaitForSingleObject,
                PROCESS_CREATE_THREAD, PROCESS_QUERY_INFORMATION, PROCESS_VM_OPERATION,
                PROCESS_VM_READ, PROCESS_VM_WRITE,
            },
        },
    };

    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    // Load only into the specific Chromium child that this launcher just created.
    // The module itself enumerates and updates windows from its own process.
    pub fn load_into_browser(pid: u32, library: &Path) -> Result<()> {
        let path: Vec<u16> = library.as_os_str().encode_wide().chain([0]).collect();
        unsafe {
            let process = Handle(OpenProcess(
                PROCESS_CREATE_THREAD
                    | PROCESS_QUERY_INFORMATION
                    | PROCESS_VM_OPERATION
                    | PROCESS_VM_WRITE
                    | PROCESS_VM_READ,
                0,
                pid,
            ));
            anyhow::ensure!(
                !process.0.is_null(),
                "open browser notification process {pid}: {}",
                GetLastError()
            );
            let size = path.len() * 2;
            let remote = VirtualAllocEx(
                process.0,
                ptr::null(),
                size,
                MEM_COMMIT | MEM_RESERVE,
                PAGE_READWRITE,
            );
            anyhow::ensure!(
                !remote.is_null(),
                "allocate browser module path: {}",
                GetLastError()
            );
            let kernel: Vec<u16> = "kernel32.dll\0".encode_utf16().collect();
            let loader = GetProcAddress(
                GetModuleHandleW(kernel.as_ptr()),
                b"LoadLibraryW\0".as_ptr(),
            );
            let mut written = 0;
            if loader.is_none()
                || WriteProcessMemory(process.0, remote, path.as_ptr().cast(), size, &mut written)
                    == 0
                || written != size
            {
                VirtualFreeEx(process.0, remote, 0, MEM_RELEASE);
                anyhow::bail!("write browser module path: {}", GetLastError());
            }
            let thread = Handle(CreateRemoteThread(
                process.0,
                ptr::null(),
                0,
                std::mem::transmute(loader),
                remote,
                0,
                ptr::null_mut(),
            ));
            if thread.0.is_null() {
                VirtualFreeEx(process.0, remote, 0, MEM_RELEASE);
                anyhow::bail!("load browser notification module: {}", GetLastError());
            }
            // If the thread is still using the path, keep that small allocation
            // alive until the browser exits instead of freeing memory underneath it.
            anyhow::ensure!(
                WaitForSingleObject(thread.0, 10000) == WAIT_OBJECT_0,
                "browser notification module load timed out"
            );
            let mut exit = 0;
            let success = GetExitCodeThread(thread.0, &mut exit);
            VirtualFreeEx(process.0, remote, 0, MEM_RELEASE);
            anyhow::ensure!(
                success != 0 && exit != 0,
                "browser rejected notification module"
            );
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_channels_keep_counts_and_flash_generations_separate() {
        let root = std::env::temp_dir().join(format!("browser-unread-{}", uuid::Uuid::new_v4()));
        let mut first = Session::prepare(&root, "first".into()).unwrap();
        let mut second = Session::prepare(&root, "second".into()).unwrap();
        first.publish(3, true).unwrap();
        second.publish(8, true).unwrap();
        first.publish(3, false).unwrap();
        assert_eq!(std::fs::read_to_string(&first.path).unwrap(), "3 1\n");
        assert_eq!(std::fs::read_to_string(&second.path).unwrap(), "8 1\n");
        first.publish(4, true).unwrap();
        assert_eq!(std::fs::read_to_string(&first.path).unwrap(), "4 2\n");
        first.publish(0, false).unwrap();
        assert_eq!(std::fs::read_to_string(&first.path).unwrap(), "0 2\n");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn native_status_requires_the_target_pid_and_current_generation() {
        let root = std::env::temp_dir().join(format!("browser-ack-{}", uuid::Uuid::new_v4()));
        let mut session = Session::prepare(&root, "runtime-token".into()).unwrap();
        session.publish(3, true).unwrap();
        let ack = session.path.with_extension("state.status");
        assert_eq!(session.status(123, 3)["nativeReady"], false);
        std::fs::write(&ack, "pid=456 count=3 generation=1\n").unwrap();
        assert_eq!(session.status(123, 3)["applied"], false);
        std::fs::write(&ack, "pid=123 count=3 generation=0\n").unwrap();
        assert_eq!(session.status(123, 3)["nativeReady"], true);
        assert_eq!(session.status(123, 3)["applied"], false);
        std::fs::write(&ack, "pid=123 count=3 generation=1\n").unwrap();
        assert_eq!(session.status(123, 3)["applied"], true);
        drop(session);
        assert!(!ack.exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
