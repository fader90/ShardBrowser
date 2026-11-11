// Run on an interactive Windows desktop. Includes the production callback and
// uses real HWNDs, GDI icons and Explorer COM, not replacement Windows APIs.
#include "../../src-tauri/resources/BrowserUnread.c"

static void pump(void) {
    MSG message;
    while (PeekMessageW(&message, NULL, 0, 0, PM_REMOVE)) {
        TranslateMessage(&message);
        DispatchMessageW(&message);
    }
}

static DWORD *icon_pixels(HICON icon, int size) {
    ICONINFO details = {0};
    if (!GetIconInfo(icon, &details)) return NULL;
    DWORD *pixels = (DWORD *)calloc((size_t)size * size, sizeof(DWORD));
    BITMAPINFO info = {0};
    info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    info.bmiHeader.biWidth = size;
    info.bmiHeader.biHeight = -size;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    HDC dc = CreateCompatibleDC(NULL);
    int rows = pixels && dc ? GetDIBits(dc, details.hbmColor, 0, (UINT)size, pixels, &info, DIB_RGB_COLORS) : 0;
    if (dc) DeleteDC(dc);
    if (details.hbmColor) DeleteObject(details.hbmColor);
    if (details.hbmMask) DeleteObject(details.hbmMask);
    if (rows != size) { free(pixels); return NULL; }
    return pixels;
}

static int check_badge_pixels(void) {
    const int sizes[] = {16, 20, 24, 32, 40, 48, 64, 96, 128};
    const unsigned int counts[] = {1, 9, 10, 99, 100, 9999};
    for (unsigned int s = 0; s < sizeof(sizes) / sizeof(sizes[0]); s++) {
        int size = sizes[s], badge_size = size * 3 / 5;
        HICON base = load_browser_icon(size, size);
        DWORD *original = base ? icon_pixels(base, size) : NULL;
        if (!original) { if (base) DestroyIcon(base); return 0; }
        for (unsigned int n = 0; n < sizeof(counts) / sizeof(counts[0]); n++) {
            HICON badge = badge_icon(counts[n], badge_size);
            HICON composed = numbered_icon(base, size, size, counts[n]);
            DWORD *pixels = badge ? icon_pixels(badge, badge_size) : NULL;
            DWORD *result = composed ? icon_pixels(composed, size) : NULL;
            int fractional = 0, white = 0, changed = 0, ok = pixels && result;
            if (ok) {
                for (int i = 0; i < badge_size * badge_size; i++) {
                    DWORD alpha = pixels[i] >> 24;
                    if (alpha > 0 && alpha < 255) fractional++;
                    if (alpha == 255 && ((pixels[i] >> 8) & 255) > 90 && (pixels[i] & 255) > 80) white++;
                }
                for (int y = 0; y < size; y++) for (int x = 0; x < size; x++) {
                    if (result[y * size + x] == original[y * size + x]) continue;
                    changed++;
                    if (x < size - badge_size || y >= badge_size) ok = 0;
                }
            }
            free(pixels); free(result);
            if (badge) DestroyIcon(badge);
            if (composed) DestroyIcon(composed);
            if (!ok || !fractional || !white || !changed) {
                fprintf(stderr, "badge pixels failed: size=%d count=%u alpha=%d white=%d changed=%d\n",
                    size, counts[n], fractional, white, changed);
                free(original); DestroyIcon(base); return 0;
            }
        }
        free(original); DestroyIcon(base);
    }
    puts("PASS: upper-right pixels, GDI glyphs, smooth alpha, 9 icon sizes and 6 counts");
    return 1;
}

static int apply_and_check(HWND *windows, HICON expected, DWORD flashes) {
    WindowStats stats = {0};
    EnumWindows(update_window, (LPARAM)&stats);
    pump();
    if (stats.windows_seen != 20 || stats.windows_minimized != 10
        || stats.overlays_applied != 20 || stats.overlays_failed != 0
        || stats.flash_requests != flashes) {
        fprintf(stderr, "windows=%lu minimized=%lu overlay_ok=%lu failed=%lu flash=%lu hr=%ld\n",
            stats.windows_seen, stats.windows_minimized, stats.overlays_applied,
            stats.overlays_failed, stats.flash_requests, (long)stats.last_overlay_error);
        return 0;
    }
    for (int i = 0; i < 20; i++) {
        if ((HICON)SendMessageW(windows[i], WM_GETICON, ICON_BIG, 0) != expected) return 0;
    }
    return 1;
}

int wmain(int argc, wchar_t **argv) {
    if (argc != 2) return 2;
    if (FAILED(CoInitializeEx(NULL, COINIT_APARTMENTTHREADED))) return 3;
    if (FAILED(CoCreateInstance(&CLSID_TaskbarList, NULL, CLSCTX_INPROC_SERVER,
        &IID_ITaskbarList3, (void **)&taskbar)) || FAILED(ITaskbarList3_HrInit(taskbar))) return 4;
    wcscpy_s(profile_icon_path, 32768, argv[1]);
    swprintf_s(browser_app_id, 80, L"niuniu.reminder.integration.%lu", GetCurrentProcessId());
    browser_large_icon = load_browser_icon(GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON));
    browser_small_icon = load_browser_icon(GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON));
    if (!browser_large_icon || !browser_small_icon) return 5;
    if (!check_badge_pixels()) return 9;
    WNDCLASSW kind = {0};
    kind.lpfnWndProc = DefWindowProcW;
    kind.hInstance = GetModuleHandleW(NULL);
    kind.lpszClassName = L"Chrome_WidgetWin_1";
    if (!RegisterClassW(&kind)) return 6;
    HWND windows[20] = {0};
    for (int i = 0; i < 20; i++) {
        windows[i] = CreateWindowExW(WS_EX_APPWINDOW, kind.lpszClassName, L"niuniu reminder integration",
            WS_OVERLAPPEDWINDOW, 40 + i * 8, 40 + i * 8, 360, 240, NULL, NULL, kind.hInstance, NULL);
        if (!windows[i]) return 7;
        ShowWindow(windows[i], i < 10 ? SW_SHOWMINNOACTIVE : SW_SHOWNOACTIVATE);
    }
    pump();
    int result = 8;
    if (!apply_and_check(windows, browser_large_icon, 0)) goto cleanup;
    unread_count = 7;
    current_generation = 1;
    numbered_large_icon = numbered_icon(browser_large_icon, GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON), 7);
    numbered_small_icon = numbered_icon(browser_small_icon, GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), 7);
    if (!numbered_large_icon || !numbered_small_icon) goto cleanup;
    pulse_started = GetTickCount64();
    if (!apply_and_check(windows, numbered_large_icon, 20)) goto cleanup;
    // The icon itself pulses even for the foreground window and when shell
    // FlashWindowEx stops as soon as Windows gives this process focus.
    SetForegroundWindow(windows[19]);
    pulse_started = GetTickCount64() - 300;
    if (!apply_and_check(windows, browser_large_icon, 20)) goto cleanup;
    pulse_started = GetTickCount64() - 2000;
    if (!apply_and_check(windows, numbered_large_icon, 20)) goto cleanup;
    if (!apply_and_check(windows, numbered_large_icon, 20)) goto cleanup;
    unread_count = 0;
    if (!apply_and_check(windows, browser_large_icon, 0)) goto cleanup;
    puts("PASS: Windows 20 HWNDs, 10 minimized, foreground icon pulse, stable count, clear, real taskbar COM");
    result = 0;
cleanup:
    for (int i = 0; i < 20; i++) if (windows[i]) DestroyWindow(windows[i]);
    if (numbered_large_icon) DestroyIcon(numbered_large_icon);
    if (numbered_small_icon) DestroyIcon(numbered_small_icon);
    ITaskbarList3_Release(taskbar);
    CoUninitialize();
    return result;
}
