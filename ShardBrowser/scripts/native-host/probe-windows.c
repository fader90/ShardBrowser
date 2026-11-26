#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

static DWORD selected_pids[8];
static int selected_count;
static int emitted;
static const wchar_t *report_path;

static BOOL selected(DWORD pid) {
    for (int index = 0; index < selected_count; index++) if (selected_pids[index] == pid) return TRUE;
    return FALSE;
}

static void json_string(const wchar_t *text) {
    char buffer[2048];
    int size = WideCharToMultiByte(CP_UTF8, 0, text, -1, buffer, sizeof(buffer), NULL, NULL);
    putchar('"');
    for (int index = 0; index < size - 1; index++) {
        unsigned char ch = (unsigned char)buffer[index];
        if (ch == '"' || ch == '\\') putchar('\\');
        if (ch >= 32) putchar(ch);
    }
    putchar('"');
}

static BOOL CALLBACK emit_window(HWND window, LPARAM unused) {
    (void)unused;
    DWORD pid;
    GetWindowThreadProcessId(window, &pid);
    if (!selected(pid)) return TRUE;
    wchar_t class_name[256] = {0};
    GetClassNameW(window, class_name, 256);
    RECT bounds = {0};
    GetWindowRect(window, &bounds);
    LONG_PTR style = GetWindowLongPtrW(window, GWL_STYLE);
    HWND parent = GetParent(window);
    if (emitted++) putchar(',');
    printf("{\"id\":\"%p\",\"pid\":%lu,\"parentId\":\"%p\",\"visible\":%s,"
        "\"topLevel\":%s,\"miniaturized\":%s,\"key\":%s,\"dpi\":%u,\"style\":\"%llx\","
        "\"frame\":[%ld,%ld,%ld,%ld],\"class\":",
        (void *)window, (unsigned long)pid, (void *)parent,
        IsWindowVisible(window) ? "true" : "false",
        !(style & WS_CHILD) && !GetWindow(window, GW_OWNER) ? "true" : "false",
        IsIconic(window) ? "true" : "false", GetForegroundWindow() == window ? "true" : "false",
        GetDpiForWindow(window), (unsigned long long)style,
        bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top);
    json_string(class_name);
    putchar('}');
    return TRUE;
}

static BOOL CALLBACK activate_window(HWND window, LPARAM result) {
    DWORD pid;
    GetWindowThreadProcessId(window, &pid);
    if (!selected(pid) || !IsWindowVisible(window) || GetWindow(window, GW_OWNER)) return TRUE;
    *(BOOL *)result = SetForegroundWindow(window);
    return FALSE;
}

static void publish(HWND window, const char *phase) {
    if (!report_path) return;
    wchar_t pending[32768];
    if (swprintf(pending, 32768, L"%ls.pending", report_path) < 0) return;
    FILE *file = _wfopen(pending, L"wb");
    if (!file) return;
    fprintf(file, "{\"pid\":%lu,\"role\":\"host\",\"phase\":\"%s\",\"windowId\":\"%p\",\"visible\":%s,\"dpi\":%u}\n",
        (unsigned long)GetCurrentProcessId(), phase, (void *)window,
        IsWindowVisible(window) ? "true" : "false", GetDpiForWindow(window));
    fclose(file);
    MoveFileExW(pending, report_path, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
}

static LRESULT CALLBACK host_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
    if (message == WM_TIMER) {
        publish(window, "sample");
        wchar_t stop[32768];
        if (swprintf(stop, 32768, L"%ls.stop", report_path) >= 0 && GetFileAttributesW(stop) != INVALID_FILE_ATTRIBUTES) {
            DestroyWindow(window);
        }
        return 0;
    }
    if (message == WM_DESTROY) {
        publish(window, "application-will-terminate");
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(window, message, wparam, lparam);
}

int wmain(int argc, wchar_t **argv) {
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    if (argc >= 3 && (wcscmp(argv[1], L"inventory") == 0 || wcscmp(argv[1], L"activate") == 0)) {
        if (argc - 2 > 8) return 2;
        for (int index = 2; index < argc; index++) {
            wchar_t *end;
            unsigned long pid = wcstoul(argv[index], &end, 10);
            if (!pid || *end) return 2;
            selected_pids[selected_count++] = (DWORD)pid;
        }
        if (wcscmp(argv[1], L"activate") == 0) {
            BOOL activated = FALSE;
            EnumWindows(activate_window, (LPARAM)&activated);
            printf("{\"activationRequested\":%s,\"pid\":%lu}\n", activated ? "true" : "false", (unsigned long)selected_pids[0]);
            return activated ? 0 : 3;
        }
        putchar('[');
        if (!EnumWindows(emit_window, 0)) return 3;
        puts("]");
        return 0;
    }
    if (argc != 3 || wcscmp(argv[1], L"host") != 0) return 2;
    report_path = argv[2];
    HINSTANCE instance = GetModuleHandleW(NULL);
    WNDCLASSW definition = {0};
    definition.lpfnWndProc = host_proc;
    definition.hInstance = instance;
    definition.lpszClassName = L"NiuniuNativeHostProbe";
    definition.hCursor = LoadCursorW(NULL, IDC_ARROW);
    definition.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
    if (!RegisterClassW(&definition)) return 3;
    HWND window = CreateWindowExW(0, definition.lpszClassName, L"niuniu native hosting probe",
        WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT, 960, 640, NULL, NULL, instance, NULL);
    if (!window) return 3;
    ShowWindow(window, SW_SHOW);
    SetTimer(window, 1, 100, NULL);
    MSG message;
    int status;
    while ((status = GetMessageW(&message, NULL, 0, 0)) > 0) {
        TranslateMessage(&message);
        DispatchMessageW(&message);
    }
    return status == -1 ? 3 : 0;
}
