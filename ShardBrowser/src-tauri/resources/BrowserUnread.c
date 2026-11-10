#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <shobjidl.h>
#include <propkey.h>
#include <stdio.h>
#include <wchar.h>

// Loaded only into the browser process. SetOverlayIcon silently ignores HWNDs
// owned by another application, so calling it from the launcher does not work.
static WCHAR state_path[32768];
static WCHAR profile_icon_path[32768];
static unsigned int unread_count;
static unsigned long long current_generation;
static ITaskbarList3 *taskbar;
static WCHAR browser_app_id[80];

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

static HICON badge_icon(unsigned int count) {
    BITMAPINFO info = {0};
    info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    info.bmiHeader.biWidth = 32;
    info.bmiHeader.biHeight = -32;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB;
    void *pixels = NULL;
    HBITMAP color = CreateDIBSection(NULL, &info, DIB_RGB_COLORS, &pixels, NULL, 0);
    if (!color || !pixels) return NULL;
    HDC dc = CreateCompatibleDC(NULL);
    if (!dc) { DeleteObject(color); return NULL; }
    HGDIOBJ old_bitmap = SelectObject(dc, color);
    DWORD *data = (DWORD *)pixels;
    ZeroMemory(data, 32 * 32 * sizeof(DWORD));
    HBRUSH brush = CreateSolidBrush(RGB(217, 45, 32));
    HGDIOBJ old_brush = SelectObject(dc, brush);
    HGDIOBJ old_pen = SelectObject(dc, GetStockObject(NULL_PEN));
    Ellipse(dc, 0, 0, 32, 32);
    HFONT font = CreateFontW(count > 99 ? -15 : -21, 0, 0, 0, FW_BOLD, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, NONANTIALIASED_QUALITY, DEFAULT_PITCH, L"Segoe UI");
    HGDIOBJ old_font = SelectObject(dc, font);
    SetTextColor(dc, RGB(255, 255, 255));
    SetBkMode(dc, TRANSPARENT);
    WCHAR label[12];
    if (count > 99) wcscpy_s(label, 12, L"99+");
    else swprintf_s(label, 12, L"%u", count);
    RECT rect = {0, 0, 32, 32};
    DrawTextW(dc, label, -1, &rect, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
    GdiFlush();
    for (int y = 0; y < 32; y++) {
        for (int x = 0; x < 32; x++) {
            int dx = x - 16, dy = y - 16;
            if (dx * dx + dy * dy <= 15 * 15) data[y * 32 + x] |= 0xff000000;
            else data[y * 32 + x] = 0;
        }
    }
    SelectObject(dc, old_font);
    SelectObject(dc, old_brush);
    SelectObject(dc, old_pen);
    SelectObject(dc, old_bitmap);
    DeleteObject(font);
    DeleteObject(brush);
    DeleteDC(dc);
    BYTE mask_bits[128] = {0};
    HBITMAP mask = CreateBitmap(32, 32, 1, 1, mask_bits);
    ICONINFO icon_info = {0};
    icon_info.fIcon = TRUE;
    icon_info.hbmColor = color;
    icon_info.hbmMask = mask;
    HICON icon = mask ? CreateIconIndirect(&icon_info) : NULL;
    if (mask) DeleteObject(mask);
    DeleteObject(color);
    return icon;
}

static BOOL CALLBACK update_window(HWND window, LPARAM parameter) {
    DWORD pid = 0;
    GetWindowThreadProcessId(window, &pid);
    WCHAR class_name[64] = {0};
    GetClassNameW(window, class_name, 64);
    if (pid != GetCurrentProcessId() || !IsWindowVisible(window) || GetWindow(window, GW_OWNER)
        || wcsncmp(class_name, L"Chrome_WidgetWin_", 17) != 0) return TRUE;
    BOOL *applied = (BOOL *)parameter;
    // Prefer this profile's colored brand asset; the executable resource is
    // the multicolor default used when no profile color is selected.
    static HICON browser_large_icon;
    static HICON browser_small_icon;
    if (!browser_large_icon) browser_large_icon = load_browser_icon(GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON));
    if (!browser_small_icon) browser_small_icon = load_browser_icon(GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON));
    if (browser_large_icon) SetClassLongPtrW(window, GCLP_HICON, (LONG_PTR)browser_large_icon);
    if (browser_small_icon) SetClassLongPtrW(window, GCLP_HICONSM, (LONG_PTR)browser_small_icon);
    DWORD_PTR current_icon = 0;
    if (browser_large_icon && SendMessageTimeoutW(window, WM_GETICON, ICON_BIG, 0, SMTO_ABORTIFHUNG, 100, &current_icon)
        && (HICON)current_icon != browser_large_icon) {
        SendMessageTimeoutW(window, WM_SETICON, ICON_BIG, (LPARAM)browser_large_icon, SMTO_ABORTIFHUNG, 100, NULL);
    }
    if (browser_small_icon && SendMessageTimeoutW(window, WM_GETICON, ICON_SMALL, 0, SMTO_ABORTIFHUNG, 100, &current_icon)
        && (HICON)current_icon != browser_small_icon) {
        SendMessageTimeoutW(window, WM_SETICON, ICON_SMALL, (LPARAM)browser_small_icon, SMTO_ABORTIFHUNG, 100, NULL);
    }
    // Chromium otherwise groups different user-data processes under one taskbar
    // button; a zero from another profile can hide this profile's overlay.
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
    HICON icon = unread_count ? badge_icon(unread_count) : NULL;
    HRESULT hr = (!unread_count || icon) ? ITaskbarList3_SetOverlayIcon(taskbar, window, icon, L"Unread WhatsApp messages") : E_FAIL;
    if (icon) DestroyIcon(icon);
    if (FAILED(hr)) return TRUE;
    *applied = TRUE;
    // Track delivery for every HWND. One successfully updated window must not
    // consume an unread event before another window has registered its button.
    HANDLE generation = (HANDLE)(ULONG_PTR)(current_generation + 1);
    BOOL flash_pending = current_generation > 0
        && GetPropW(window, L"niuniu.unread.generation") != generation;
    FLASHWINFO flash = {sizeof(FLASHWINFO), window, FLASHW_STOP, 0, 0};
    if (unread_count == 0) FlashWindowEx(&flash);
    else if (flash_pending) {
        flash.dwFlags = FLASHW_TRAY | FLASHW_TIMERNOFG;
        FlashWindowEx(&flash);
    }
    SetPropW(window, L"niuniu.unread.generation", generation);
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
                current_generation = generation;
                unread_count = count;
                if (!taskbar) {
                    HRESULT hr = CoCreateInstance(&CLSID_TaskbarList, NULL, CLSCTX_INPROC_SERVER, &IID_ITaskbarList3, (void **)&taskbar);
                    if (SUCCEEDED(hr) && FAILED(ITaskbarList3_HrInit(taskbar))) { ITaskbarList3_Release(taskbar); taskbar = NULL; }
                }
                if (taskbar) {
                    BOOL applied = FALSE;
                    EnumWindows(update_window, (LPARAM)&applied);
                    if (applied) {
                        WCHAR status_path[32768];
                        swprintf_s(status_path, 32768, L"%ls.status", state_path);
                        HANDLE status = CreateFileW(status_path, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
                        if (status != INVALID_HANDLE_VALUE) {
                            char result[128];
                            int n = snprintf(result, sizeof(result), "pid=%lu count=%u generation=%llu\n", GetCurrentProcessId(), count, generation);
                            DWORD written;
                            WriteFile(status, result, (DWORD)n, &written, NULL);
                            CloseHandle(status);
                        }
                    } else { ITaskbarList3_Release(taskbar); taskbar = NULL; }
                }
            }
        }
        // Restore overlays after Explorer restarts or Chromium creates another
        // window. A heartbeat with the same generation never starts a new flash.
        Sleep(1000);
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
