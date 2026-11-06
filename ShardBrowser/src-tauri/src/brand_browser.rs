//! Rebrands the Chromium runtime before any profile can launch it.
//! Chromium is delivered as an archive, so its bundle, app-name strings,
//! product artwork, and first-run page must be updated after extraction.

use crate::runtime;
use anyhow::{bail, ensure, Context, Result};
use flate2::{read::GzDecoder, Compression, GzBuilder};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
#[cfg(not(target_os = "macos"))]
use std::path::PathBuf;
use tiny_skia::{FilterQuality, Pixmap, PixmapPaint, Transform};

mod pe;

#[cfg(target_os = "macos")]
const BRANDING_VERSION: &str = "niuniu-browser-brand-v7-macos";
#[cfg(not(any(windows, target_os = "macos")))]
const BRANDING_VERSION: &str = "niuniu-browser-brand-v5";
#[cfg(windows)]
const BRANDING_VERSION: &str = "niuniu-browser-brand-v7-windows";
const BRAND: &[u8] = b"ShardX";
const REPLACEMENT: &[u8] = b"niuniu";
const PRODUCT_PNGS: &[(u16, u32)] = &[(336, 128), (14150, 64), (14151, 256), (14152, 22)];
const PRODUCT_ICON_PNG: &[u8] = include_bytes!("../icons/icon.png");
const PRODUCT_ICON_ICNS: &[u8] = include_bytes!("../icons/icon.icns");
#[cfg(windows)]
const PRODUCT_ICON_ICO: &[u8] = include_bytes!("../icons/icon.ico");
const TEXT_RESOURCE_EXTENSIONS: &[&str] = &[
    "css", "html", "js", "json", "manifest", "sdef", "strings", "txt", "xml",
];
const WELCOME_HTML: &[u8] = br#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>niuniu</title><style>body{max-width:680px;margin:14vh auto;padding:32px;font:16px system-ui,-apple-system,sans-serif;color:#272833;background:#f7f7f8}main{padding:40px;border:1px solid #e7e7ef;border-radius:18px;background:white}h1{margin:0 0 12px;color:#5b51f5;font-size:46px;letter-spacing:-2px}p{color:#737481}@media(prefers-color-scheme:dark){body{background:#17171a;color:#f5f5f7}main{background:#222226;border-color:#39393f}p{color:#b7b7c2}}</style></head><body><main><h1>niuniu</h1><p>Your browser workspace is ready.</p></main></body></html>"#;
pub fn branding_is_current() -> Result<bool> {
    Ok(fs::read_to_string(runtime::branding_marker_path()?)
        .map(|stamp| stamp.trim() == BRANDING_VERSION)
        .unwrap_or(false)
        && runtime::binary_path()
            .map(|path| path.is_file())
            .unwrap_or(false))
}

pub fn invalidate() -> Result<()> {
    let marker = runtime::branding_marker_path()?;
    match fs::remove_file(marker) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error).context("remove browser branding stamp"),
    }
}

/// Move an already-installed engine into its branded path, patch all visible
/// browser branding, replace product art, and ad-hoc sign the macOS bundle.
pub fn ensure_current() -> Result<()> {
    if branding_is_current()? {
        return Ok(());
    }
    let base = runtime::runtime_dir()?;
    let current = base.join(runtime::engine_root_dir());
    let legacy = base.join(runtime::legacy_engine_root_dir());
    if !current.exists() && legacy.exists() {
        fs::rename(&legacy, &current)
            .with_context(|| format!("rename browser runtime {} to niuniu", legacy.display()))?;
    }
    ensure!(
        current.is_dir(),
        "browser runtime directory is missing: {}",
        current.display()
    );

    let mut patched = 0usize;
    patch_tree(&current, &current, &mut patched)?;

    #[cfg(windows)]
    verify_windows_display_resources(&current)?;

    #[cfg(target_os = "macos")]
    {
        let app = prepare_macos_bundle(&current)?;
        ensure!(app.is_dir(), "niuniu browser app bundle is missing");
        install_macos_dock_tile_plugin(&app)?;
        sign_macos_bundle(&app)?;
    }

    // Any leftover original tree is engine code only; all user data stays in
    // profiles/user-data and is never touched by the runtime branding pass.
    if legacy.exists() && legacy != current {
        fs::remove_dir_all(&legacy)
            .with_context(|| format!("remove obsolete browser runtime {}", legacy.display()))?;
    }
    ensure!(
        runtime::binary_path()?.is_file(),
        "branded niuniu browser executable was not created"
    );
    fs::write(runtime::branding_marker_path()?, BRANDING_VERSION)
        .context("write browser branding stamp")?;
    eprintln!("[niuniu] branded browser runtime: {patched} files updated");
    Ok(())
}

fn patch_tree(root: &Path, dir: &Path, patched: &mut usize) -> Result<()> {
    let entries = fs::read_dir(dir)
        .with_context(|| format!("read browser runtime directory {}", dir.display()))?
        .collect::<std::io::Result<Vec<_>>>()?;
    for entry in entries {
        let path = entry.path();
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            rebrand_symlink(&path)?;
        } else if kind.is_dir() {
            patch_tree(root, &path, patched)?;
        } else if kind.is_file() && patch_file(root, &path)? {
            *patched += 1;
        }
        #[cfg(not(target_os = "macos"))]
        {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.contains("ShardX") {
                let renamed = path.with_file_name(name.replace("ShardX", "niuniu"));
                fs::rename(&path, &renamed)
                    .with_context(|| format!("rename browser component {}", path.display()))?;
            }
        }
    }
    Ok(())
}

#[cfg(any(windows, test))]
fn verify_windows_display_resources(root: &Path) -> Result<()> {
    let bytes =
        fs::read(root.join("chrome.dll")).context("read Windows browser display resources")?;
    ensure!(
        bytes
            .windows(WELCOME_HTML.len())
            .any(|window| window == WELCOME_HTML),
        "Windows browser welcome page was not rebranded"
    );
    let old = utf16("ShardX (", true);
    let new = utf16("niuniu (", true);
    ensure!(
        !bytes.windows(old.len()).any(|window| window == old),
        "Windows browser still has the old profile window title"
    );
    let old_plain_title = utf16("ShardX\0", true);
    ensure!(
        !bytes
            .windows(old_plain_title.len())
            .any(|window| window == old_plain_title),
        "Windows browser still has the old unqualified window title"
    );
    ensure!(
        bytes.windows(new.len()).any(|window| window == new),
        "Windows browser profile window title was not rebranded"
    );
    Ok(())
}

#[cfg(target_os = "macos")]
fn rebrand_symlink(_path: &Path) -> Result<()> {
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn rebrand_symlink(path: &Path) -> Result<()> {
    use std::os::unix::fs::symlink;
    let target = fs::read_link(path)?;
    let target_text = target.to_string_lossy();
    if target_text.contains("ShardX") {
        let replacement = PathBuf::from(target_text.replace("ShardX", "niuniu"));
        fs::remove_file(path)?;
        symlink(replacement, path)
            .with_context(|| format!("update browser symlink {}", path.display()))?;
    }
    Ok(())
}

#[cfg(windows)]
fn rebrand_symlink(path: &Path) -> Result<()> {
    use std::os::windows::fs::{symlink_dir, symlink_file};
    let target = fs::read_link(path)?;
    let target_text = target.to_string_lossy();
    if target_text.contains("ShardX") {
        let replacement = PathBuf::from(target_text.replace("ShardX", "niuniu"));
        let metadata = fs::metadata(path);
        let is_dir = metadata.map(|m| m.is_dir()).unwrap_or(false);
        fs::remove_file(path)?;
        if is_dir {
            symlink_dir(replacement, path)?;
        } else {
            symlink_file(replacement, path)?;
        }
    }
    Ok(())
}

fn patch_file(root: &Path, path: &Path) -> Result<bool> {
    let extension = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if extension == "icns" {
        return replace_file(path, PRODUCT_ICON_ICNS);
    }
    if extension == "plist" {
        return patch_plist(path);
    }
    if extension == "pak" {
        return patch_data_pack(path, root);
    }

    let mut bytes =
        fs::read(path).with_context(|| format!("read browser executable {}", path.display()))?;
    if is_macho(&bytes) || bytes.starts_with(b"MZ") {
        let changed = if bytes.starts_with(b"MZ") {
            pe::patch_display_resources(&mut bytes)
                .with_context(|| format!("patch browser PE resources {}", path.display()))?
        } else {
            patch_macho_display_resources(&mut bytes)
        };
        if changed {
            fs::write(path, &bytes)
                .with_context(|| format!("write browser display resources {}", path.display()))?;
        }
        #[cfg(windows)]
        if extension == "exe" {
            update_windows_icon(path, PRODUCT_ICON_ICO)?;
            return Ok(true);
        }
        return Ok(changed);
    }

    #[cfg(target_os = "macos")]
    if extension == "app" {
        return Ok(false);
    }

    if !TEXT_RESOURCE_EXTENSIONS.contains(&extension.as_str()) {
        return Ok(false);
    }
    let Ok(mut text) = fs::read_to_string(path) else {
        return Ok(false);
    };
    let original = text.clone();
    text = text.replace("ShardX", "niuniu");
    if text == original {
        return Ok(false);
    }
    fs::write(path, text.as_bytes())
        .with_context(|| format!("write browser text resource {}", path.display()))?;
    Ok(true)
}

fn patch_plist(path: &Path) -> Result<bool> {
    let mut text = String::from_utf8(
        fs::read(path).with_context(|| format!("read browser plist {}", path.display()))?,
    )
    .context("browser plist is not UTF-8")?;
    let original = text.clone();
    for key in ["CFBundleDisplayName", "CFBundleName"] {
        let needle = format!("<key>{key}</key>\n\t<string>ShardX");
        let replacement = format!("<key>{key}</key>\n\t<string>niuniu");
        text = text.replace(&needle, &replacement);
    }
    if text != original {
        fs::write(path, text.as_bytes())
            .with_context(|| format!("write browser plist {}", path.display()))?;
    }
    Ok(text != original)
}

fn is_macho(bytes: &[u8]) -> bool {
    matches!(
        bytes.get(..4),
        Some([0xcf, 0xfa, 0xed, 0xfe])
            | Some([0xfe, 0xed, 0xfa, 0xcf])
            | Some([0xce, 0xfa, 0xed, 0xfe])
            | Some([0xfe, 0xed, 0xfa, 0xce])
            | Some([0xca, 0xfe, 0xba, 0xbe])
            | Some([0xbe, 0xba, 0xfe, 0xca])
    )
}

fn patch_macho_display_resources(bytes: &mut [u8]) -> bool {
    if bytes.get(..4) != Some(&[0xcf, 0xfa, 0xed, 0xfe]) {
        return false;
    }
    let ncmds = read_u32(bytes, 16, true).unwrap_or(0) as usize;
    let sizeofcmds = read_u32(bytes, 20, true).unwrap_or(0) as usize;
    let mut at = 32usize;
    let end = at.saturating_add(sizeofcmds).min(bytes.len());
    let mut changed = false;
    for _ in 0..ncmds {
        if at + 8 > end {
            break;
        }
        let command = read_u32(bytes, at, true).unwrap_or(0);
        let size = read_u32(bytes, at + 4, true).unwrap_or(0) as usize;
        if size < 8 || at + size > end {
            break;
        }
        if command == 0x19 && size >= 72 {
            let section_count = read_u32(bytes, at + 64, true).unwrap_or(0) as usize;
            for index in 0..section_count {
                let section = at + 72 + index * 80;
                if section + 80 > at + size {
                    continue;
                }
                let name = &bytes[section..section + 16];
                let is_const = name == b"__const\0\0\0\0\0\0\0\0\0";
                let is_ustring = name == b"__ustring\0\0\0\0\0\0\0";
                if !is_const && !is_ustring {
                    continue;
                }
                let length = read_u64(bytes, section + 40, true).unwrap_or(0) as usize;
                let offset = read_u32(bytes, section + 48, true).unwrap_or(0) as usize;
                if let Some(content) = bytes.get_mut(offset..offset.saturating_add(length)) {
                    if is_const {
                        changed |= replace_welcome(content);
                    } else {
                        // The profile window title is an Objective-C UTF-16
                        // display literal. Preserve its length, and never
                        // rewrite executable names, load commands or pointers.
                        changed |= replace_window_title(content);
                    }
                }
            }
        }
        at += size;
    }
    changed
}

fn read_u64(bytes: &[u8], at: usize, little: bool) -> Result<u64> {
    let raw: [u8; 8] = bytes
        .get(at..at + 8)
        .context("truncated integer")?
        .try_into()?;
    Ok(if little {
        u64::from_le_bytes(raw)
    } else {
        u64::from_be_bytes(raw)
    })
}

fn replace_window_title(content: &mut [u8]) -> bool {
    let mut changed = false;
    for (old, new) in [
        (utf16("ShardX (", true), utf16("niuniu (", true)),
        (utf16("ShardX\0", true), utf16("niuniu\0", true)),
    ] {
        if content.windows(old.len()).any(|window| window == old) {
            replace_all(content, &old, &new);
            changed = true;
        }
    }
    changed
}

fn replace_welcome(section: &mut [u8]) -> bool {
    let marker = b"<!doctype html>";
    // The published Windows engine now calls its built-in start page
    // ShardBrowser. Match only these known page titles, still within one
    // complete NUL-terminated HTML literal.
    let titles: &[&[u8]] = &[
        b"<title>ShardX Browser</title>",
        b"<title>ShardBrowser</title>",
    ];
    let mut changed = false;
    // These sections contain many independent NUL-terminated constants. The
    // engine's welcome page uses a lowercase doctype; searching backwards for
    // an uppercase one used to pick an unrelated PDF document and erase the
    // startup constants between them. Never match across a string boundary.
    for bounded in section.split_inclusive_mut(|byte| *byte == 0) {
        if !bounded.ends_with(&[0]) {
            continue;
        }
        let literal_len = bounded.len() - 1;
        let literal = &mut bounded[..literal_len];
        let Some(start) = literal.iter().position(|byte| !byte.is_ascii_whitespace()) else {
            continue;
        };
        let end = literal
            .iter()
            .rposition(|byte| !byte.is_ascii_whitespace())
            .unwrap()
            + 1;
        let document = &mut literal[start..end];
        if document.len() < WELCOME_HTML.len()
            || !document[..marker.len()].eq_ignore_ascii_case(marker)
            || !document.ends_with(b"</html>")
            || !titles
                .iter()
                .any(|title| document.windows(title.len()).any(|window| window == *title))
        {
            continue;
        }
        document.fill(0);
        document[..WELCOME_HTML.len()].copy_from_slice(WELCOME_HTML);
        changed = true;
    }
    changed
}

fn replace_file(path: &Path, contents: &[u8]) -> Result<bool> {
    if fs::read(path).ok().as_deref() == Some(contents) {
        return Ok(false);
    }
    fs::write(path, contents)
        .with_context(|| format!("replace browser icon {}", path.display()))?;
    Ok(true)
}

fn replace_brand_bytes(bytes: &mut [u8]) {
    replace_all(bytes, BRAND, REPLACEMENT);
    replace_all(bytes, &utf16("ShardX", true), &utf16("niuniu", true));
    replace_all(bytes, &utf16("ShardX", false), &utf16("niuniu", false));
}

fn utf16(value: &str, little_endian: bool) -> Vec<u8> {
    value
        .encode_utf16()
        .flat_map(|unit| {
            if little_endian {
                unit.to_le_bytes()
            } else {
                unit.to_be_bytes()
            }
        })
        .collect()
}

fn replace_all(bytes: &mut [u8], from: &[u8], to: &[u8]) {
    if from.is_empty() || from.len() != to.len() || bytes.len() < from.len() {
        return;
    }
    let mut start = 0;
    while let Some(relative) = bytes[start..]
        .windows(from.len())
        .position(|window| window == from)
    {
        let at = start + relative;
        bytes[at..at + to.len()].copy_from_slice(to);
        start = at + to.len();
    }
}

fn patch_data_pack(path: &Path, app_root: &Path) -> Result<bool> {
    let original = fs::read(path)
        .with_context(|| format!("read Chromium resource pack {}", path.display()))?;
    let mut pack = DataPack::parse(&original)
        .with_context(|| format!("parse Chromium resource pack {}", path.display()))?;
    let is_main_resources =
        path.file_name().and_then(|name| name.to_str()) == Some("resources.pak");
    let icon = if is_main_resources {
        Some(make_icon_pngs()?)
    } else {
        None
    };
    let mut changed = false;
    for (id, data) in pack.resources.iter_mut() {
        let mut was_gzip = false;
        let mut decoded = if data.starts_with(&[0x1f, 0x8b]) {
            let mut decoder = GzDecoder::new(data.as_slice());
            let mut value = Vec::new();
            match decoder.read_to_end(&mut value) {
                Ok(_) => {
                    was_gzip = true;
                    value
                }
                Err(_) => data.clone(),
            }
        } else {
            data.clone()
        };
        let before = decoded.clone();
        replace_brand_bytes(&mut decoded);
        if let Some(icons) = &icon {
            if let Some(replacement) = icons.get(id) {
                if decoded.starts_with(b"\x89PNG\r\n\x1a\n") {
                    decoded = replacement.clone();
                }
            }
        }
        if decoded != before {
            if was_gzip {
                let mut encoder = GzBuilder::new()
                    .mtime(0)
                    .operating_system(255)
                    .write(Vec::new(), Compression::default());
                encoder.write_all(&decoded)?;
                *data = encoder.finish()?;
            } else {
                *data = decoded;
            }
            changed = true;
        }
    }
    if !changed {
        return Ok(false);
    }
    let rebuilt = pack.write()?;
    let tmp = path.with_extension("pak.niuniu-tmp");
    fs::write(&tmp, rebuilt)?;
    fs::rename(&tmp, path)
        .with_context(|| format!("install rebranded resource pack {}", path.display()))?;
    let _ = app_root;
    Ok(true)
}

fn make_icon_pngs() -> Result<HashMap<u16, Vec<u8>>> {
    let source = Pixmap::decode_png(PRODUCT_ICON_PNG).context("decode niuniu app icon")?;
    let mut result = HashMap::new();
    for &(id, size) in PRODUCT_PNGS {
        let mut target = Pixmap::new(size, size).context("allocate Chromium product icon")?;
        let paint = PixmapPaint {
            quality: FilterQuality::Bicubic,
            ..Default::default()
        };
        target.draw_pixmap(
            0,
            0,
            source.as_ref(),
            &paint,
            Transform::from_scale(
                size as f32 / source.width() as f32,
                size as f32 / source.height() as f32,
            ),
            None,
        );
        result.insert(
            id,
            target
                .encode_png()
                .context("encode Chromium product icon")?,
        );
    }
    Ok(result)
}

struct DataPack {
    version: u32,
    encoding: u8,
    resources: BTreeMap<u16, Vec<u8>>,
}

impl DataPack {
    fn parse(bytes: &[u8]) -> Result<Self> {
        ensure!(bytes.len() >= 9, "resource pack header is truncated");
        let version = read_u32(bytes, 0, true)?;
        let (encoding, count, alias_count, header) = match version {
            4 => (bytes[8], read_u32(bytes, 4, true)? as usize, 0usize, 9usize),
            5 => (
                bytes[4],
                read_u16(bytes, 8, true)? as usize,
                read_u16(bytes, 10, true)? as usize,
                12usize,
            ),
            _ => bail!("unsupported Chromium resource pack version {version}"),
        };
        ensure!(count <= u16::MAX as usize, "too many Chromium resources");
        let entries_len = (count + 1)
            .checked_mul(6)
            .context("resource index overflow")?;
        let alias_start = header
            .checked_add(entries_len)
            .context("resource header overflow")?;
        ensure!(
            alias_start + alias_count * 4 <= bytes.len(),
            "resource index is truncated"
        );
        let mut resources = BTreeMap::new();
        let mut ordered_ids = Vec::with_capacity(count);
        for i in 0..count {
            let at = header + i * 6;
            let id = read_u16(bytes, at, true)?;
            let start = read_u32(bytes, at + 2, true)? as usize;
            let end = read_u32(bytes, at + 8, true)? as usize;
            ensure!(
                start <= end && end <= bytes.len(),
                "resource {id} has invalid bounds"
            );
            ordered_ids.push(id);
            resources.insert(id, bytes[start..end].to_vec());
        }
        if version == 5 {
            for i in 0..alias_count {
                let at = alias_start + i * 4;
                let id = read_u16(bytes, at, true)?;
                let index = read_u16(bytes, at + 2, true)? as usize;
                let source = *ordered_ids
                    .get(index)
                    .context("resource alias points outside index")?;
                resources.insert(
                    id,
                    resources
                        .get(&source)
                        .context("resource alias source missing")?
                        .clone(),
                );
            }
        }
        Ok(Self {
            version,
            encoding,
            resources,
        })
    }

    fn write(self) -> Result<Vec<u8>> {
        if self.version == 4 {
            return write_v4(self.encoding, self.resources);
        }
        write_v5(self.encoding, self.resources)
    }
}

fn write_v4(encoding: u8, resources: BTreeMap<u16, Vec<u8>>) -> Result<Vec<u8>> {
    ensure!(
        resources.len() <= u16::MAX as usize,
        "too many resources for v4 pack"
    );
    let count = resources.len();
    let mut output = Vec::new();
    output.extend_from_slice(&4u32.to_le_bytes());
    output.extend_from_slice(&(count as u32).to_le_bytes());
    output.push(encoding);
    let mut offset = 9usize + (count + 1) * 6;
    for (&id, data) in &resources {
        output.extend_from_slice(&id.to_le_bytes());
        output.extend_from_slice(&(offset as u32).to_le_bytes());
        offset = offset
            .checked_add(data.len())
            .context("resource pack exceeds 4GB")?;
    }
    output.extend_from_slice(&0u16.to_le_bytes());
    output.extend_from_slice(&(offset as u32).to_le_bytes());
    for data in resources.values() {
        output.extend_from_slice(data);
    }
    Ok(output)
}

fn write_v5(encoding: u8, resources: BTreeMap<u16, Vec<u8>>) -> Result<Vec<u8>> {
    let mut unique = Vec::<(u16, Vec<u8>)>::new();
    let mut payload_index = HashMap::<Vec<u8>, u16>::new();
    let mut aliases = Vec::<(u16, u16)>::new();
    for (id, data) in resources {
        if let Some(index) = payload_index.get(&data) {
            aliases.push((id, *index));
        } else {
            let index = u16::try_from(unique.len()).context("too many unique resources")?;
            payload_index.insert(data.clone(), index);
            unique.push((id, data));
        }
    }
    ensure!(
        unique.len() + aliases.len() <= u16::MAX as usize,
        "too many resources for v5 pack"
    );
    let mut offset = 12usize + (unique.len() + 1) * 6 + aliases.len() * 4;
    let mut output =
        Vec::with_capacity(offset + unique.iter().map(|(_, data)| data.len()).sum::<usize>());
    output.extend_from_slice(&5u32.to_le_bytes());
    output.push(encoding);
    output.extend_from_slice(&[0; 3]);
    output.extend_from_slice(&(unique.len() as u16).to_le_bytes());
    output.extend_from_slice(&(aliases.len() as u16).to_le_bytes());
    for (id, data) in &unique {
        output.extend_from_slice(&id.to_le_bytes());
        output.extend_from_slice(
            &u32::try_from(offset)
                .context("resource pack exceeds 4GB")?
                .to_le_bytes(),
        );
        offset = offset
            .checked_add(data.len())
            .context("resource pack exceeds 4GB")?;
    }
    output.extend_from_slice(&0u16.to_le_bytes());
    output.extend_from_slice(
        &u32::try_from(offset)
            .context("resource pack exceeds 4GB")?
            .to_le_bytes(),
    );
    for (id, index) in aliases {
        output.extend_from_slice(&id.to_le_bytes());
        output.extend_from_slice(&index.to_le_bytes());
    }
    for (_, data) in unique {
        output.extend_from_slice(&data);
    }
    Ok(output)
}

fn read_u16(bytes: &[u8], at: usize, little: bool) -> Result<u16> {
    let raw: [u8; 2] = bytes
        .get(at..at + 2)
        .context("truncated integer")?
        .try_into()?;
    Ok(if little {
        u16::from_le_bytes(raw)
    } else {
        u16::from_be_bytes(raw)
    })
}
fn read_u32(bytes: &[u8], at: usize, little: bool) -> Result<u32> {
    let raw: [u8; 4] = bytes
        .get(at..at + 4)
        .context("truncated integer")?
        .try_into()?;
    Ok(if little {
        u32::from_le_bytes(raw)
    } else {
        u32::from_be_bytes(raw)
    })
}

#[cfg(target_os = "macos")]
fn prepare_macos_bundle(root: &Path) -> Result<std::path::PathBuf> {
    let branded = root.join("niuniu.app");
    let original = root.join("ShardX.app");
    if !branded.exists() && original.is_dir() {
        // The outer application name is displayed by Dock/Launch Services.
        // Keep all Chromium executable and Framework names inside unchanged.
        fs::rename(&original, &branded).context("rename browser application to niuniu")?;
    }
    ensure!(branded.is_dir(), "niuniu browser app bundle is missing");
    Ok(branded)
}

#[cfg(target_os = "macos")]
fn install_macos_dock_tile_plugin(app: &Path) -> Result<()> {
    const PLUGIN_NAME: &str = "ShardXDockBadge.docktileplugin";
    const PLUGIN_SOURCE: &[u8] = include_bytes!("../resources/ShardXDockBadge.m");
    const PLUGIN_INFO: &[u8] = include_bytes!("../resources/ShardXDockBadge-Info.plist");

    let app_info = app.join("Contents/Info.plist");
    let existing = std::process::Command::new("/usr/libexec/PlistBuddy")
        .args(["-c", "Print :NSDockTilePlugIn"])
        .arg(&app_info)
        .output()
        .context("read browser Dock tile plugin setting")?;
    if existing.status.success() {
        let current = String::from_utf8_lossy(&existing.stdout).trim().to_string();
        if current != PLUGIN_NAME {
            eprintln!("[niuniu] keeping existing Dock tile plugin {current}");
            return Ok(());
        }
    } else {
        let inserted = std::process::Command::new("/usr/libexec/PlistBuddy")
            .args(["-c", &format!("Add :NSDockTilePlugIn string {PLUGIN_NAME}")])
            .arg(&app_info)
            .output()
            .context("configure browser Dock tile plugin")?;
        ensure!(inserted.status.success(), "could not configure browser Dock tile plugin: {}", String::from_utf8_lossy(&inserted.stderr).trim());
    }

    let plugin_contents = app
        .join("Contents/PlugIns")
        .join(PLUGIN_NAME)
        .join("Contents");
    let macos_dir = plugin_contents.join("MacOS");
    fs::create_dir_all(&macos_dir).context("create browser Dock tile plugin bundle")?;
    fs::write(plugin_contents.join("Info.plist"), PLUGIN_INFO)
        .context("write browser Dock tile plugin manifest")?;
    let executable = macos_dir.join("ShardXDockBadge");
    let mut compiler = std::process::Command::new("clang")
        .args([
            "-dynamiclib",
            "-fobjc-arc",
            "-mmacosx-version-min=11.0",
            "-framework",
            "AppKit",
            "-framework",
            "Foundation",
            "-o",
        ])
        .arg(&executable)
        .args(["-x", "objective-c", "-"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .context("compile browser Dock tile plugin")?;
    compiler
        .stdin
        .take()
        .context("open Dock tile plugin compiler input")?
        .write_all(PLUGIN_SOURCE).context("write Dock tile plugin source")?;
    let output = compiler.wait_with_output().context("finish Dock tile plugin compiler")?;
    ensure!(output.status.success(), "Dock tile plugin compilation failed: {}", String::from_utf8_lossy(&output.stderr).trim());
    Ok(())
}

fn sign_macos_bundle(app: &Path) -> Result<()> {
    let output = std::process::Command::new("codesign")
        .args([
            "--force",
            "--deep",
            "--sign",
            "-",
            "--preserve-metadata=entitlements,flags,requirements",
        ])
        .arg(app)
        .output()
        .context("launch codesign for niuniu browser")?;
    ensure!(
        output.status.success(),
        "codesign failed for niuniu browser: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    let output = std::process::Command::new("codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(app)
        .output()
        .context("verify niuniu browser signature")?;
    ensure!(
        output.status.success(),
        "niuniu browser signature verification failed: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(())
}

#[cfg(windows)]
fn update_windows_icon(executable: &Path, ico: &[u8]) -> Result<()> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn BeginUpdateResourceW(file: *const u16, delete_existing: i32) -> *mut c_void;
        fn UpdateResourceW(
            update: *mut c_void,
            kind: *const u16,
            name: *const u16,
            language: u16,
            data: *const c_void,
            length: u32,
        ) -> i32;
        fn EndUpdateResourceW(update: *mut c_void, discard: i32) -> i32;
    }
    let (reserved, kind, count) = (
        u16::from_le_bytes([ico[0], ico[1]]),
        u16::from_le_bytes([ico[2], ico[3]]),
        u16::from_le_bytes([ico[4], ico[5]]),
    );
    ensure!(
        reserved == 0 && kind == 1 && count > 0 && ico.len() >= 6 + count as usize * 16,
        "invalid niuniu ICO resource"
    );
    let wide = executable
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let mut group = Vec::with_capacity(6 + count as usize * 14);
    group.extend_from_slice(&ico[..6]);
    let update = unsafe { BeginUpdateResourceW(wide.as_ptr(), 0) };
    ensure!(
        !update.is_null(),
        "cannot open Windows browser icon resource: {}",
        executable.display()
    );
    let result = (|| -> Result<()> {
        for i in 0..count as usize {
            let at = 6 + i * 16;
            let width = ico[at];
            let height = ico[at + 1];
            let colors = ico[at + 2];
            let reserved = ico[at + 3];
            let planes = u16::from_le_bytes([ico[at + 4], ico[at + 5]]);
            let depth = u16::from_le_bytes([ico[at + 6], ico[at + 7]]);
            let length = u32::from_le_bytes(ico[at + 8..at + 12].try_into()?);
            let offset = u32::from_le_bytes(ico[at + 12..at + 16].try_into()?) as usize;
            let end = offset
                .checked_add(length as usize)
                .context("ICO image range overflow")?;
            let data = ico.get(offset..end).context("ICO image is truncated")?;
            let id = 0x7000u16 + i as u16;
            let resource = std::ptr::without_provenance::<u16>(3);
            let name = std::ptr::without_provenance::<u16>(id as usize);
            ensure!(
                unsafe { UpdateResourceW(update, resource, name, 0, data.as_ptr().cast(), length) }
                    != 0,
                "cannot add niuniu icon image to {}",
                executable.display()
            );
            group.extend_from_slice(&[width, height, colors, reserved]);
            group.extend_from_slice(&planes.to_le_bytes());
            group.extend_from_slice(&depth.to_le_bytes());
            group.extend_from_slice(&length.to_le_bytes());
            group.extend_from_slice(&id.to_le_bytes());
        }
        let kind = std::ptr::without_provenance::<u16>(14);
        for id in [1u16, 32512u16] {
            let name = std::ptr::without_provenance::<u16>(id as usize);
            ensure!(
                unsafe {
                    UpdateResourceW(
                        update,
                        kind,
                        name,
                        0,
                        group.as_ptr().cast(),
                        group.len() as u32,
                    )
                } != 0,
                "cannot set niuniu Windows application icon"
            );
        }
        Ok(())
    })();
    let end = unsafe { EndUpdateResourceW(update, i32::from(result.is_err())) };
    ensure!(
        end != 0,
        "cannot finish Windows icon update for {}",
        executable.display()
    );
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[cfg(target_os = "macos")]
    #[test]
    fn browser_dock_badge_plugin_compiles_and_is_registered_in_the_bundle() {
        let root = std::env::temp_dir()
            .join(format!("niuniu-dock-plugin-test-{}", uuid::Uuid::new_v4()));
        let app = root.join("niuniu.app");
        let contents = app.join("Contents");
        fs::create_dir_all(&contents).unwrap();
        fs::write(
            contents.join("Info.plist"),
            br#"<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.niuniu.browser</string></dict></plist>"#,
        )
        .unwrap();

        install_macos_dock_tile_plugin(&app).unwrap();
        let plugin = contents.join(
            "PlugIns/ShardXDockBadge.docktileplugin/Contents/MacOS/ShardXDockBadge",
        );
        assert!(plugin.is_file());
        let setting = std::process::Command::new("/usr/libexec/PlistBuddy")
            .args(["-c", "Print :NSDockTilePlugIn"])
            .arg(contents.join("Info.plist"))
            .output()
            .unwrap();
        assert!(setting.status.success());
        assert_eq!(
            String::from_utf8_lossy(&setting.stdout).trim(),
            "ShardXDockBadge.docktileplugin"
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn png_icon_resource_is_replaced_and_pack_round_trips() {
        let icons = make_icon_pngs().unwrap();
        let pack = DataPack {
            version: 5,
            encoding: 1,
            resources: BTreeMap::from([
                (336, PRODUCT_ICON_PNG.to_vec()),
                (14150, b"ShardX".to_vec()),
                (14151, b"Shared".to_vec()),
            ]),
        };
        let mut updated = pack;
        updated.resources.insert(336, icons[&336].clone());
        replace_brand_bytes(updated.resources.get_mut(&14150).unwrap());
        let rebuilt = updated.write().unwrap();
        let parsed = DataPack::parse(&rebuilt).unwrap();
        assert!(parsed.resources[&336].starts_with(b"\x89PNG\r\n\x1a\n"));
        assert_eq!(parsed.resources[&14150], b"niuniu");
        assert_eq!(parsed.resources[&14151], b"Shared");
    }

    #[test]
    fn compiled_macho_assets_are_never_rewritten() {
        let path =
            std::env::temp_dir().join(format!("niuniu-macho-safe-{}.bin", uuid::Uuid::new_v4()));
        let mut executable = b"\xcf\xfa\xed\xfe".to_vec();
        executable.extend_from_slice(b"ShardX");
        fs::write(&path, &executable).unwrap();

        assert!(!patch_file(Path::new("."), &path).unwrap());
        assert_eq!(fs::read(&path).unwrap(), executable);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn only_known_text_resources_receive_brand_replacements() {
        let dir = std::env::temp_dir().join(format!("niuniu-text-safe-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let text = dir.join("page.html");
        let binary = dir.join("payload.bin");
        fs::write(&text, b"<title>ShardX</title>").unwrap();
        fs::write(&binary, b"ShardX\0\xff").unwrap();

        assert!(patch_file(&dir, &text).unwrap());
        assert_eq!(fs::read(&text).unwrap(), b"<title>niuniu</title>");
        assert!(!patch_file(&dir, &binary).unwrap());
        assert_eq!(fs::read(&binary).unwrap(), b"ShardX\0\xff");

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn welcome_replacement_stays_inside_the_embedded_page() {
        let prefix =
            b"prefix\0<!DOCTYPE html><html><title>PDF viewer</title></html>\0profile.last_used\0";
        let mut section = prefix.to_vec();
        section.extend_from_slice(b"<!doctype html><html><title>ShardX Browser</title><a href=\"https://proxyshard.com\">ProxyShard</a>");
        section.extend(std::iter::repeat_n(b' ', WELCOME_HTML.len()));
        section.extend_from_slice(b"</html>\n\0suffix\0");
        let original = section.clone();
        let page_end = section.len() - b"suffix\0".len();

        assert!(replace_welcome(&mut section));
        assert_eq!(section.len(), original.len());
        assert_eq!(&section[..prefix.len()], prefix);
        assert_eq!(&section[page_end..], &original[page_end..]);
        assert_eq!(
            &section[prefix.len()..prefix.len() + WELCOME_HTML.len()],
            WELCOME_HTML
        );
        assert!(!section
            .windows(14)
            .any(|window| window == b"proxyshard.com"));
        assert!(!replace_welcome(&mut section));
    }

    #[test]
    fn welcome_replacement_accepts_shardbrowser_start_page() {
        // The current Windows CDN archive uses this title and start-page
        // preamble instead of the older "ShardX Browser" welcome page.
        let prefix = b"profile.last_used\0unrelated constant\0";
        let suffix = b"\0next startup constant\0";
        let mut section = prefix.to_vec();
        section.extend_from_slice(b"<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>ShardBrowser</title>\n<style>\n/* ShardX start page (chrome://shardx). */\n</style>\n</head><body>");
        section.extend(std::iter::repeat_n(b' ', WELCOME_HTML.len()));
        section.extend_from_slice(b"</body>\n</html>\n");
        section.extend_from_slice(suffix);
        let original_size = section.len();
        let suffix_at = section.len() - suffix.len();

        assert!(replace_welcome(&mut section));
        assert_eq!(section.len(), original_size);
        assert_eq!(&section[..prefix.len()], prefix);
        assert_eq!(&section[suffix_at..], suffix);
        assert_eq!(
            &section[prefix.len()..prefix.len() + WELCOME_HTML.len()],
            WELCOME_HTML
        );
        assert!(!replace_welcome(&mut section));
    }

    #[test]
    fn welcome_replacement_rejects_unrelated_complete_html_page() {
        let mut section = b"<!doctype html><html><title>Other Browser</title><body>".to_vec();
        section.extend(std::iter::repeat_n(b' ', WELCOME_HTML.len()));
        section.extend_from_slice(b"</body></html>\0");
        let original = section.clone();

        assert!(!replace_welcome(&mut section));
        assert_eq!(section, original);
    }

    #[test]
    fn welcome_replacement_does_not_cross_string_boundaries() {
        for value in [
            b"<!DOCTYPE html><html>PDF\0profile.last_used\0ShardX Browser\0</html>\0".as_slice(),
            b"<!DOCTYPE html><html><title>ShardX Browser</title>\0profile.last_used\0</html>\0"
                .as_slice(),
        ] {
            let mut section = value.to_vec();
            let closing = section.windows(7).position(|w| w == b"</html>").unwrap();
            section.splice(
                closing..closing,
                std::iter::repeat_n(b' ', WELCOME_HTML.len()),
            );
            let original = section.clone();
            assert!(!replace_welcome(&mut section));
            assert_eq!(section, original);
        }
    }

    #[test]
    fn welcome_replacement_skips_unrelated_title_and_handles_multiple_pages() {
        let mut section = b"ShardX Browser\0<!DOCTYPE html><html>PDF</html>\0".to_vec();
        let prefix = section.clone();
        let mut page = b"<!DOCTYPE html><html><title>ShardX Browser</title>".to_vec();
        page.extend(std::iter::repeat_n(b' ', WELCOME_HTML.len()));
        page.extend_from_slice(b"</html>\0");
        section.extend_from_slice(&page);
        section.extend_from_slice(&page);

        assert!(replace_welcome(&mut section));
        assert_eq!(&section[..prefix.len()], prefix);
        for start in [prefix.len(), prefix.len() + page.len()] {
            assert_eq!(&section[start..start + WELCOME_HTML.len()], WELCOME_HTML);
        }
    }

    #[test]
    fn welcome_replacement_rejects_short_or_incomplete_documents() {
        let mut section = b"<!doctype html><html><title>ShardX Browser</title></html>\0".to_vec();
        let original = section.clone();
        assert!(!replace_welcome(&mut section));
        assert_eq!(section, original);

        let mut section = b"<!doctype html><html><title>ShardX Browser</title>".to_vec();
        section.extend(std::iter::repeat_n(b' ', WELCOME_HTML.len()));
        let original = section.clone();
        assert!(!replace_welcome(&mut section));
        assert_eq!(section, original);
    }

    #[test]
    fn windows_window_titles_replace_plain_and_profile_names() {
        let original = utf16("ShardX\0ShardX (Profile 1)\0ShardX Browser\0", true);
        let mut updated = original;

        assert!(replace_window_title(&mut updated));
        assert_eq!(
            updated,
            utf16("niuniu\0niuniu (Profile 1)\0ShardX Browser\0", true)
        );
    }

    #[test]
    fn windows_display_verification_rejects_plain_shardx_title() {
        let root = std::env::temp_dir().join(format!(
            "niuniu-windows-brand-verify-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&root).unwrap();
        let mut chrome = WELCOME_HTML.to_vec();
        chrome.extend_from_slice(&utf16("niuniu (Profile 1)\0ShardX\0", true));
        fs::write(root.join("chrome.dll"), chrome).unwrap();

        let error = verify_windows_display_resources(&root).unwrap_err();
        assert!(error.to_string().contains("unqualified window title"));

        fs::remove_dir_all(root).unwrap();
    }

    /// Run with NIUNIU_BROWSER_FIXTURE pointing at a disposable Chromium app
    /// copy to exercise the full native bundle patch without touching runtime
    /// data in unit tests or CI.
    #[test]
    #[ignore = "requires a disposable extracted Chromium app bundle"]
    fn rebrand_disposable_browser_bundle() {
        let root = std::env::var_os("NIUNIU_BROWSER_FIXTURE").expect("set NIUNIU_BROWSER_FIXTURE");
        let root = PathBuf::from(root);
        let mut patched = 0;
        patch_tree(&root, &root, &mut patched).unwrap();
        #[cfg(target_os = "macos")]
        {
            if root.join("chrome.dll").is_file() {
                verify_windows_display_resources(&root).unwrap();
                assert!(patched > 0);
                return;
            }
            let app = prepare_macos_bundle(&root).unwrap();
            let versions = app.join("Contents/Frameworks/ShardX Framework.framework/Versions");
            let framework = fs::read_dir(&versions)
                .unwrap()
                .filter_map(std::result::Result::ok)
                .map(|entry| entry.path().join("ShardX Framework"))
                .find(|path| path.is_file())
                .expect("framework binary is missing from the disposable browser bundle");
            let data = fs::read(&framework).unwrap();
            assert!(!data
                .windows(b"ShardX Browser".len())
                .any(|w| w == b"ShardX Browser"));
            assert!(data
                .windows(b"Your browser workspace is ready.".len())
                .any(|w| w == b"Your browser workspace is ready."));
            let old_title = utf16("ShardX (", true);
            let new_title = utf16("niuniu (", true);
            assert!(!data.windows(old_title.len()).any(|w| w == old_title));
            assert!(data.windows(new_title.len()).any(|w| w == new_title));
            assert!(app.join("Contents/MacOS/ShardX").is_file());
            sign_macos_bundle(&app).unwrap();
        }
        #[cfg(windows)]
        verify_windows_display_resources(&root).unwrap();
        assert!(patched > 0);
    }
}
