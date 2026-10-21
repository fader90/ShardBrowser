fn main() {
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
