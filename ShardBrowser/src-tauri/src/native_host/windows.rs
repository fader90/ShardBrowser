//! Real cross-process child HWNDs. Chromium owns rendering, IME, clipboard,
//! accessibility and input; CDP is used only for the existing browser controls.
use super::{Source, Value};
use anyhow::{ensure, Context, Result};
use tauri::Emitter;
use std::sync::{atomic::{AtomicU32, AtomicU64, Ordering}, Mutex, OnceLock};
use windows_sys::Win32::{
    Foundation::{GetLastError, SetLastError, HWND, LPARAM, LRESULT, RECT, WPARAM},
    Graphics::Gdi::ScreenToClient,
    System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentThreadId},
    UI::{
        HiDpi::GetDpiForWindow,
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        Input::KeyboardAndMouse::{GetActiveWindow, GetAsyncKeyState, GetFocus, SetActiveWindow, SetFocus,
            VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_XBUTTON1, VK_XBUTTON2},
        WindowsAndMessaging::*,
    },
};

struct Browser {
    session: String,
    windows: Vec<usize>,
    insets: Insets,
    dialogs: usize,
}
#[derive(Clone, Copy, Default, Debug, PartialEq)]
struct Insets { left: i32, top: i32, right: i32, bottom: i32 }
impl Insets {
    fn between(window: RECT, content: RECT) -> Option<Self> {
        let value = Self { left: content.left - window.left, top: content.top - window.top,
            right: window.right - content.right, bottom: window.bottom - content.bottom };
        (content.right > content.left && content.bottom > content.top
            && [value.left, value.top, value.right, value.bottom].into_iter().all(|side| side >= 0))
            .then_some(value)
    }
}
unsafe extern "system" fn content_window(window: HWND, data: LPARAM) -> i32 {
    let (parent, best) = &mut *(data as *mut (HWND, Option<RECT>));
    let mut class = [0u16; 128];
    let length = GetClassNameW(window, class.as_mut_ptr(), class.len() as i32);
    if GetParent(window) == *parent && IsWindowVisible(window) != 0
        && String::from_utf16_lossy(&class[..length.max(0) as usize]) == "Chrome_RenderWidgetHostHWND" {
        let mut rect: RECT = std::mem::zeroed();
        if GetWindowRect(window, &mut rect) != 0
            && best.as_ref().is_none_or(|previous| rect.right - rect.left > previous.right - previous.left) {
            *best = Some(rect);
        }
    }
    1
}
fn content_insets(window: HWND) -> Option<Insets> {
    // Chromium exposes its current content bounds through this accessibility
    // proxy HWND. It is used only for geometry; Chromium still paints directly.
    // Hidden/stale tabs never replace the last valid visible-content geometry.
    unsafe {
        let mut rect: RECT = std::mem::zeroed();
        if GetWindowRect(window, &mut rect) == 0 { return None; }
        let mut content = (window, None::<RECT>);
        EnumChildWindows(window, Some(content_window), &mut content as *mut _ as LPARAM);
        let scale = GetDpiForWindow(window).max(96) as i32 / 96;
        content.1.and_then(|content| Insets::between(rect, content)).filter(|insets|
            insets.left <= 64 * scale && insets.right <= 64 * scale
                && insets.bottom <= 64 * scale && insets.top <= 400 * scale)
    }
}
#[derive(Default)]
struct NativeHost {
    parent: usize,
    container: usize,
    active: Option<u32>,
    visible: bool,
    browsers: std::collections::HashMap<u32, Browser>,
    error: Option<String>,
    keyboard: usize,
    shortcut: Option<&'static str>,
    shortcut_sequence: u64,
    last_discovery: Option<std::time::Instant>,
    last_refresh: Option<std::time::Instant>,
    input_window: usize,
}
const SHORTCUT_MESSAGE: u32 = WM_APP + 47;
const FOCUS_MESSAGE: u32 = WM_APP + 48;
const FOCUS_TIMER: usize = 2;
const PARENT_FOCUS_SUBCLASS: usize = 0x4e494d45;
static NATIVE: OnceLock<Mutex<NativeHost>> = OnceLock::new();
static KEYBOARD_SEQUENCE: AtomicU64 = AtomicU64::new(0);
static ROUTE_FOREGROUND: AtomicU64 = AtomicU64::new(0);
static MODIFIERS: AtomicU32 = AtomicU32::new(0);
fn modifier_bit(key: u32) -> u32 {
    match key {
        0x11 | 0xa2 => 1, 0xa3 => 2,
        0x12 | 0xa4 => 4, 0xa5 => 8,
        0x10 | 0xa0 => 16, 0xa1 => 32,
        _ => 0,
    }
}
fn native() -> std::sync::MutexGuard<'static, NativeHost> {
    NATIVE.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}
fn wide(value: &str) -> Vec<u16> { value.encode_utf16().chain(Some(0)).collect() }
pub(super) struct DialogVisibility(Option<(u32, String)>);
impl DialogVisibility {
    pub(super) fn new(pid: u32, session: &str) -> Self {
        let mut host = native();
        let Some(browser) = host.browsers.get_mut(&pid).filter(|browser| browser.session == session) else {
            return Self(None);
        };
        browser.dialogs += 1;
        if let Err(error) = refresh(&mut host) { host.error = Some(format!("{error:#}")); }
        Self(Some((pid, session.into())))
    }
}
impl Drop for DialogVisibility {
    fn drop(&mut self) {
        let Some((pid, session)) = &self.0 else { return; };
        let mut host = native();
        let Some(browser) = host.browsers.get_mut(pid).filter(|browser| &browser.session == session) else {
            return;
        };
        browser.dialogs = browser.dialogs.saturating_sub(1);
        if let Err(error) = refresh(&mut host) { host.error = Some(format!("{error:#}")); }
    }
}
fn focus_browser() {
    let window = {
        // Showing/hiding an adopted child can synchronously send WM_SETFOCUS
        // while native state is already locked. Never block the UI callback.
        let Ok(mut host) = NATIVE.get_or_init(Default::default).try_lock() else { return; };
        if !host.visible || unsafe { GetAncestor(GetForegroundWindow(), GA_ROOT) } != host.parent as HWND { return; }
        let window = host.active.and_then(|pid| host.browsers.get(&pid).filter(|browser| browser.dialogs == 0).and_then(|browser|
            browser.windows.first().copied().filter(|&window| owns(window, pid))));
        if window == Some(host.input_window)
            && window.is_some_and(|window| unsafe {
                GetFocus() == window as HWND && GetActiveWindow() == window as HWND
            }) { return; }
        host.input_window = window.unwrap_or(0);
        window
    };
    // SetParent joins the input queues, but Chromium deliberately skips its
    // Aura/TSF activation path for WS_CHILD windows. SetFocus alone leaves
    // Microsoft Pinyin composing into the desktop fallback window.
    // Release our state lock before calling either process's window procedure.
    if let Some(window) = window { unsafe {
        let window = window as HWND;
        if GetFocus() != window { SetFocus(window); }
        if GetFocus() == window {
            activate_browser_input(window);
            // Aura restores its previously focused native view during
            // activation. In an adopted browser that can be the shell WebView.
            // Reassert focus after activation, not before it only.
            if GetFocus() != window { SetFocus(window); }
        }
    } }
}
unsafe fn activate_browser_input(window: HWND) {
    let style = GetWindowLongPtrW(window, GWL_STYLE);
    if style as u32 & WS_CHILD == 0 { return; }
    // Chromium's PostProcessActivateMessage checks WS_CHILD, not the parent
    // relationship. Temporarily expose only that activation path: keep the
    // HWND parent, bounds, visibility and z-order intact, and do not request
    // SWP_FRAMECHANGED. Never leave a browser as a top-level window.
    if set_style(window, GWL_STYLE, style & !(WS_CHILD as isize)).is_err() { return; }
    let mut result = 0;
    // SetParent does not update Aura's cached activation state. A complete
    // transition refreshes its TSF document association on each focus entry.
    // Repeating WA_ACTIVE alone leaves a previously active document stale.
    SendMessageTimeoutW(window, WM_ACTIVATE, WA_INACTIVE as WPARAM, 0,
        SMTO_ABORTIFHUNG | SMTO_BLOCK, 100, &mut result);
    // TSF also checks GetActiveWindow on Chromium's input queue. A synthetic
    // WM_ACTIVATE does not change that Win32 state by itself.
    let already_active = GetActiveWindow() == window;
    SetActiveWindow(window);
    // SetActiveWindow sends WA_ACTIVE only when the active HWND changes.
    if already_active || GetActiveWindow() != window {
        SendMessageTimeoutW(window, WM_ACTIVATE, WA_ACTIVE as WPARAM, 0,
            SMTO_ABORTIFHUNG | SMTO_BLOCK, 100, &mut result);
    }
    let _ = set_style(window, GWL_STYLE, style);
}
fn owns(window: usize, pid: u32) -> bool {
    let mut actual = 0;
    // HWNDs can be recycled after a crash. Never act on a recycled handle.
    unsafe { IsWindow(window as HWND) != 0
        && GetWindowThreadProcessId(window as HWND, &mut actual) != 0 && actual == pid }
}
fn browser_has_focus(host: &NativeHost, focus: HWND) -> bool {
    host.active.and_then(|pid| host.browsers.get(&pid).map(|browser|
        browser.dialogs == 0 && browser.windows.iter().any(|&window|
            owns(window, pid) && unsafe { focus == window as HWND || IsChild(window as HWND, focus) != 0 })))
        .unwrap_or(false)
}
unsafe extern "system" fn parent_focus_proc(
    window: HWND, message: u32, w: WPARAM, l: LPARAM, id: usize, _: usize,
) -> LRESULT {
    if message == WM_SETFOCUS && GetAsyncKeyState(VK_LBUTTON as i32) < 0 {
        // Chromium activates its root on every web-content click. Wry's root
        // WM_SETFOCUS handler otherwise moves focus into the shell WebView,
        // cancelling an in-progress composition before the click arrives.
        // Only consume pointer focus inside the visible native viewport;
        // shell controls, dialogs and keyboard traversal retain normal focus.
        let target = NATIVE.get().and_then(|state| state.try_lock().ok()).and_then(|host| {
            let mut point = std::mem::zeroed();
            let mut rect = std::mem::zeroed();
            if host.parent != window as usize || !host.visible
                || GetCursorPos(&mut point) == 0
                || GetWindowRect(host.container as HWND, &mut rect) == 0
                || point.x < rect.left || point.x >= rect.right
                || point.y < rect.top || point.y >= rect.bottom { return None; }
            host.active.and_then(|pid| host.browsers.get(&pid)
                .filter(|browser| browser.dialogs == 0)
                .and_then(|browser| browser.windows.first().copied())
                .filter(|&browser| owns(browser, pid)))
        });
        if let Some(target) = target {
            SetFocus(target as HWND);
            return 0;
        }
    }
    if message == WM_NCDESTROY {
        RemoveWindowSubclass(window, Some(parent_focus_proc), id);
    }
    DefSubclassProc(window, message, w, l)
}
unsafe extern "system" fn host_proc(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if message == SHORTCUT_MESSAGE {
        let payload = {
            let Ok(host) = NATIVE.get_or_init(Default::default).try_lock() else {
                // A worker may be waiting for this window's input queue.
                // Do not block the UI thread behind its native-state guard.
                PostMessageW(window, SHORTCUT_MESSAGE, 0, 0);
                return 0;
            };
            host.active.and_then(|pid| host.browsers.get(&pid).map(|browser|
                serde_json::json!({"session":browser.session,"shortcut":host.shortcut,
                    "shortcutSequence":host.shortcut_sequence})))
        };
        if let (Some(window), Some(payload)) = (crate::main_window(), payload) {
            let _ = window.emit("workspace-native-shortcut", payload);
        }
        return 0;
    }
    if message == WM_SETFOCUS || (message == WM_PARENTNOTIFY
        && matches!(w as u32 & 0xffff, WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_XBUTTONDOWN)) {
        // Finish the native mouse/focus dispatch before refreshing TSF. Doing
        // this inside WM_PARENTNOTIFY lets the pending click undo activation.
        PostMessageW(window, FOCUS_MESSAGE, 0, 0);
    }
    if message == FOCUS_MESSAGE {
        // Chromium dispatches the click on a different thread. A posted
        // message can still run before that dispatch restores shell focus.
        SetTimer(window, FOCUS_TIMER, 10, None);
        return 0;
    }
    if message == WM_TIMER && w == FOCUS_TIMER {
        if [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_XBUTTON1, VK_XBUTTON2]
            .into_iter().any(|key| GetAsyncKeyState(key as i32) < 0) { return 0; }
        KillTimer(window, FOCUS_TIMER);
        focus_browser();
        return 0;
    }
    if message == WM_TIMER {
        let Ok(mut host) = NATIVE.get_or_init(Default::default).try_lock() else {
            return 0;
        };
        if host.container == window as usize {
            if let Err(error) = apply_pending_viewport(&mut host) { host.error = Some(format!("{error:#}")); }
            let mut info: GUITHREADINFO = std::mem::zeroed();
            info.cbSize = std::mem::size_of_val(&info) as u32;
            let foreground = GetForegroundWindow();
            let routed = host.visible && GetAncestor(foreground, GA_ROOT) == host.parent as HWND
                && GetGUIThreadInfo(0, &mut info) != 0 && browser_has_focus(&host, info.hwndFocus);
            ROUTE_FOREGROUND.store(if routed { foreground as u64 } else { 0 }, Ordering::Relaxed);
            if !routed {
                host.input_window = 0;
            } else if host.input_window == 0 {
                PostMessageW(window, FOCUS_MESSAGE, 0, 0);
            }
        }
        return 0;
    }
    if message == WM_NCDESTROY {
        if let Ok(mut host) = NATIVE.get_or_init(Default::default).try_lock() {
            if host.container == window as usize && host.keyboard != 0 {
                PostThreadMessageW(host.keyboard as u32, WM_QUIT, 0, 0);
                host.keyboard = 0;
            }
        }
    }
    DefWindowProcW(window, message, w, l)
}
unsafe extern "system" fn keyboard_proc(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code >= 0 {
        KEYBOARD_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let key = &*(l as *const KBDLLHOOKSTRUCT);
        let down = w as u32 == WM_KEYDOWN || w as u32 == WM_SYSKEYDOWN;
        let bit = modifier_bit(key.vkCode);
        // A low-level hook runs before the key is posted to Chromium's queue.
        // Track modifier transitions directly, including releases outside the
        // workbench, rather than reading our shell's stale GetKeyState snapshot.
        let modifiers = if down { MODIFIERS.fetch_or(bit, Ordering::Relaxed) | bit }
            else { MODIFIERS.fetch_and(!bit, Ordering::Relaxed) & !bit };
        // Never intercept another application's input or keys in the HTML UI.
        if let Ok(mut host) = NATIVE.get_or_init(Default::default).try_lock() {
            // HWND ownership/focus queries run in the maintenance loop. Never
            // query a cross-process input queue from this time-limited callback.
            let routed_foreground = ROUTE_FOREGROUND.load(Ordering::Relaxed);
            if down && host.visible && routed_foreground != 0
                && GetForegroundWindow() as u64 == routed_foreground {
                let shortcut = super::super::windows_model::shortcut(key.vkCode,
                    modifiers & 3 != 0, modifiers & 12 != 0, modifiers & 48 != 0);
                if let Some(shortcut) = shortcut {
                    host.shortcut = Some(shortcut);
                    host.shortcut_sequence += 1;
                    // Queue a shell event without crossing Chromium's input
                    // queue from this time-limited low-level hook.
                    PostMessageW(host.container as HWND, SHORTCUT_MESSAGE, 0, 0);
                    if shortcut == "address" {
                        if let Some(window) = crate::main_window() {
                            let focus = window.clone();
                            let _ = window.run_on_main_thread(move || {
                                let webview: &tauri::Webview = focus.as_ref();
                                let _ = webview.set_focus();
                            });
                        }
                    }
                    return 1;
                }
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, w, l)
}
fn start_keyboard_router() -> Result<u32> {
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new().name("workspace-keyboard".into()).spawn(move || unsafe {
        // Low-level hooks are dispatched on their installing thread. A slow
        // cross-process window operation on the shell UI thread can otherwise
        // exceed LowLevelHooksTimeout and silently remove the hook.
        let mut message: MSG = std::mem::zeroed();
        PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
        let hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc),
            GetModuleHandleW(std::ptr::null()), 0);
        if hook.is_null() {
            let _ = send.send(Err(std::io::Error::last_os_error()));
            return;
        }
        let initial = (0xa0..=0xa5).filter(|key| GetAsyncKeyState(*key as i32) < 0)
            .fold(0, |bits, key| bits | modifier_bit(key));
        MODIFIERS.store(initial, Ordering::Relaxed);
        if send.send(Ok(GetCurrentThreadId())).is_ok() {
            while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
        UnhookWindowsHookEx(hook);
    }).context("start workspace keyboard thread")?;
    receive.recv().context("initialize workspace keyboard thread")?
        .context("install workspace keyboard routing")
}
pub(super) fn mount(parent: usize) -> Result<usize> {
    let mut host = native();
    ensure!(host.container == 0 || unsafe { IsWindow(host.container as HWND) } == 0,
        "native workspace already mounted");
    let class = wide("NiuniuNativeWorkspace");
    // SAFETY: mount runs on Tauri's UI thread. Windows copies the class name;
    // the window belongs to that message loop and dies with its parent.
    unsafe {
        let instance = GetModuleHandleW(std::ptr::null());
        let definition = WNDCLASSW { lpfnWndProc: Some(host_proc), hInstance: instance,
            lpszClassName: class.as_ptr(), ..std::mem::zeroed() };
        if RegisterClassW(&definition) == 0 {
            ensure!(GetLastError() == 1410, "register native container: {}", std::io::Error::last_os_error());
        }
        let window = CreateWindowExW(WS_EX_CONTROLPARENT, class.as_ptr(), wide("").as_ptr(),
            WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS, 0, 0, 1000, 750,
            parent as HWND, std::ptr::null_mut(), instance, std::ptr::null());
        ensure!(!window.is_null(), "create native container: {}", std::io::Error::last_os_error());
        if SetTimer(window, 1, 100, None) == 0 {
            DestroyWindow(window);
            anyhow::bail!("start native window maintenance timer");
        }
        let keyboard = match start_keyboard_router() {
            Ok(thread) => thread,
            Err(error) => { DestroyWindow(window); return Err(error); }
        };
        if SetWindowSubclass(parent as HWND, Some(parent_focus_proc), PARENT_FOCUS_SUBCLASS, 0) == 0 {
            DestroyWindow(window);
            anyhow::bail!("install native browser focus routing");
        }
        let container = window as usize;
        *host = NativeHost { parent, container, keyboard: keyboard as usize, ..Default::default() };
        std::thread::Builder::new().name("workspace-window-discovery".into()).spawn(move || {
            loop {
                std::thread::sleep(std::time::Duration::from_millis(100));
                let mut host = native();
                if host.container != container || IsWindow(container as HWND) == 0 { break; }
                let before: usize = host.browsers.values().map(|browser| browser.windows.len()).sum();
                if let Err(error) = discover(&mut host) { host.error = Some(format!("{error:#}")); }
                let attached = host.browsers.values().map(|browser| browser.windows.len()).sum::<usize>() != before;
                if super::super::windows_model::maintenance_due(attached, host.last_refresh.map(|at| at.elapsed())) {
                    if let Err(error) = refresh(&mut host) { host.error = Some(format!("{error:#}")); }
                }
            }
        }).context("start native window discovery")?;
        Ok(container)
    }
}
pub(super) fn register(pid: u32, session: &str) -> Result<()> {
    let mut host = native();
    ensure!(host.container != 0, "native workspace is not mounted");
    ensure!(!host.browsers.contains_key(&pid), "browser PID is already bound");
    host.browsers.insert(pid, Browser { session: session.into(), windows: vec![], insets: Insets::default(), dialogs: 0 });
    Ok(())
}
unsafe extern "system" fn collect(window: HWND, data: LPARAM) -> i32 {
    let result = &mut *(data as *mut Vec<(u32, usize)>);
    let mut pid = 0;
    GetWindowThreadProcessId(window, &mut pid);
    let mut class = [0u16; 128];
    let length = GetClassNameW(window, class.as_mut_ptr(), class.len() as i32);
    // Native menus, IME candidate windows and file dialogs retain their native
    // owner. Only browser content windows become children of the workspace.
    if String::from_utf16_lossy(&class[..length.max(0) as usize]) == "Chrome_WidgetWin_1"
        && GetWindow(window, GW_OWNER).is_null() {
        result.push((pid, window as usize));
    }
    1
}
fn set_style(window: HWND, index: i32, style: isize) -> Result<()> {
    unsafe {
        SetLastError(0);
        let previous = SetWindowLongPtrW(window, index, style);
        ensure!(previous != 0 || GetLastError() == 0,
            "set native window style: {}", std::io::Error::last_os_error());
    }
    Ok(())
}
fn attach(window: usize, container: usize) -> Result<()> {
    unsafe {
        let window = window as HWND;
        ShowWindowAsync(window, SW_HIDE);
        let style = GetWindowLongPtrW(window, GWL_STYLE);
        let extended = GetWindowLongPtrW(window, GWL_EXSTYLE);
        let child = (style as u32 & !(WS_POPUP | WS_OVERLAPPEDWINDOW | WS_MINIMIZE | WS_MAXIMIZE | WS_VISIBLE))
            | WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN;
        set_style(window, GWL_STYLE, child as isize)?;
        set_style(window, GWL_EXSTYLE,
            ((extended as u32 & !WS_EX_APPWINDOW) | WS_EX_CONTROLPARENT) as isize)?;
        SetLastError(0);
        SetParent(window, container as HWND);
        let error = GetLastError();
        if GetParent(window) != container as HWND {
            // Restore the original window state before the caller stops the
            // profile. Failed adoption must never publish ready=true.
            let _ = set_style(window, GWL_STYLE, style);
            let _ = set_style(window, GWL_EXSTYLE, extended);
            anyhow::bail!("attach Chromium child HWND (Win32 {error})");
        }
        ensure!(SetWindowPos(window, std::ptr::null_mut(), 0, 0, 1000, 750,
            SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED | SWP_ASYNCWINDOWPOS) != 0, "initialize Chromium child bounds");
    }
    Ok(())
}
fn discover(host: &mut NativeHost) -> Result<()> {
    if super::super::windows_model::discovery_due(!host.browsers.is_empty(),
        host.browsers.values().any(|browser| browser.windows.is_empty()),
        host.last_discovery.map(|at| at.elapsed())) {
        let mut windows = Vec::new();
        unsafe {
            ensure!(EnumWindows(Some(collect), &mut windows as *mut _ as LPARAM) != 0,
                "enumerate Chromium windows");
        }
        host.last_discovery = Some(std::time::Instant::now());
        for (pid, window) in windows {
            if let Some(browser) = host.browsers.get_mut(&pid) {
                if !browser.windows.contains(&window) {
                    attach(window, host.container)?;
                    browser.windows.push(window);
                }
            }
        }
    }
    Ok(())
}

fn refresh(host: &mut NativeHost) -> Result<()> {
    // Stable HWND ownership/geometry checks run on the discovery worker at
    // 2Hz, not on the shell's input thread. Selection and bounds still refresh
    // immediately so account switching and window resizing remain responsive.
    host.last_refresh = Some(std::time::Instant::now());
    for (&pid, browser) in &mut host.browsers {
        browser.windows.retain(|&window| owns(window, pid));
    }
    let mut bounds: RECT = unsafe { std::mem::zeroed() };
    unsafe { ensure!(GetClientRect(host.container as HWND, &mut bounds) != 0, "native container closed"); }
    for (&pid, browser) in &mut host.browsers {
        // The workspace extension consolidates page-created popups into the
        // primary tab strip without reloading their WebContents.
        let selected = browser.windows.first().copied();
        for &window in &browser.windows {
            unsafe {
                ensure!(GetParent(window as HWND) == host.container as HWND, "Chromium child detached");
                let show = host.visible && host.active == Some(pid) && selected == Some(window) && browser.dialogs == 0;
                if !show {
                    if GetWindowLongPtrW(window as HWND, GWL_STYLE) as u32 & WS_VISIBLE != 0 {
                        ShowWindowAsync(window as HWND, SW_HIDE);
                    }
                    // A hidden profile gets the current geometry when it is
                    // selected. Resizing all background renderers wastes work.
                    continue;
                }
                if show {
                    if let Some(insets) = content_insets(window as HWND) { browser.insets = insets; }
                }
                let insets = browser.insets;
                let mut current: RECT = std::mem::zeroed();
                GetWindowRect(window as HWND, &mut current);
                let width = (bounds.right + insets.left + insets.right).max(1);
                let height = (bounds.bottom + insets.top + insets.bottom).max(1);
                let mut origin = windows_sys::Win32::Foundation::POINT { x: current.left, y: current.top };
                ScreenToClient(host.container as HWND, &mut origin);
                // Cross-process HWNDs can round physical bounds by one pixel at
                // fractional DPI. Reapplying that difference every 100ms keeps
                // Chromium resizing and its GPU compositor continuously busy.
                if (current.right - current.left - width).abs() > 1
                    || (current.bottom - current.top - height).abs() > 1
                    || (origin.x + insets.left).abs() > 1 || (origin.y + insets.top).abs() > 1 {
                    ensure!(SetWindowPos(window as HWND, std::ptr::null_mut(), -insets.left, -insets.top,
                        width, height,
                        SWP_NOACTIVATE | SWP_NOZORDER | SWP_ASYNCWINDOWPOS) != 0, "resize Chromium child");
                }
                // Hidden children keep running; only the active child paints.
                if (GetWindowLongPtrW(window as HWND, GWL_STYLE) as u32 & WS_VISIBLE != 0) != show {
                    ShowWindowAsync(window as HWND, if show { SW_SHOWNA } else { SW_HIDE });
                }
            }
        }
    }
    Ok(())
}
fn child_count(host: &NativeHost, source: &Source) -> Result<usize> {
    let browser = host.browsers.get(&source.pid).context("browser native session closed")?;
    ensure!(browser.session == source.session && !browser.windows.is_empty(), "native child not ready");
    ensure!(browser.windows.iter().all(|&window| owns(window, source.pid)
        && unsafe { GetParent(window as HWND) } == host.container as HWND), "stale native child");
    Ok(browser.windows.len())
}
pub(super) fn is_ready(source: &Source) -> bool {
    let host = native();
    // The discovery worker maintains browser windows. Status polling
    // only validates the current HWNDs; it must not repeat global maintenance
    // for every profile while holding the workspace lock.
    // A transient failure while maintaining another HWND must not hide every
    // healthy profile. Readiness belongs to this session's current child.
    child_count(&host, source).is_ok()
}
pub(super) fn descriptor(source: &Source) -> Result<Value> {
    let host = native();
    let count = child_count(&host, source).with_context(||
        host.error.clone().unwrap_or_else(|| "native browser view unavailable".into()))?;
    Ok(serde_json::json!({"pid":source.pid,"profile":source.profile_id,"session":source.session,
        "generation":1,"childCount":count,"transport":"windows_native_child"}))
}
pub(super) fn select(pid: Option<u32>) -> Result<()> {
    let mut host = native();
    if let Some(pid) = pid { ensure!(host.browsers.contains_key(&pid), "browser session closed"); }
    // Tab changes keep the same HWND and viewport. Hiding here would leave the
    // page blank because unchanged React bounds are deliberately deduplicated.
    if host.active == pid { return Ok(()); }
    host.active = pid;
    host.shortcut = None;
    // Bounds arrives after React commits the selected profile. Keep this
    // native layer hidden until that session's new bounds have been confirmed.
    host.visible = false;
    // Selection also runs on API workers. Let refresh hide the browser
    // children; only bounds (on the UI thread) changes container visibility.
    // A synchronous hide here deadlocks against the UI timer, while an async
    // hide can arrive after bounds has already shown the newly selected view.
    refresh(&mut host)
}
struct Viewport {
    mount: usize, pid: Option<u32>, session: String,
    x: f64, y: f64, width: f64, height: f64, visible: bool,
}
static PENDING_VIEWPORT: Mutex<Option<Viewport>> = Mutex::new(None);

fn apply_pending_viewport(host: &mut NativeHost) -> Result<()> {
    let Some(frame) = PENDING_VIEWPORT.lock().unwrap_or_else(|e| e.into_inner()).take() else { return Ok(()); };
    if host.container != frame.mount || frame.pid.is_some_and(|pid|
        host.active != Some(pid) || !host.browsers.get(&pid).is_some_and(|browser| browser.session == frame.session)) {
        return Ok(());
    }
    let scale = unsafe { GetDpiForWindow(host.parent as HWND) }.max(96) as f64 / 96.0;
    let pixel = |value: f64| (value * scale).round() as i32;
    unsafe {
        ensure!(SetWindowPos(frame.mount as HWND, HWND_TOP, pixel(frame.x), pixel(frame.y),
            pixel(frame.width).max(1), pixel(frame.height).max(1), SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS) != 0,
            "position native viewport");
        ShowWindowAsync(frame.mount as HWND, if frame.visible { SW_SHOWNA } else { SW_HIDE });
    }
    host.visible = frame.visible;
    refresh(host)
}

pub(super) fn bounds_for_session(mount: usize, pid: u32, session: &str,
    x: f64, y: f64, width: f64, height: f64, visible: bool) -> Result<()> {
    queue_viewport(Viewport { mount, pid: Some(pid), session: session.into(), x, y, width, height, visible })
}

fn queue_viewport(frame: Viewport) -> Result<()> {
    // UI callers never wait for SetParent or another process's input queue.
    // The timer picks up the latest frame after discovery releases the lock.
    *PENDING_VIEWPORT.lock().unwrap_or_else(|e| e.into_inner()) = Some(frame);
    if let Ok(mut host) = NATIVE.get_or_init(Default::default).try_lock() { apply_pending_viewport(&mut host)?; }
    Ok(())
}

#[cfg(test)]
pub(super) fn bounds(mount: usize, x: f64, y: f64, width: f64, height: f64, visible: bool) -> Result<()> {
    queue_viewport(Viewport { mount, pid: None, session: String::new(), x, y, width, height, visible })
}
pub(super) fn remove(pid: u32) { native().browsers.remove(&pid); }
pub(super) fn prune() {
    let running = crate::process::Tracker::shared().running();
    native().browsers.retain(|pid, _| running.iter().any(|entry| entry.pid == *pid));
}
pub(super) fn state(source: Option<&Source>) -> Value {
    let host = native();
    match source.filter(|source| host.active == Some(source.pid)) {
        Some(source) => serde_json::json!({"sourcePid":source.pid,"profile":source.profile_id,
            "session":source.session,"shortcut":host.shortcut,"shortcutSequence":host.shortcut_sequence,
            "keyboardSequence":KEYBOARD_SEQUENCE.load(Ordering::Relaxed)}),
        None => Value::Null,
    }
}

struct Dialog {
    params: Value,
    text: String,
}
unsafe extern "system" fn dialog_proc(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> isize {
    if message == WM_INITDIALOG {
        SetWindowLongPtrW(window, GWLP_USERDATA, l);
        let dialog = &*(l as *const Dialog);
        let title = wide(dialog.params["title"].as_str().unwrap_or("网页提示"));
        SetWindowTextW(window, title.as_ptr());
        let control = |class: &str, text: &str, style: u32, x, y, width, height, id| {
            CreateWindowExW(0, wide(class).as_ptr(), wide(text).as_ptr(), WS_CHILD | WS_VISIBLE | style,
                x, y, width, height, window, id as usize as _, GetModuleHandleW(std::ptr::null()), std::ptr::null())
        };
        control("STATIC", dialog.params["message"].as_str().unwrap_or(""), 0, 14, 14, 420, 65, 0);
        if dialog.params["type"] == "prompt" {
            let edit = control("EDIT", dialog.params["defaultPrompt"].as_str().unwrap_or(""),
                WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL as u32, 14, 83, 420, 26, 100);
            SendMessageW(edit, 0x00c5 /* EM_SETLIMITTEXT */, 65535, 0);
        }
        control("BUTTON", "确定", WS_TABSTOP | BS_DEFPUSHBUTTON as u32, 254, 125, 85, 28, IDOK);
        if dialog.params["type"] != "alert" {
            control("BUTTON", "取消", WS_TABSTOP | BS_PUSHBUTTON as u32, 348, 125, 85, 28, IDCANCEL);
        }
        return 1;
    }
    if message == WM_COMMAND {
        let action = (w & 0xffff) as i32;
        if action == IDOK || action == IDCANCEL {
            let dialog = &mut *(GetWindowLongPtrW(window, GWLP_USERDATA) as *mut Dialog);
            if action == IDOK && dialog.params["type"] == "prompt" {
                let edit = GetDlgItem(window, 100);
                let mut text = vec![0u16; GetWindowTextLengthW(edit).max(0) as usize + 1];
                let length = GetWindowTextW(edit, text.as_mut_ptr(), text.len() as i32);
                dialog.text = String::from_utf16_lossy(&text[..length.max(0) as usize]);
            }
            EndDialog(window, action as isize);
            return 1;
        }
    }
    if message == WM_CLOSE { EndDialog(window, IDCANCEL as isize); return 1; }
    0
}
pub(super) fn javascript_dialog(parent: usize, params: Value) -> Result<Value> {
    // An aligned empty dialog template; controls are created in WM_INITDIALOG.
    // DialogBox supplies native modal ownership, keyboard navigation and IME.
    let mut template = [0u32; 8];
    template[0] = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME as u32 | DS_CENTER as u32;
    let words = unsafe { std::slice::from_raw_parts_mut(template.as_mut_ptr() as *mut u16, 16) };
    words[7] = 280; words[8] = 110;
    let mut dialog = Dialog { params, text: String::new() };
    let result = unsafe { DialogBoxIndirectParamW(GetModuleHandleW(std::ptr::null()),
        template.as_ptr() as *const DLGTEMPLATE, parent as HWND, Some(dialog_proc), &mut dialog as *mut _ as LPARAM) };
    ensure!(result != -1, "show native JavaScript dialog: {}", std::io::Error::last_os_error());
    Ok(serde_json::json!({"accept":result == IDOK as isize,"promptText":dialog.text}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{process::{Command, Stdio}, time::{Duration, Instant}};

    unsafe fn pump_for(duration: Duration) {
        let deadline = Instant::now() + duration;
        loop {
            let mut message = std::mem::zeroed();
            while PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
            if Instant::now() >= deadline { break; }
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    unsafe fn wait_visible(window: HWND, visible: bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while (IsWindowVisible(window) != 0) != visible {
            // SetParent joins input queues. ShowWindowAsync can require this
            // fixture's UI thread to dispatch messages while the child updates.
            let mut message = std::mem::zeroed();
            while PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
            assert!(Instant::now() < deadline, "child visibility did not become {visible}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn child_activation_reaches_chromium_path_and_restores_embedding() {
        static ACTIVATIONS: AtomicU32 = AtomicU32::new(0);
        static DEACTIVATIONS: AtomicU32 = AtomicU32::new(0);
        static ORDER_ERRORS: AtomicU32 = AtomicU32::new(0);
        unsafe extern "system" fn chromium_activation_gate(
            window: HWND, message: u32, w: WPARAM, l: LPARAM,
        ) -> LRESULT {
            if message == WM_ACTIVATE
                && GetWindowLongPtrW(window, GWL_STYLE) as u32 & WS_CHILD == 0 {
                if w as u32 == WA_ACTIVE as u32 {
                    if DEACTIVATIONS.load(Ordering::Relaxed)
                        != ACTIVATIONS.load(Ordering::Relaxed) + 1 {
                        ORDER_ERRORS.fetch_add(1, Ordering::Relaxed);
                    }
                    ACTIVATIONS.fetch_add(1, Ordering::Relaxed);
                } else if w as u32 == WA_INACTIVE as u32 {
                    DEACTIVATIONS.fetch_add(1, Ordering::Relaxed);
                }
            }
            DefWindowProcW(window, message, w, l)
        }
        unsafe {
            let instance = GetModuleHandleW(std::ptr::null());
            let class = wide("NiuniuImeActivationRegression");
            let definition = WNDCLASSW { lpfnWndProc: Some(chromium_activation_gate),
                hInstance: instance, lpszClassName: class.as_ptr(), ..std::mem::zeroed() };
            assert_ne!(RegisterClassW(&definition), 0);
            let parent = CreateWindowExW(0, wide("STATIC").as_ptr(), wide("IME parent").as_ptr(),
                WS_OVERLAPPEDWINDOW, 0, 0, 800, 600, std::ptr::null_mut(),
                std::ptr::null_mut(), instance, std::ptr::null());
            let child = CreateWindowExW(0, class.as_ptr(), wide("IME child").as_ptr(),
                WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN, 10, 20, 600, 400,
                parent, std::ptr::null_mut(), instance, std::ptr::null());
            assert!(!parent.is_null() && !child.is_null());
            let style = GetWindowLongPtrW(child, GWL_STYLE);
            let extended = GetWindowLongPtrW(child, GWL_EXSTYLE);
            let mut before: RECT = std::mem::zeroed();
            GetWindowRect(child, &mut before);
            ACTIVATIONS.store(0, Ordering::Relaxed);
            DEACTIVATIONS.store(0, Ordering::Relaxed);
            ORDER_ERRORS.store(0, Ordering::Relaxed);
            SendMessageW(child, WM_ACTIVATE, WA_ACTIVE as WPARAM, 0);
            assert_eq!(ACTIVATIONS.load(Ordering::Relaxed), 0,
                "ordinary WM_ACTIVATE is skipped for an embedded Chromium HWND");
            for _ in 0..20 { activate_browser_input(child); }
            assert_eq!(ACTIVATIONS.load(Ordering::Relaxed), 20);
            assert_eq!(DEACTIVATIONS.load(Ordering::Relaxed), 20,
                "each re-entry must refresh the cached Aura/TSF activation state");
            assert_eq!(ORDER_ERRORS.load(Ordering::Relaxed), 0,
                "each activation has exactly one preceding deactivation");
            assert_eq!(GetActiveWindow(), child,
                "synthetic notifications must also update the Win32 active HWND");
            assert_eq!(GetParent(child), parent);
            assert_eq!(GetWindowLongPtrW(child, GWL_STYLE), style);
            assert_eq!(GetWindowLongPtrW(child, GWL_EXSTYLE), extended);
            let mut after: RECT = std::mem::zeroed();
            GetWindowRect(child, &mut after);
            assert_eq!((before.left, before.top, before.right, before.bottom),
                (after.left, after.top, after.right, after.bottom));
            activate_browser_input(parent);
            assert_eq!(ACTIVATIONS.load(Ordering::Relaxed), 20,
                "a real top-level window keeps its normal activation lifecycle");
            DestroyWindow(child);
            DestroyWindow(parent);
            UnregisterClassW(class.as_ptr(), instance);
        }
    }

    #[test]
    fn keyboard_modifiers_keep_left_and_right_keys_independent() {
        let mut bits = modifier_bit(0xa2) | modifier_bit(0xa3);
        bits &= !modifier_bit(0xa2);
        assert_ne!(bits & 3, 0, "releasing left Control must preserve held right Control");
        bits &= !modifier_bit(0xa3);
        assert_eq!(bits & 3, 0);
        assert_eq!(modifier_bit(0x54), 0, "ordinary input must not change modifiers");
        assert_ne!(modifier_bit(0xa4) | modifier_bit(0xa5), 0);
        assert_eq!((modifier_bit(0xa0) | modifier_bit(0xa1)) & 48, 48);
    }

    #[test]
    fn content_bounds_include_browser_chrome_and_reject_stale_viewports() {
        let window = RECT { left: 100, top: 200, right: 1100, bottom: 1000 };
        let content = RECT { left: 112, top: 374, right: 1088, bottom: 988 };
        assert_eq!(Insets::between(window, content), Some(Insets { left: 12, top: 174, right: 12, bottom: 12 }));
        assert!(Insets::between(window, RECT { right: 1500, ..content }).is_none());
        assert!(Insets::between(window, RECT { top: 100, ..content }).is_none());
        assert!(Insets::between(window, RECT { bottom: content.top, ..content }).is_none());
    }

    #[test]
    fn browser_window_fixture() {
        if std::env::var_os("NIUNIU_CHILD_HWND_FIXTURE").is_none() { return; }
        unsafe {
            let name = wide("Chrome_WidgetWin_1");
            let definition = WNDCLASSW { lpfnWndProc: Some(DefWindowProcW),
                hInstance: GetModuleHandleW(std::ptr::null()), lpszClassName: name.as_ptr(),
                ..std::mem::zeroed() };
            assert_ne!(RegisterClassW(&definition), 0);
            let window = CreateWindowExW(0, name.as_ptr(), wide("native child fixture").as_ptr(),
                WS_OVERLAPPEDWINDOW, 0, 0, 800, 600, std::ptr::null_mut(), std::ptr::null_mut(),
                definition.hInstance, std::ptr::null());
            assert!(!window.is_null());
            let mut message = std::mem::zeroed();
            while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
                TranslateMessage(&message); DispatchMessageW(&message);
            }
        }
    }

    #[test]
    fn independent_process_becomes_child_and_switches_without_top_level_browser_windows() {
        let child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "native_host::workspace::windows::tests::browser_window_fixture"])
            .env("NIUNIU_CHILD_HWND_FIXTURE", "1").stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        struct Stop(std::process::Child);
        impl Drop for Stop { fn drop(&mut self) { let _ = self.0.kill(); let _ = self.0.wait(); } }
        let pid = child.id();
        let _stop = Stop(child);
        unsafe {
            let parent = CreateWindowExW(0, wide("STATIC").as_ptr(), wide("workbench").as_ptr(),
                WS_OVERLAPPEDWINDOW, 0, 0, 1000, 800, std::ptr::null_mut(), std::ptr::null_mut(),
                GetModuleHandleW(std::ptr::null()), std::ptr::null());
            assert!(!parent.is_null());
            let container = mount(parent as usize).unwrap();
            register(pid, "session-one").unwrap();
            let source = Source { profile_id: "fixture".into(), view_id: "view-one".into(), session: "session-one".into(),
                snapshot: Default::default(), pid, port: 1, target_id: None, popup_target: None,
                tab_order: Default::default(), tabs: Default::default(), pending_tab_selection: Default::default(), commands: Default::default() };
            assert!(!is_ready(&source), "status reads cannot adopt windows or publish an unready session");
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                // Discovery may send messages to this parent while adopting
                // the child. Pump them without waiting on its native lock.
                let mut message = std::mem::zeroed();
                while PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                    TranslateMessage(&message); DispatchMessageW(&message);
                }
                if let Ok(mut host) = NATIVE.get().unwrap().try_lock() {
                    refresh(&mut host).unwrap();
                    if !host.browsers[&pid].windows.is_empty() { break; }
                }
                assert!(Instant::now() < deadline, "child window was never created");
                std::thread::sleep(Duration::from_millis(20));
            }
            select(Some(pid)).unwrap();
            {
                let mut host = native();
                host.error = Some("transient resize failure in another profile".into());
            }
            assert!(is_ready(&source), "a past maintenance error cannot hide a healthy child");
            assert_eq!(descriptor(&source).unwrap()["childCount"], 1);
            let stale_source = Source { session: "expired-session".into(), ..source.clone() };
            assert!(!is_ready(&stale_source), "stale sessions remain rejected");
            assert!(descriptor(&stale_source).is_err());
            {
                let mut host = native();
                // A busy discovery lock must not block viewport producers.
                bounds_for_session(container, pid, "session-one", 0.0, 0.0, 100.0, 100.0, false).unwrap();
                bounds_for_session(container, pid, "expired-session", 0.0, 0.0, 900.0, 900.0, true).unwrap();
                assert_eq!(PENDING_VIEWPORT.lock().unwrap().as_ref().unwrap().width, 900.0,
                    "only the newest frame stays queued");
                apply_pending_viewport(&mut host).unwrap();
                assert!(!host.visible, "an expired session cannot reveal another account's native view");
                bounds_for_session(container, pid, "session-one", 100.0, 70.0, 700.0, 500.0, true).unwrap();
                apply_pending_viewport(&mut host).unwrap();
                assert!(host.visible, "a valid queued frame applies when discovery releases the lock");
            }
            bounds(container, 100.0, 70.0, 700.0, 500.0, true).unwrap();
            assert!(native().visible);
            select(Some(pid)).unwrap();
            assert!(native().visible, "same-profile tab changes preserve committed bounds");
            let window = native().browsers[&pid].windows[0] as HWND;
            assert_eq!(GetParent(window), container as HWND);
            assert_ne!(GetWindowLongPtrW(window, GWL_STYLE) as u32 & WS_CHILD, 0);
            assert_eq!(GetAncestor(window, GA_ROOT), parent);
            let renderer = CreateWindowExW(0, wide("STATIC").as_ptr(), wide("renderer proxy").as_ptr(),
                WS_CHILD, 0, 0, 20, 20, window, std::ptr::null_mut(),
                GetModuleHandleW(std::ptr::null()), std::ptr::null());
            assert!(!renderer.is_null());
            assert!(browser_has_focus(&native(), renderer), "renderer HWND focus belongs to its adopted browser");
            assert!(!browser_has_focus(&native(), parent), "shell input must retain its own shortcuts");
            DestroyWindow(renderer);
            ShowWindow(parent, SW_SHOW);
            SetForegroundWindow(parent);
            {
                let _host = native();
                SendMessageW(container as HWND, WM_SETFOCUS, 0, 0);
                // A busy API worker must never block the window's message
                // pump; maintenance can resume on the next timer tick.
                SendMessageW(container as HWND, WM_TIMER, 1, 0);
            }
            let mut message = std::mem::zeroed();
            while PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
            assert_ne!(IsWindowVisible(container as HWND), 0,
                "selection must not queue a stale hide after bounds has shown the container");
            if GetForegroundWindow() == parent {
                SetFocus(parent);
                SendMessageW(container as HWND, WM_PARENTNOTIFY, WM_LBUTTONDOWN as WPARAM, 0);
                pump_for(Duration::from_millis(100));
                assert_eq!(GetFocus(), window, "clicking embedded Chromium transfers keyboard focus");
                assert_eq!(GetActiveWindow(), window, "Chromium owns the active input context");
                focus_browser();
                assert_eq!(GetFocus(), window, "repeat focus does not reset the active input context");
                SetActiveWindow(parent);
                SetFocus(window);
                assert_eq!(GetFocus(), window, "keyboard focus alone can survive root activation");
                assert_eq!(GetActiveWindow(), parent);
                focus_browser();
                assert_eq!(GetActiveWindow(), window,
                    "a cached HWND must re-enter TSF after the root becomes active");
                assert_eq!(GetFocus(), window);
                bounds(container, 100.0, 70.0, 700.0, 500.0, false).unwrap();
                SetFocus(parent);
                SendMessageW(container as HWND, WM_PARENTNOTIFY, WM_LBUTTONDOWN as WPARAM, 0);
                pump_for(Duration::from_millis(100));
                assert_eq!(GetFocus(), parent, "a hidden browser must not steal focus");
                bounds(container, 100.0, 70.0, 700.0, 500.0, true).unwrap();
            }
            let mut inventory: Vec<(u32, usize)> = Vec::new();
            assert_ne!(EnumWindows(Some(collect), &mut inventory as *mut _ as LPARAM), 0);
            assert!(!inventory.iter().any(|&(owner, _)| owner == pid));
            assert!(descriptor(&source).is_ok());
            assert!(is_ready(&source));
            let mut stale = source.clone();
            stale.session = "previous-session".into();
            assert!(descriptor(&stale).is_err(), "old sessions cannot reuse a recycled PID");
            assert!(!is_ready(&stale), "status reads reject old sessions too");
            SetParent(window, parent);
            assert!(!is_ready(&source), "status reads detect detached children without repairing them");
            assert_eq!(GetParent(window), parent, "polling must not mutate native windows");
            SetParent(window, container as HWND);
            assert!(is_ready(&source), "restored children become ready without a global refresh");
            let dialog = DialogVisibility::new(pid, "session-one");
            assert_eq!(native().browsers[&pid].dialogs, 1);
            wait_visible(window, false);
            refresh(&mut native()).unwrap();
            assert_eq!(IsWindowVisible(window), 0, "maintenance must preserve modal visibility");
            drop(dialog);
            wait_visible(window, true);
            let stale_dialog = DialogVisibility::new(pid, "session-one");
            remove(pid);
            assert!(!is_ready(&source), "removed sessions must immediately stop reporting ready");
            register(pid, "session-two").unwrap();
            let current_dialog = DialogVisibility::new(pid, "session-two");
            drop(stale_dialog);
            assert_eq!(native().browsers[&pid].dialogs, 1, "an old dialog cannot restore a replacement session");
            drop(current_dialog);
            assert_eq!(native().browsers[&pid].dialogs, 0);
            bounds(container, 100.0, 70.0, 700.0, 500.0, false).unwrap();
            // Viewport commits are queued when discovery holds the lock, and
            // ShowWindowAsync completes on the owning UI message queue.
            wait_visible(container as HWND, false);
            remove(pid);
            DestroyWindow(parent);
            *native() = NativeHost::default();
        }
    }

    #[test]
    fn native_prompt_returns_unicode_input_and_cancel_dismisses_confirm() {
        for (kind, accept) in [("prompt", true), ("confirm", false)] {
            let title = format!("niuniu-dialog-test-{}", uuid::Uuid::new_v4());
            let finder_title = title.clone();
            let input = std::thread::spawn(move || unsafe {
                let deadline = Instant::now() + Duration::from_secs(10);
                loop {
                    let window = FindWindowW(std::ptr::null(), wide(&finder_title).as_ptr());
                    if !window.is_null() && !GetDlgItem(window, IDOK).is_null() {
                        if accept {
                            let edit = GetDlgItem(window, 100);
                            assert!(!edit.is_null());
                            SetWindowTextW(edit, wide("中文输入 ✓").as_ptr());
                        }
                        PostMessageW(window, WM_COMMAND, if accept { IDOK } else { IDCANCEL } as WPARAM, 0);
                        return;
                    }
                    assert!(Instant::now() < deadline, "native dialog did not appear");
                    std::thread::sleep(Duration::from_millis(20));
                }
            });
            let response = javascript_dialog(0, serde_json::json!({
                "title":title,"type":kind,"message":"native prompt lifecycle","defaultPrompt":"original"
            })).unwrap();
            input.join().unwrap();
            assert_eq!(response["accept"], accept);
            if accept { assert_eq!(response["promptText"], "中文输入 ✓"); }
        }
    }
}
