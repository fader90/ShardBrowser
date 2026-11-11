#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <shobjidl.h>
#include <propkey.h>
#include <stdio.h>
#include <wchar.h>
#include <stdlib.h>

// Loaded only into the browser process. SetOverlayIcon silently ignores HWNDs
// owned by another application, so calling it from the launcher does not work.
static WCHAR state_path[32768];
static WCHAR profile_icon_path[32768];
static unsigned int unread_count;
static unsigned long long current_generation;
static ITaskbarList3 *taskbar;
static WCHAR browser_app_id[80];
static HICON browser_large_icon;
static HICON browser_small_icon;
static HICON numbered_large_icon;
static HICON numbered_small_icon;
static unsigned int numbered_count;
static unsigned long long pulse_generation;
static ULONGLONG pulse_started;
typedef struct {
    DWORD windows_seen;
    DWORD windows_minimized;
    DWORD overlays_applied;
    DWORD overlays_failed;
    DWORD flash_requests;
    HRESULT last_overlay_error;
} WindowStats;

static void read_profile_icon_path(void) {
    static const WCHAR prefix[] = L"--shardx-dock-icon=";
    size_t prefix_length = sizeof(prefix) / sizeof(prefix[0]) - 1;
    int argument_count = 0;
    LPWSTR *arguments = CommandLineToArgvW(GetCommandLineW(), &argument_count);
    if (!arguments) return;
    for (int i = 1; i < argument_count; i++) {
        if (wcsncmp(arguments[i], prefix, prefix_length) != 0) continue;
        const WCHAR *path = arguments[i] + prefix_length;
        size_t length = wcslen(path);
        if (length > 0 && length < sizeof(profile_icon_path) / sizeof(profile_icon_path[0])) {
            wmemcpy(profile_icon_path, path, length);
            profile_icon_path[length] = L'\0';
        }
        break;
    }
    LocalFree(arguments);
}

static HICON load_browser_icon(int width, int height) {
    if (profile_icon_path[0]) {
        HICON profile_icon = (HICON)LoadImageW(NULL, profile_icon_path, IMAGE_ICON,
            width, height, LR_LOADFROMFILE);
        if (profile_icon) return profile_icon;
    }
    return (HICON)LoadImageW(GetModuleHandleW(NULL), MAKEINTRESOURCEW(1), IMAGE_ICON,
        width, height, LR_SHARED);
}

// Average a 4x raster once into the exact destination size. Pixels are
// premultiplied BGRA so DrawIconEx can blend the antialiased circular edge
// without black fringes. This arithmetic is also tested independently of GDI.
static void resample_badge(const unsigned int *samples, unsigned int *pixels, int size) {
    int raster_size = size * 4;
    for (int y = 0; y < size; y++) {
        for (int x = 0; x < size; x++) {
            unsigned int red = 0, green = 0, blue = 0, covered = 0;
            for (int sy = 0; sy < 4; sy++) {
                for (int sx = 0; sx < 4; sx++) {
                    int px = x * 4 + sx, py = y * 4 + sy;
                    int dx = 2 * px + 1 - raster_size;
                    int dy = 2 * py + 1 - raster_size;
                    if (dx * dx + dy * dy > raster_size * raster_size) continue;
                    unsigned int color = samples[py * raster_size + px];
                    red += (color >> 16) & 255;
                    green += (color >> 8) & 255;
                    blue += color & 255;
                    covered++;
                }
            }
            pixels[y * size + x] = ((covered * 255 + 8) / 16) << 24
                | ((red + 8) / 16) << 16 | ((green + 8) / 16) << 8 | (blue + 8) / 16;
        }
    }
}

static HICON badge_icon(unsigned int count, int size) {
    if (size < 1 || size > 512) return NULL;
    int raster_size = size * 4;
    BITMAPINFO info = {0};
    info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    info.bmiHeader.biWidth = raster_size;
    info.bmiHeader.biHeight = -raster_size;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB;
    void *samples = NULL;
    HBITMAP raster = CreateDIBSection(NULL, &info, DIB_RGB_COLORS, &samples, NULL, 0);
    if (!raster || !samples) { if (raster) DeleteObject(raster); return NULL; }
    HDC dc = CreateCompatibleDC(NULL);
    if (!dc) { DeleteObject(raster); return NULL; }
    HGDIOBJ old_bitmap = SelectObject(dc, raster);
    // GDI uses COLORREF byte order, whereas a DIB pixel uses BGRA.
    for (int i = 0; i < raster_size * raster_size; i++) ((DWORD *)samples)[i] = 0x00d92d20;
    int font_size = count > 99 ? raster_size / 2 : count > 9 ? raster_size * 3 / 4 : raster_size * 9 / 10;
    // Rasterize monochrome glyphs at 4x, then average once. ClearType's
    // subpixel coloring must not be baked into a transparent taskbar icon.
    HFONT font = CreateFontW(-font_size, 0, 0, 0, FW_BOLD, FALSE, FALSE, FALSE,
        DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
        NONANTIALIASED_QUALITY, DEFAULT_PITCH, L"Segoe UI");
    if (!font) { SelectObject(dc, old_bitmap); DeleteDC(dc); DeleteObject(raster); return NULL; }
    HGDIOBJ old_font = SelectObject(dc, font);
    SetTextColor(dc, RGB(255, 255, 255));
    SetBkMode(dc, TRANSPARENT);
    WCHAR label[12];
    if (count > 99) wcscpy_s(label, 12, L"99+");
    else swprintf_s(label, 12, L"%u", count);
    RECT rect = {0, 0, raster_size, raster_size};
    int drawn = DrawTextW(dc, label, -1, &rect, DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX);
    GdiFlush();
    SelectObject(dc, old_font);
    SelectObject(dc, old_bitmap);
    DeleteObject(font);
    DeleteDC(dc);
    if (!drawn) { DeleteObject(raster); return NULL; }
    info.bmiHeader.biWidth = size;
    info.bmiHeader.biHeight = -size;
    void *pixels = NULL;
    HBITMAP color = CreateDIBSection(NULL, &info, DIB_RGB_COLORS, &pixels, NULL, 0);
    if (!color || !pixels) { if (color) DeleteObject(color); DeleteObject(raster); return NULL; }
    resample_badge((const unsigned int *)samples, (unsigned int *)pixels, size);
    DeleteObject(raster);
    size_t mask_size = (size_t)((size + 15) / 16) * 2 * size;
    BYTE *mask_bits = (BYTE *)calloc(mask_size, 1);
    HBITMAP mask = mask_bits ? CreateBitmap(size, size, 1, 1, mask_bits) : NULL;
    free(mask_bits);
    ICONINFO icon_info = {0};
    icon_info.fIcon = TRUE;
    icon_info.hbmColor = color;
    icon_info.hbmMask = mask;
    HICON icon = mask ? CreateIconIndirect(&icon_info) : NULL;
    if (mask) DeleteObject(mask);
    DeleteObject(color);
    return icon;
}

// Composite over the selected profile artwork. Unlike SetOverlayIcon, WM_SETICON
// also works with small taskbar icons and lets the foreground window pulse.
static HICON numbered_icon(HICON base, int width, int height, unsigned int count) {
    if (!base || width < 1 || height < 1) return NULL;
    BITMAPINFO info = {0};
    info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    info.bmiHeader.biWidth = width;
    info.bmiHeader.biHeight = -height;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    void *pixels = NULL;
    HBITMAP bitmap = CreateDIBSection(NULL, &info, DIB_RGB_COLORS, &pixels, NULL, 0);
    if (!bitmap || !pixels) return NULL;
    HDC dc = CreateCompatibleDC(NULL);
    if (!dc) { DeleteObject(bitmap); return NULL; }
    HGDIOBJ old = SelectObject(dc, bitmap);
    ZeroMemory(pixels, (size_t)width * height * sizeof(DWORD));
    DrawIconEx(dc, 0, 0, base, width, height, 0, NULL, DI_NORMAL);
    int badge_size = (width < height ? width : height) * 3 / 5;
    if (badge_size < 1) badge_size = 1;
    HICON badge = badge_icon(count, badge_size);
    if (!badge) { SelectObject(dc, old); DeleteDC(dc); DeleteObject(bitmap); return NULL; }
    DrawIconEx(dc, width - badge_size, 0, badge,
        badge_size, badge_size, 0, NULL, DI_NORMAL);
    GdiFlush();
    // Preserve the artwork and badge alpha, including partially covered edges.
    SelectObject(dc, old);
    DeleteDC(dc);
    DestroyIcon(badge);
    size_t mask_size = (size_t)((width + 15) / 16) * 2 * height;
    BYTE *mask_bits = (BYTE *)calloc(mask_size, 1);
    HBITMAP mask = mask_bits ? CreateBitmap(width, height, 1, 1, mask_bits) : NULL;
    free(mask_bits);
    ICONINFO icon_info = {0};
    icon_info.fIcon = TRUE;
    icon_info.hbmColor = bitmap;
    icon_info.hbmMask = mask;
    HICON icon = mask ? CreateIconIndirect(&icon_info) : NULL;
    if (mask) DeleteObject(mask);
    DeleteObject(bitmap);
    return icon;
}

static BOOL CALLBACK update_window(HWND window, LPARAM parameter) {
    DWORD pid = 0;
    GetWindowThreadProcessId(window, &pid);
    WCHAR class_name[64] = {0};
    GetClassNameW(window, class_name, 64);
    if (pid != GetCurrentProcessId() || !IsWindow(window)
        || (!IsWindowVisible(window) && !IsIconic(window)) || GetWindow(window, GW_OWNER)
        || wcsncmp(class_name, L"Chrome_WidgetWin_", 17) != 0) return TRUE;
    WindowStats *stats = (WindowStats *)parameter;
    stats->windows_seen++;
    if (IsIconic(window)) stats->windows_minimized++;
    // Prefer this profile's colored brand asset; the executable resource is
    // the multicolor default used when no profile color is selected.
    if (!browser_large_icon) browser_large_icon = load_browser_icon(GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON));
    if (!browser_small_icon) browser_small_icon = load_browser_icon(GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON));
    ULONGLONG elapsed = GetTickCount64() - pulse_started;
    BOOL show_number = unread_count > 0 && (elapsed >= 1500 || (elapsed / 250) % 2 == 0);
    HICON large = show_number && numbered_large_icon ? numbered_large_icon : browser_large_icon;
    HICON small = show_number && numbered_small_icon ? numbered_small_icon : browser_small_icon;
    if (large) SetClassLongPtrW(window, GCLP_HICON, (LONG_PTR)large);
    if (small) SetClassLongPtrW(window, GCLP_HICONSM, (LONG_PTR)small);
    DWORD_PTR current_icon = 0;
    if (large && SendMessageTimeoutW(window, WM_GETICON, ICON_BIG, 0, SMTO_ABORTIFHUNG, 100, &current_icon)
        && (HICON)current_icon != large) {
        SendMessageTimeoutW(window, WM_SETICON, ICON_BIG, (LPARAM)large, SMTO_ABORTIFHUNG, 100, NULL);
    }
    if (small && SendMessageTimeoutW(window, WM_GETICON, ICON_SMALL, 0, SMTO_ABORTIFHUNG, 100, &current_icon)
        && (HICON)current_icon != small) {
        SendMessageTimeoutW(window, WM_SETICON, ICON_SMALL, (LPARAM)small, SMTO_ABORTIFHUNG, 100, NULL);
    }
    // Chromium otherwise groups different user-data processes under one taskbar
    // button; keep this profile's numbered artwork on its own taskbar group.
    IPropertyStore *properties = NULL;
    if (SUCCEEDED(SHGetPropertyStoreForWindow(window, &IID_IPropertyStore, (void **)&properties))) {
        PROPVARIANT value;
        ZeroMemory(&value, sizeof(value));
        value.vt = VT_LPWSTR;
        value.pwszVal = browser_app_id;
        IPropertyStore_SetValue(properties, &PKEY_AppUserModel_ID, &value);
        IPropertyStore_Commit(properties);
        IPropertyStore_Release(properties);
    }
    // The window artwork already contains the unread number. A shell overlay
    // would add a second number on normal-size taskbar buttons. Clear any old
    // overlay on every pass, including after Chromium/Explorer recreates it.
    // Keep the overlay_ok/overlay_failed acknowledgement fields compatible.
    HRESULT hr = !taskbar ? E_NOINTERFACE
        : ITaskbarList3_SetOverlayIcon(taskbar, window, NULL, L"");
    if (FAILED(hr)) {
        stats->overlays_failed++;
        stats->last_overlay_error = hr;
    } else {
        stats->overlays_applied++;
    }
    // Track delivery for every HWND. One successfully updated window must not
    // consume an unread event before another window has registered its button.
    HANDLE generation = (HANDLE)(ULONG_PTR)(current_generation + 1);
    BOOL flash_pending = current_generation > 0
        && GetPropW(window, L"niuniu.unread.generation") != generation;
    FLASHWINFO flash = {sizeof(FLASHWINFO), window, FLASHW_STOP, 0, 0};
    if (unread_count == 0) FlashWindowEx(&flash);
    else if (flash_pending) {
        // System attention is independent of overlay success. Foreground
        // windows additionally pulse their numbered WM_SETICON artwork above.
        flash.dwFlags = FLASHW_ALL | FLASHW_TIMERNOFG;
        flash.uCount = 6;
        FlashWindowEx(&flash);
    }
    if (SetPropW(window, L"niuniu.unread.generation", generation)
        && current_generation > 0 && unread_count > 0) stats->flash_requests++;
    return TRUE;
}

static DWORD WINAPI monitor_unread(void *unused) {
    (void)unused;
    DWORD length = GetEnvironmentVariableW(L"SHARDX_BROWSER_UNREAD_STATE", state_path, 32768);
    if (length == 0 || length >= 32768) return 1;
    read_profile_icon_path();
    DWORD identity = 2166136261u;
    const WCHAR *last_separator = wcsrchr(state_path, L'\\');
    for (const WCHAR *p = state_path; p < (last_separator ? last_separator : state_path + length); p++) {
        identity = (identity ^ (DWORD)*p) * 16777619u;
    }
    swprintf_s(browser_app_id, 80, L"niuniu.browser.%08lx", identity);
    SetEnvironmentVariableW(L"SHARDX_BROWSER_UNREAD_STATE", NULL);
    HRESULT init = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
    if (FAILED(init)) return 2;
    for (;;) {
        HANDLE file = CreateFileW(state_path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
        if (file != INVALID_HANDLE_VALUE) {
            char bytes[96] = {0};
            DWORD size = 0;
            BOOL read = ReadFile(file, bytes, sizeof(bytes) - 1, &size, NULL);
            CloseHandle(file);
            unsigned int count = 0;
            unsigned long long generation = 0;
            if (read && sscanf(bytes, "%u %llu", &count, &generation) == 2 && count <= 9999) {
                if (generation != pulse_generation) {
                    pulse_generation = generation;
                    pulse_started = GetTickCount64();
                }
                current_generation = generation;
                unread_count = count;
                if (!taskbar) {
                    HRESULT hr = CoCreateInstance(&CLSID_TaskbarList, NULL, CLSCTX_INPROC_SERVER, &IID_ITaskbarList3, (void **)&taskbar);
                    if (SUCCEEDED(hr) && FAILED(ITaskbarList3_HrInit(taskbar))) { ITaskbarList3_Release(taskbar); taskbar = NULL; }
                }
                // Window artwork and flashing must still work if Explorer COM
                // is unavailable; only overlay cleanup depends on taskbar readiness.
                {
                    WindowStats stats = {0};
                    if (!browser_large_icon) browser_large_icon = load_browser_icon(GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON));
                    if (!browser_small_icon) browser_small_icon = load_browser_icon(GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON));
                    HICON retired_large = NULL;
                    HICON retired_small = NULL;
                    if (numbered_count != count || (count > 0 && (!numbered_large_icon || !numbered_small_icon))) {
                        HICON large = count ? numbered_icon(browser_large_icon, GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON), count) : NULL;
                        HICON small = count ? numbered_icon(browser_small_icon, GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), count) : NULL;
                        if (count == 0 || (large && small)) {
                            retired_large = numbered_large_icon;
                            retired_small = numbered_small_icon;
                            numbered_large_icon = large;
                            numbered_small_icon = small;
                            numbered_count = count;
                        } else {
                            if (large) DestroyIcon(large);
                            if (small) DestroyIcon(small);
                        }
                    }
                    EnumWindows(update_window, (LPARAM)&stats);
                    if (retired_large) DestroyIcon(retired_large);
                    if (retired_small) DestroyIcon(retired_small);
                    {
                        WCHAR status_path[32768];
                        swprintf_s(status_path, 32768, L"%ls.status", state_path);
                        HANDLE status = CreateFileW(status_path, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
                        if (status != INVALID_HANDLE_VALUE) {
                            char result[256];
                            int n = snprintf(result, sizeof(result),
                                "pid=%lu count=%u generation=%llu windows=%lu minimized=%lu overlay_ok=%lu overlay_failed=%lu flash=%lu overlay_hr=%ld\n",
                                GetCurrentProcessId(), count, generation, stats.windows_seen, stats.windows_minimized,
                                stats.overlays_applied, stats.overlays_failed, stats.flash_requests,
                                (long)stats.last_overlay_error);
                            DWORD written;
                            WriteFile(status, result, (DWORD)n, &written, NULL);
                            CloseHandle(status);
                        }
                    }
                    if (taskbar && (stats.overlays_failed || !stats.windows_seen)) {
                        ITaskbarList3_Release(taskbar);
                        taskbar = NULL;
                    }
                }
            }
        }
        // Restore artwork and clear overlays after Explorer restarts or Chromium creates another
        // window. A heartbeat with the same generation never starts a new flash.
        Sleep(250);
    }
}

BOOL WINAPI DllMain(HINSTANCE instance, DWORD reason, LPVOID reserved) {
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) {
        DisableThreadLibraryCalls(instance);
        HANDLE thread = CreateThread(NULL, 0, monitor_unread, NULL, 0, NULL);
        if (thread) CloseHandle(thread);
    }
    return TRUE;
}
