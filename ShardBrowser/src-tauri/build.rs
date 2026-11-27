fn main() {
    build_browser_notifications();
    build_native_browser_host();
    let engine_name = if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") { "sing-box.exe" } else { "sing-box" };
    let engine = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("resources/sing-box").join(engine_name);
    assert!(engine.is_file(), "Run node scripts/prepare-proxy-engine.mjs before building");
    println!("cargo:rustc-env=NIUNIU_PROXY_ENGINE_PATH={}", engine.display());
    println!("cargo:rerun-if-changed={}", engine.display());
    tauri_build::build();
    // tauri-build/embed-resource attaches the resource manifest to binaries
    // only. The library test executable also imports TaskDialogIndirect from
    // comctl32, which exists only in Common Controls v6. Without this manifest
    // Windows aborts the test runner before main with STATUS_ENTRYPOINT_NOT_FOUND.
    println!("cargo:rerun-if-env-changed=NIUNIU_TEST_MANIFEST");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
        && std::env::var("NIUNIU_TEST_MANIFEST").as_deref() == Ok("1")
    {
        // Only `cargo test --lib` sets this environment switch. Cargo's
        // `rustc-link-arg-tests` directive applies to standalone test targets,
        // not unit tests inside a library. The release binary is built without
        // this switch because tauri-build already embeds its manifest.
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");
    }
}

fn build_native_browser_host() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") { return; }
    let source = "../scripts/native-host/probe-macos-layer-bridge.m";
    println!("cargo:rerun-if-changed={source}");
    cc::Build::new().file(source).define("LAYER_BRIDGE_EMBEDDED", None)
        .flag("-fobjc-arc").flag("-Wno-deprecated-declarations")
        .compile("shardx_native_browser_host");
    for framework in ["AppKit", "QuartzCore", "ImageIO"] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    let library = out.join("NativeBrowserHost.dylib");
    let arch = if std::env::var("CARGO_CFG_TARGET_ARCH").unwrap() == "aarch64" { "arm64" } else { "x86_64" };
    let result = std::process::Command::new("clang").args(["-dynamiclib", "-fobjc-arc",
        "-DLAYER_BRIDGE_OBSERVER", "-Wall", "-Wextra", "-Werror", "-Wno-deprecated-declarations",
        "-arch", arch, "-framework", "AppKit", "-framework", "QuartzCore", "-framework", "ImageIO",
        source, "-o"]).arg(&library).output().expect("compile native browser host");
    assert!(result.status.success(), "native browser host: {}", String::from_utf8_lossy(&result.stderr));
    let result = std::process::Command::new("codesign").args(["--force", "--sign", "-"])
        .arg(library).output().expect("sign native browser host");
    assert!(result.status.success(), "sign native browser host: {}", String::from_utf8_lossy(&result.stderr));
}

// Compile on the build machine and embed the native module in the launcher.
// End users must never need Xcode/clang or a Windows compiler to receive badges.
fn build_browser_notifications() {
    use std::{env, path::PathBuf, process::Command};
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let os = env::var("CARGO_CFG_TARGET_OS").unwrap();
    let source = if os == "macos" { "resources/ShardXDockBadge.m" }
        else if os == "windows" { "resources/BrowserUnread.c" } else { return; };
    println!("cargo:rerun-if-changed={source}");
    let mut command;
    if os == "macos" {
        let arch = if env::var("CARGO_CFG_TARGET_ARCH").unwrap() == "aarch64" { "arm64" } else { "x86_64" };
        command = Command::new("clang");
        command.args(["-dynamiclib", "-fobjc-arc", "-Wall", "-Werror", "-mmacosx-version-min=11.0", "-arch", arch, "-framework", "AppKit", "-framework", "Foundation", source, "-o"])
            .arg(out.join("BrowserUnread.dylib"));
    } else {
        let compiler = cc::Build::new().get_compiler();
        command = compiler.to_command();
        if compiler.is_like_msvc() {
            command.args(["/LD", "/MT", "/O2", "/W4"])
                .arg(format!("/Fo{}", out.join("BrowserUnread.obj").display()))
                .args([source, "/link", "user32.lib", "gdi32.lib", "ole32.lib", "uuid.lib", "shell32.lib"])
                .arg(format!("/IMPLIB:{}", out.join("BrowserUnread.lib").display()))
                .arg(format!("/OUT:{}", out.join("BrowserUnread.dll").display()));
        } else {
            command.args(["-shared", "-O2", "-Wall", "-Wextra", "-Werror", source, "-o"])
                .arg(out.join("BrowserUnread.dll"))
                .args(["-luser32", "-lgdi32", "-lole32", "-luuid", "-lshell32"]);
            // GCC needs its static runtime; Zig/Clang uses compiler-rt and
            // rejects this GCC-only switch when warnings are errors.
            if compiler.is_like_gnu() {
                command.arg("-static-libgcc");
            }
        }
    }
    let result = command.output().expect("start native browser notification compiler");
    assert!(result.status.success(), "native browser notification compilation failed: {}{}", String::from_utf8_lossy(&result.stdout), String::from_utf8_lossy(&result.stderr));
    if os == "macos" {
        let result = Command::new("codesign").args(["--force", "--sign", "-"]).arg(out.join("BrowserUnread.dylib")).output().expect("sign browser notification module");
        assert!(result.status.success(), "sign browser notification module: {}", String::from_utf8_lossy(&result.stderr));
    }
}
