//! Windows branding is confined to read-only display data and VERSIONINFO.
//! Instructions, imports, exports, relocations and executable paths stay intact.

use super::{read_u16, read_u32, replace_all, replace_welcome, replace_window_title, utf16};
use anyhow::{ensure, Context, Result};
use std::ops::Range;

struct Section {
    name: [u8; 8],
    rva: usize,
    raw: Range<usize>,
    flags: u32,
}

fn map_rva(sections: &[Section], rva: usize, size: usize) -> Result<Range<usize>> {
    for section in sections {
        if let Some(delta) = rva.checked_sub(section.rva) {
            if delta
                .checked_add(size)
                .is_some_and(|end| end <= section.raw.len())
            {
                let start = section.raw.start + delta;
                return Ok(start..start + size);
            }
        }
    }
    anyhow::bail!("PE resource RVA is outside file-backed sections")
}

pub(super) fn patch_display_resources(bytes: &mut [u8]) -> Result<bool> {
    let pe = read_u32(bytes, 0x3c, true)? as usize;
    ensure!(
        bytes.get(pe..pe + 4) == Some(b"PE\0\0"),
        "invalid PE signature"
    );
    let count = read_u16(bytes, pe + 6, true)? as usize;
    let optional_size = read_u16(bytes, pe + 20, true)? as usize;
    let optional = pe + 24;
    let table = optional
        .checked_add(optional_size)
        .context("PE section table overflow")?;
    ensure!(
        count <= 96 && table + count * 40 <= bytes.len(),
        "invalid PE section table"
    );
    let mut sections = Vec::with_capacity(count);
    for index in 0..count {
        let at = table + index * 40;
        let size = read_u32(bytes, at + 16, true)? as usize;
        let start = read_u32(bytes, at + 20, true)? as usize;
        let end = start
            .checked_add(size)
            .context("PE section range overflow")?;
        ensure!(end <= bytes.len(), "truncated PE section");
        sections.push(Section {
            name: bytes[at..at + 8].try_into()?,
            rva: read_u32(bytes, at + 12, true)? as usize,
            raw: start..end,
            flags: read_u32(bytes, at + 36, true)?,
        });
    }
    let mut changed = false;
    for section in &sections {
        // IMAGE_SCN_CNT_INITIALIZED_DATA | IMAGE_SCN_MEM_READ, with neither
        // IMAGE_SCN_MEM_EXECUTE nor IMAGE_SCN_MEM_WRITE. Do not scan .text.
        if section.name == *b".rdata\0\0"
            && section.flags & 0x4000_0040 == 0x4000_0040
            && section.flags & 0xa000_0000 == 0
        {
            let data = &mut bytes[section.raw.clone()];
            changed |= replace_welcome(data);
            changed |= replace_window_title(data);
        }
    }
    let directory_at = match read_u16(bytes, optional, true)? {
        0x20b => optional + 112,
        0x10b => optional + 96,
        _ => anyhow::bail!("unsupported PE optional header"),
    };
    if directory_at + 24 <= table {
        let rva = read_u32(bytes, directory_at + 16, true)? as usize;
        let size = read_u32(bytes, directory_at + 20, true)? as usize;
        if rva != 0 && size >= 16 {
            let resources = map_rva(&sections, rva, size)?;
            let mut versions = Vec::new();
            for (kind, target) in entries(bytes, resources.clone(), 0)? {
                if kind == 16 && target & 0x8000_0000 != 0 {
                    version_leaves(
                        bytes,
                        resources.clone(),
                        (target & 0x7fff_ffff) as usize,
                        0,
                        &mut versions,
                    )?;
                }
            }
            for (rva, size) in versions {
                let range = map_rva(&sections, rva, size)?;
                changed |= patch_version_block(&mut bytes[range], 0, 0)?;
            }
        }
    }
    Ok(changed)
}

fn entries(bytes: &[u8], resources: Range<usize>, offset: usize) -> Result<Vec<(u32, u32)>> {
    let dir = resources
        .start
        .checked_add(offset)
        .context("PE resource directory overflow")?;
    ensure!(dir + 16 <= resources.end, "truncated PE resource directory");
    let count =
        read_u16(bytes, dir + 12, true)? as usize + read_u16(bytes, dir + 14, true)? as usize;
    ensure!(
        dir + 16 + count * 8 <= resources.end,
        "truncated PE resource entries"
    );
    (0..count)
        .map(|index| {
            let at = dir + 16 + index * 8;
            Ok((read_u32(bytes, at, true)?, read_u32(bytes, at + 4, true)?))
        })
        .collect()
}

fn version_leaves(
    bytes: &[u8],
    resources: Range<usize>,
    offset: usize,
    depth: usize,
    output: &mut Vec<(usize, usize)>,
) -> Result<()> {
    ensure!(
        depth <= 3,
        "PE version resource directory is cyclic or too deep"
    );
    for (_, target) in entries(bytes, resources.clone(), offset)? {
        let relative = (target & 0x7fff_ffff) as usize;
        if target & 0x8000_0000 != 0 {
            version_leaves(bytes, resources.clone(), relative, depth + 1, output)?;
        } else {
            let at = resources
                .start
                .checked_add(relative)
                .context("PE resource entry overflow")?;
            ensure!(
                at + 16 <= resources.end,
                "truncated PE version resource entry"
            );
            output.push((
                read_u32(bytes, at, true)? as usize,
                read_u32(bytes, at + 4, true)? as usize,
            ));
        }
    }
    Ok(())
}

fn align4(value: usize) -> usize {
    (value + 3) & !3
}

fn patch_version_block(bytes: &mut [u8], start: usize, depth: usize) -> Result<bool> {
    ensure!(depth <= 8, "PE VERSIONINFO tree is too deep");
    let size = read_u16(bytes, start, true)? as usize;
    let value_length = read_u16(bytes, start + 2, true)? as usize;
    let text = read_u16(bytes, start + 4, true)? == 1;
    let end = start
        .checked_add(size)
        .context("PE version block overflow")?;
    ensure!(
        size >= 6 && end <= bytes.len(),
        "invalid PE VERSIONINFO block"
    );
    let mut at = start + 6;
    let mut key = Vec::new();
    loop {
        ensure!(at + 2 <= end, "unterminated PE version key");
        let unit = read_u16(bytes, at, true)?;
        at += 2;
        if unit == 0 {
            break;
        }
        key.push(unit);
    }
    let value = align4(at);
    let value_bytes = value_length
        .checked_mul(if text { 2 } else { 1 })
        .context("PE version value overflow")?;
    ensure!(
        value_bytes == 0 || value + value_bytes <= end,
        "truncated PE version value"
    );
    let mut changed = false;
    let key = String::from_utf16(&key).context("invalid PE version key")?;
    if text
        && matches!(
            key.as_str(),
            "FileDescription" | "ProductName" | "ProductShortName"
        )
        && value_bytes > 0
    {
        let data = &mut bytes[value..value + value_bytes];
        let old = utf16("ShardX", true);
        if data.windows(old.len()).any(|window| window == old) {
            replace_all(data, &old, &utf16("niuniu", true));
            changed = true;
        }
    }
    let mut child = align4(value + value_bytes);
    while child + 6 <= end {
        let child_size = read_u16(bytes, child, true)? as usize;
        if child_size == 0 {
            break;
        }
        ensure!(
            child + child_size <= end,
            "PE version child exceeds its parent"
        );
        changed |= patch_version_block(bytes, child, depth + 1)?;
        child = align4(child + child_size);
    }
    Ok(changed)
}
