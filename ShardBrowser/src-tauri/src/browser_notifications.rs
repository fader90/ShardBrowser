pub fn update(pid: u32, profile_id: &str, unread: u32, flash: bool) {
    #[cfg(target_os = "windows")]
    windows::update(pid, unread, flash);
    #[cfg(target_os = "macos")]
    macos::update(profile_id, unread, flash);
    #[cfg(target_os = "windows")]
    let _ = profile_id;
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let _ = (pid, profile_id, unread, flash);
    #[cfg(target_os = "macos")]
    let _ = pid;
}

#[cfg(target_os = "windows")]
mod windows {
    use std::{ffi::c_void, mem, ptr};
    use windows_sys::Win32::{
        Foundation::{BOOL, HWND, LPARAM, RPC_E_CHANGED_MODE},
        Graphics::Gdi::{
            CreateBitmap, CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
            DIB_RGB_COLORS,
        },
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_MULTITHREADED,
        },
        UI::{
            Shell::TaskbarList,
            WindowsAndMessaging::{
                CreateIconIndirect, DestroyIcon, EnumWindows, FlashWindowEx,
                GetWindowThreadProcessId, IsWindowVisible, FLASHWINFO, FLASHW_STOP,
                FLASHW_TIMERNOFG, FLASHW_TRAY, HICON, ICONINFO,
            },
        },
    };

    const TASKBAR_LIST3: windows_sys::core::GUID =
        windows_sys::core::GUID::from_u128(0xea1afb91_9e28_4b86_90e9_9e9f8a5eefaf);

    struct WindowSearch {
        pid: u32,
        windows: Vec<HWND>,
    }

    unsafe extern "system" fn collect_window(hwnd: HWND, data: LPARAM) -> BOOL {
        let search = &mut *(data as *mut WindowSearch);
        let mut owner_pid = 0;
        GetWindowThreadProcessId(hwnd, &mut owner_pid);
        // Chromium can create the top-level window before its title is populated.
        // Filter only by process and visibility so the first unread update is
        // not lost while WhatsApp is still loading.
        if owner_pid == search.pid && IsWindowVisible(hwnd) != 0 {
            search.windows.push(hwnd);
        }
        1
    }

    fn top_level_windows(pid: u32) -> Vec<HWND> {
        let mut search = WindowSearch {
            pid,
            windows: Vec::new(),
        };
        unsafe {
            EnumWindows(Some(collect_window), &mut search as *mut _ as LPARAM);
        }
        search.windows
    }

    fn badge_text(count: u32) -> String {
        if count > 99 {
            "99+".into()
        } else {
            count.to_string()
        }
    }

    fn digit_rows(character: char) -> [u8; 5] {
        match character {
            '0' => [0b111, 0b101, 0b101, 0b101, 0b111],
            '1' => [0b010, 0b110, 0b010, 0b010, 0b111],
            '2' => [0b110, 0b001, 0b111, 0b100, 0b111],
            '3' => [0b110, 0b001, 0b111, 0b001, 0b110],
            '4' => [0b101, 0b101, 0b111, 0b001, 0b001],
            '5' => [0b111, 0b100, 0b110, 0b001, 0b110],
            '6' => [0b011, 0b100, 0b110, 0b101, 0b010],
            '7' => [0b111, 0b001, 0b010, 0b010, 0b010],
            '8' => [0b010, 0b101, 0b010, 0b101, 0b010],
            '9' => [0b010, 0b101, 0b011, 0b001, 0b110],
            '+' => [0b000, 0b010, 0b111, 0b010, 0b000],
            _ => [0; 5],
        }
    }

    unsafe fn create_badge_icon(count: u32) -> HICON {
        let mut info: BITMAPINFO = mem::zeroed();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: 32,
            biHeight: -32,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..mem::zeroed()
        };
        let mut pixels = ptr::null_mut();
        let color = CreateDIBSection(
            ptr::null_mut(),
            &info,
            DIB_RGB_COLORS,
            &mut pixels,
            ptr::null_mut(),
            0,
        );
        if color.is_null() || pixels.is_null() {
            return ptr::null_mut();
        }
        let bitmap = std::slice::from_raw_parts_mut(pixels.cast::<u32>(), 32 * 32);
        for y in 0..32 {
            for x in 0..32 {
                let dx = x as i32 - 16;
                let dy = y as i32 - 16;
                if dx * dx + dy * dy <= 15 * 15 {
                    bitmap[y * 32 + x] = 0xffd92d20;
                }
            }
        }

        let label = badge_text(count);
        let scale = if label.len() == 1 {
            3
        } else if label.len() == 2 {
            2
        } else {
            2
        };
        let total_width = (label.len() as i32 * 3 + label.len() as i32 - 1) * scale;
        let total_height = 5 * scale;
        let mut left = (32 - total_width) / 2;
        let top = (32 - total_height) / 2;
        for ch in label.chars() {
            for (row, bits) in digit_rows(ch).iter().enumerate() {
                for col in 0..3 {
                    if bits & (1 << (2 - col)) == 0 {
                        continue;
                    }
                    for dy in 0..scale {
                        for dx in 0..scale {
                            let x = left + col * scale + dx;
                            let y = top + row as i32 * scale + dy;
                            if (0..32).contains(&x) && (0..32).contains(&y) {
                                bitmap[y as usize * 32 + x as usize] = 0xffffffff;
                            }
                        }
                    }
                }
            }
            left += (3 + 1) * scale;
        }

        let mask = CreateBitmap(32, 32, 1, 1, ptr::null());
        if mask.is_null() {
            DeleteObject(color.cast());
            return ptr::null_mut();
        }
        let icon_info = ICONINFO {
            fIcon: 1,
            xHotspot: 16,
            yHotspot: 16,
            hbmMask: mask,
            hbmColor: color,
        };
        let icon = CreateIconIndirect(&icon_info);
        DeleteObject(mask.cast());
        DeleteObject(color.cast());
        icon
    }

    unsafe fn set_overlay(hwnd: HWND, count: u32, taskbar: *mut c_void) {
        let vtable = *(taskbar as *mut *const *const c_void);
        let set_overlay: unsafe extern "system" fn(*mut c_void, HWND, HICON, *const u16) -> i32 =
            mem::transmute(*vtable.add(18));
        let icon = if count > 0 {
            create_badge_icon(count)
        } else {
            ptr::null_mut()
        };
        let description: Vec<u16> = if count > 0 {
            format!("{count} unread WhatsApp messages")
                .encode_utf16()
                .chain([0])
                .collect()
        } else {
            vec![0]
        };
        let _ = set_overlay(taskbar, hwnd, icon, description.as_ptr());
        if !icon.is_null() {
            DestroyIcon(icon);
        }
    }

    pub fn update(pid: u32, count: u32, flash: bool) {
        let windows = top_level_windows(pid);
        if windows.is_empty() {
            return;
        }
        unsafe {
            let init = CoInitializeEx(ptr::null(), COINIT_MULTITHREADED as u32);
            if init < 0 && init != RPC_E_CHANGED_MODE {
                return;
            }
            let initialized_here = init >= 0;
            let mut taskbar = ptr::null_mut();
            let created = CoCreateInstance(
                &TaskbarList,
                ptr::null_mut(),
                CLSCTX_INPROC_SERVER,
                &TASKBAR_LIST3,
                &mut taskbar,
            );
            if created < 0 || taskbar.is_null() {
                if initialized_here {
                    CoUninitialize();
                }
                return;
            }
            let vtable = *(taskbar as *mut *const *const c_void);
            let hr_init: unsafe extern "system" fn(*mut c_void) -> i32 =
                mem::transmute(*vtable.add(3));
            let _ = hr_init(taskbar);
            for hwnd in windows {
                set_overlay(hwnd, count, taskbar);
                let flash_info = FLASHWINFO {
                    cbSize: mem::size_of::<FLASHWINFO>() as u32,
                    hwnd,
                    dwFlags: if count == 0 {
                        FLASHW_STOP
                    } else if flash {
                        FLASHW_TRAY | FLASHW_TIMERNOFG
                    } else {
                        continue;
                    },
                    uCount: 0,
                    dwTimeout: 0,
                };
                FlashWindowEx(&flash_info);
            }
            let release: unsafe extern "system" fn(*mut c_void) -> u32 =
                mem::transmute(*vtable.add(2));
            release(taskbar);
            if initialized_here {
                CoUninitialize();
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::badge_text;

        #[test]
        fn badge_count_caps_at_ninety_nine_plus() {
            assert_eq!(badge_text(0), "0");
            assert_eq!(badge_text(27), "27");
            assert_eq!(badge_text(100), "99+");
        }
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::{
        ffi::{c_char, c_void, CString},
        ptr,
    };

    type CFStringRef = *const c_void;
    type CFNotificationCenterRef = *mut c_void;

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFNotificationCenterGetDistributedCenter() -> CFNotificationCenterRef;
        fn CFStringCreateWithCString(
            allocator: *const c_void,
            text: *const c_char,
            encoding: u32,
        ) -> CFStringRef;
        fn CFNotificationCenterPostNotification(
            center: CFNotificationCenterRef,
            name: CFStringRef,
            object: CFStringRef,
            user_info: *const c_void,
            deliver_immediately: u8,
        );
        fn CFRelease(value: *const c_void);
    }

    pub fn update(profile_id: &str, unread: u32, flash: bool) {
        let Ok(name) = CString::new("com.niuniu.browser.unread") else {
            return;
        };
        let Ok(payload) = CString::new(format!("{profile_id}|{unread}|{}", u8::from(flash))) else {
            return;
        };
        unsafe {
            let center = CFNotificationCenterGetDistributedCenter();
            if center.is_null() {
                return;
            }
            let name = CFStringCreateWithCString(ptr::null(), name.as_ptr(), 0x08000100);
            let payload = CFStringCreateWithCString(ptr::null(), payload.as_ptr(), 0x08000100);
            if name.is_null() || payload.is_null() {
                return;
            }
            CFNotificationCenterPostNotification(center, name, payload, ptr::null(), 1);
            CFRelease(name);
            CFRelease(payload);
        }
    }
}
