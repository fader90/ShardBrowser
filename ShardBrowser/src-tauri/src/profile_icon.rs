//! Per-profile window icon: the profile's own name on a platform-shaped badge,
//! so a dozen windows are tellable apart in the Dock, taskbar and Alt-Tab.
//! Composed and cached here; the browser only loads the file.

use ab_glyph::{Font, FontRef, PxScale, ScaleFont};
use anyhow::{Context, Result};
use std::path::{Path, PathBuf};
use tiny_skia::{Color, FillRule, Paint, PathBuilder, Pixmap, Transform};
#[cfg(any(target_os = "windows", test))]
use tiny_skia::{FilterQuality, PixmapPaint};

const FONT: &[u8] = include_bytes!("../assets/NotoSans-Bold.ttf");
const BRAND_ICON: &[u8] = include_bytes!("../resources/browser-icons/icon.png");

/// Rendered at 512 and downscaled by the toolkit.
const SIZE: f32 = 512.0;

/// Per-platform geometry, matching what each shell draws around an icon.
struct Geometry {
    /// Inset from the canvas edge, as a fraction of SIZE.
    margin: f32,
    /// Corner radius as a fraction of SIZE (ignored for the squircle).
    radius: f32,
    squircle: bool,
    shadow: bool,
    outline: bool,
}

const fn geometry() -> Geometry {
    #[cfg(target_os = "macos")]
    {
        Geometry {
            margin: 0.098,
            radius: 0.0,
            squircle: true,
            shadow: true,
            outline: false,
        }
    }
    #[cfg(target_os = "windows")]
    {
        Geometry {
            margin: 0.045,
            radius: 0.115,
            squircle: false,
            shadow: false,
            outline: false,
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Geometry {
            margin: 0.055,
            radius: 0.165,
            squircle: false,
            shadow: false,
            outline: true,
        }
    }
}

/// Superellipse exponent; 5.0 is close to the macOS curve.
const N: f32 = 5.0;

/// Accent for a profile with no colour of its own: derived from the name, so
/// the same profile is always the same colour. It is the only thing still
/// telling profiles apart at 32 px, where no type is legible.
fn accent(name: &str) -> Color {
    let mut h: u64 = 1469598103934665603;
    for b in name.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(1099511628211);
    }
    let hue = (h % 360) as f32;
    let (r, g, b) = hsv_to_rgb(hue, 0.70, 0.86);
    Color::from_rgba8(r, g, b, 255)
}

/// `#rgb` / `#rrggbb`, as the colour picker writes it.
fn parse_hex(raw: &str) -> Option<Color> {
    let h = raw.trim().trim_start_matches('#');
    let (r, g, b) = match h.len() {
        3 => {
            let d = |i: usize| u8::from_str_radix(&h[i..i + 1].repeat(2), 16).ok();
            (d(0)?, d(1)?, d(2)?)
        }
        6 => {
            let d = |i: usize| u8::from_str_radix(&h[i..i + 2], 16).ok();
            (d(0)?, d(2)?, d(4)?)
        }
        _ => return None,
    };
    Some(Color::from_rgba8(r, g, b, 255))
}

fn hsv_to_rgb(h: f32, s: f32, v: f32) -> (u8, u8, u8) {
    let c = v * s;
    let x = c * (1.0 - ((h / 60.0) % 2.0 - 1.0).abs());
    let m = v - c;
    let (r, g, b) = match (h as u32) / 60 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    (
        ((r + m) * 255.0) as u8,
        ((g + m) * 255.0) as u8,
        ((b + m) * 255.0) as u8,
    )
}

fn squircle(cx: f32, cy: f32, a: f32) -> Option<tiny_skia::Path> {
    let mut pb = PathBuilder::new();
    let steps = 720;
    for i in 0..steps {
        let t = std::f32::consts::TAU * (i as f32) / (steps as f32);
        let (st, ct) = t.sin_cos();
        let x = cx + a * ct.abs().powf(2.0 / N) * ct.signum();
        let y = cy + a * st.abs().powf(2.0 / N) * st.signum();
        if i == 0 {
            pb.move_to(x, y);
        } else {
            pb.line_to(x, y);
        }
    }
    pb.close();
    pb.finish()
}

/// Rounded rectangle; tiny-skia has none. Quadratic corners are under a pixel
/// off at 512 px.
fn rounded_rect(l: f32, t: f32, r: f32, b: f32, rad: f32) -> Option<tiny_skia::Path> {
    let mut pb = PathBuilder::new();
    pb.move_to(l + rad, t);
    pb.line_to(r - rad, t);
    pb.quad_to(r, t, r, t + rad);
    pb.line_to(r, b - rad);
    pb.quad_to(r, b, r - rad, b);
    pb.line_to(l + rad, b);
    pb.quad_to(l, b, l, b - rad);
    pb.line_to(l, t + rad);
    pb.quad_to(l, t, l + rad, t);
    pb.close();
    pb.finish()
}

/// The body outline for this platform, plus its bounding box.
fn body_path(g: &Geometry) -> Option<(tiny_skia::Path, (f32, f32, f32, f32))> {
    let m = SIZE * g.margin;
    let (l, t, r, b) = (m, m, SIZE - m, SIZE - m);
    let path = if g.squircle {
        squircle(SIZE / 2.0, SIZE / 2.0, (r - l) / 2.0)?
    } else {
        rounded_rect(l, t, r, b, SIZE * g.radius)?
    };
    Some((path, (l, t, r, b)))
}

/// Wraps `name` to at most `max_lines` and picks the largest size that fits.
fn layout<'a>(
    font: &FontRef<'a>,
    name: &str,
    max_w: f32,
    max_h: f32,
    max_lines: usize,
) -> (f32, Vec<String>) {
    let words: Vec<&str> = name.split_whitespace().collect();
    let words = if words.is_empty() { vec![name] } else { words };

    let mut px = SIZE * 0.21;
    while px > 14.0 {
        let scaled = font.as_scaled(PxScale::from(px));
        let width = |s: &str| -> f32 {
            s.chars()
                .map(|c| scaled.h_advance(scaled.scaled_glyph(c).id))
                .sum()
        };
        let mut lines: Vec<String> = Vec::new();
        let mut cur = String::new();
        for w in &words {
            let cand = if cur.is_empty() {
                w.to_string()
            } else {
                format!("{cur} {w}")
            };
            if width(&cand) <= max_w {
                cur = cand;
            } else {
                if !cur.is_empty() {
                    lines.push(std::mem::take(&mut cur));
                }
                cur = w.to_string();
                // A word wider than the line is ellipsised, not overflowed.
                while !cur.is_empty() && width(&format!("{cur}…")) > max_w {
                    cur.pop();
                }
                if width(w) > max_w {
                    cur.push('…');
                }
            }
        }
        if !cur.is_empty() {
            lines.push(cur);
        }
        if lines.len() <= max_lines && (lines.len() as f32) * px * 1.16 <= max_h {
            return (px, lines);
        }
        px -= 4.0;
    }
    (14.0, vec![name.chars().take(9).collect()])
}

fn draw_text(
    pix: &mut Pixmap,
    font: &FontRef<'_>,
    lines: &[String],
    px: f32,
    cx: f32,
    top: f32,
    color: (u8, u8, u8),
) {
    let scaled = font.as_scaled(PxScale::from(px));
    let mut y = top + scaled.ascent();
    for line in lines {
        let w: f32 = line
            .chars()
            .map(|c| scaled.h_advance(scaled.scaled_glyph(c).id))
            .sum();
        let mut x = cx - w / 2.0;
        for ch in line.chars() {
            let glyph = scaled.scaled_glyph(ch);
            let advance = scaled.h_advance(glyph.id);
            if let Some(outline) = font.outline_glyph(glyph.clone()) {
                let bounds = outline.px_bounds();
                outline.draw(|gx, gy, cov| {
                    if cov <= 0.0 {
                        return;
                    }
                    let px_x = (bounds.min.x + gx as f32 + x) as i32;
                    let px_y = (bounds.min.y + gy as f32 + y) as i32;
                    if px_x < 0 || px_y < 0 {
                        return;
                    }
                    let (w, h) = (pix.width() as i32, pix.height() as i32);
                    if px_x >= w || px_y >= h {
                        return;
                    }
                    // tiny_skia has no glyph rasteriser: ab_glyph gives coverage,
                    // we composite it.
                    let idx = (px_y * w + px_x) as usize * 4;
                    let data = pix.data_mut();
                    let a = cov.clamp(0.0, 1.0);
                    for (i, c) in [color.0, color.1, color.2].iter().enumerate() {
                        let dst = data[idx + i] as f32;
                        data[idx + i] = (dst * (1.0 - a) + (*c as f32) * a) as u8;
                    }
                    let dst_a = data[idx + 3] as f32;
                    data[idx + 3] = (dst_a * (1.0 - a) + 255.0 * a) as u8;
                });
            }
            x += advance;
        }
        y += px * 1.16;
    }
}

/// Composes the icon for `name` in `color` (None = derived from the name) and
/// returns the PNG path, reusing the cached file when neither has changed.
pub fn ensure_icon(cache_dir: &Path, name: &str, color: Option<&str>) -> Result<PathBuf> {
    let key = format!("niu-moumou-a-v4\u{1}{name}\u{1}{}", color.unwrap_or(""));
    let mut h: u64 = 1469598103934665603;
    for b in key.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(1099511628211);
    }
    let dir = cache_dir.join("profile-icons");
    std::fs::create_dir_all(&dir).ok();
    let out = dir.join(format!("{h:016x}.png"));
    if out.exists() {
        return Ok(out);
    }

    let g = geometry();
    let s = SIZE as u32;
    let mut pix = Pixmap::new(s, s).context("allocate pixmap")?;
    let (body, (x0, y0, x1, y1)) = body_path(&g).context("body path")?;
    let cx = (x0 + x1) / 2.0;

    let mut paint = Paint::default();
    paint.anti_alias = true;

    // Shadow (macOS only): stacked offset copies at low alpha — tiny-skia has
    // no blur, and at icon sizes the stack is indistinguishable.
    if g.shadow {
        for (i, alpha) in [(3.0_f32, 16u8), (6.0, 14), (10.0, 11), (15.0, 8)] {
            if let Some(sh) = body_path(&g).map(|(p, _)| p) {
                paint.set_color(Color::from_rgba8(0, 0, 0, alpha));
                let t = Transform::from_translate(0.0, i)
                    .pre_scale(1.0 + i / SIZE, 1.0 + i / SIZE)
                    .pre_translate(-cx * (i / SIZE), -(y0 + y1) / 2.0 * (i / SIZE));
                pix.fill_path(&sh, &paint, FillRule::Winding, t, None);
            }
        }
    }

    // White body.
    paint.set_color(Color::from_rgba8(255, 255, 255, 255));
    pix.fill_path(
        &body,
        &paint,
        FillRule::Winding,
        Transform::identity(),
        None,
    );

    // Keep the selected color on the background band; the mascot stays white.
    let band_h = y0 + (y1 - y0) * 0.30;
    let mut band = PathBuilder::new();
    band.push_rect(tiny_skia::Rect::from_ltrb(0.0, 0.0, SIZE, band_h).context("band rect")?);
    if let Some(rect) = band.finish() {
        let mut clip = tiny_skia::Mask::new(s, s).context("mask")?;
        clip.fill_path(&body, FillRule::Winding, true, Transform::identity());
        let profile_color = color.and_then(parse_hex);
        paint.set_color(profile_color.unwrap_or_else(|| accent(name)));
        pix.fill_path(
            &rect,
            &paint,
            FillRule::Winding,
            Transform::identity(),
            Some(&clip),
        );
        draw_bull(
            &mut pix,
            cx,
            (y0 + band_h) / 2.0,
            (band_h - y0) * 0.92,
            Color::from_rgba8(255, 255, 255, 255),
        );
    }

    // Hairline outline, Linux only.
    if g.outline {
        paint.set_color(Color::from_rgba8(0, 0, 0, 38));
        let stroke = tiny_skia::Stroke {
            width: SIZE * 0.006,
            ..Default::default()
        };
        pix.stroke_path(&body, &paint, &stroke, Transform::identity(), None);
    }

    let font = FontRef::try_from_slice(FONT).context("load font")?;
    let top = y0 + (y1 - y0) * 0.36;
    let (px, lines) = layout(&font, name, (x1 - x0) * 0.82, (y1 - top) * 0.72, 3);
    let block_h = lines.len() as f32 * px * 1.16;
    let text_top = top + ((y1 - top) - block_h) / 2.0;
    draw_text(&mut pix, &font, &lines, px, cx, text_top, (34, 36, 42));

    pix.save_png(&out).context("write icon png")?;
    Ok(out)
}

/// Creates the selected-color brand PNG used by the Mac Dock and Windows taskbar.
/// With no selected color, each platform keeps its bundled blue A icon.
pub fn ensure_dock_icon(cache_dir: &Path, color: &str) -> Result<PathBuf> {
    let selected_color = parse_hex(color).context("invalid profile icon color")?;
    let key = format!("niu-moumou-a-dock-v4\u{1}{}", color.trim().to_ascii_lowercase());
    let mut hash: u64 = 1469598103934665603;
    for byte in key.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(1099511628211);
    }
    let dir = cache_dir.join("profile-icons");
    std::fs::create_dir_all(&dir).context("create profile icon cache")?;
    let out = dir.join(format!("dock-{hash:016x}.png"));
    if out.exists() {
        return Ok(out);
    }

    let mut pix = Pixmap::decode_png(BRAND_ICON).context("decode original brand icon")?;
    let color = selected_color.to_color_u8();
    for pixel in pix.data_mut().chunks_exact_mut(4) {
        let alpha = pixel[3] as u16;
        if alpha == 0 {
            continue;
        }
        let red = (pixel[0] as u16 * 255 / alpha).min(255) as u8;
        let green = (pixel[1] as u16 * 255 / alpha).min(255) as u8;
        let blue = (pixel[2] as u16 * 255 / alpha).min(255) as u8;
        let near_white = red >= 150 && green >= 150 && blue >= 150;
        let brand_detail = red < 110 && green < 100 && blue < 170;
        if near_white || brand_detail {
            continue;
        }
        pixel[0] = (color.red() as u16 * alpha / 255) as u8;
        pixel[1] = (color.green() as u16 * alpha / 255) as u8;
        pixel[2] = (color.blue() as u16 * alpha / 255) as u8;
    }
    pix.save_png(&out).context("write profile Dock icon")?;
    Ok(out)
}

/// Windows shell surfaces use different icon sizes, so provide a PNG-backed
/// frame for each common window/taskbar size instead of relying on shell scaling.
#[cfg(any(target_os = "windows", test))]
pub fn ensure_windows_icon(cache_dir: &Path, color: &str) -> Result<PathBuf> {
    let source_path = ensure_dock_icon(cache_dir, color)?;
    let output = source_path.with_extension("ico");
    if output.exists() {
        return Ok(output);
    }

    let source = Pixmap::decode_png(&std::fs::read(&source_path)?)
        .context("decode recolored taskbar icon")?;
    let sizes = [16u32, 24, 32, 48, 64, 128, 256];
    let mut frames = Vec::with_capacity(sizes.len());
    for size in sizes {
        let mut target = Pixmap::new(size, size).context("allocate Windows taskbar icon")?;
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
        frames.push((
            size,
            target
                .encode_png()
                .context("encode Windows taskbar icon frame")?,
        ));
    }

    let directory_size = 6 + frames.len() * 16;
    let mut ico =
        Vec::with_capacity(directory_size + frames.iter().map(|(_, png)| png.len()).sum::<usize>());
    ico.extend_from_slice(&[0, 0, 1, 0]);
    ico.extend_from_slice(&(frames.len() as u16).to_le_bytes());
    let mut offset = directory_size as u32;
    for (size, png) in &frames {
        ico.push(if *size == 256 { 0 } else { *size as u8 });
        ico.push(if *size == 256 { 0 } else { *size as u8 });
        ico.extend_from_slice(&[0, 0]);
        ico.extend_from_slice(&1u16.to_le_bytes());
        ico.extend_from_slice(&32u16.to_le_bytes());
        let png_len =
            u32::try_from(png.len()).context("Windows taskbar icon frame is too large")?;
        ico.extend_from_slice(&png_len.to_le_bytes());
        ico.extend_from_slice(&offset.to_le_bytes());
        offset = offset
            .checked_add(png_len)
            .context("Windows icon file is too large")?;
    }
    for (_, png) in frames {
        ico.extend_from_slice(&png);
    }
    std::fs::write(&output, ico).context("write Windows taskbar ICO")?;
    Ok(output)
}

/// Draws the approved A bull from the 512px mark coordinate space.
fn draw_bull(pix: &mut Pixmap, cx: f32, cy: f32, height: f32, color: Color) {
    if height <= 1.0 { return; }
    let scale = height / 275.0;
    let transform = Transform::from_scale(scale, scale)
        .post_translate(cx - 256.0 * scale, cy - 239.5 * scale);
    let mut paint = Paint::default();
    paint.anti_alias = true;
    paint.set_color(color);
    for path in bull_paths() {
        pix.fill_path(&path, &paint, FillRule::Winding, transform, None);
    }
    paint.set_color(Color::from_rgba8(185, 217, 255, 255));
    if let Some(muzzle) = rounded_rect(191.0, 281.0, 321.0, 368.0, 42.0) {
        pix.fill_path(&muzzle, &paint, FillRule::Winding, transform, None);
    }
    paint.set_color(Color::from_rgba8(20, 120, 245, 255));
    for (path, width) in bull_details() {
        let stroke = tiny_skia::Stroke { width, line_cap: tiny_skia::LineCap::Round, ..Default::default() };
        pix.stroke_path(&path, &paint, &stroke, transform, None);
    }
}

fn bull_paths() -> Vec<tiny_skia::Path> {
    let mut paths = Vec::new();
    let mut left = PathBuilder::new();
    left.move_to(164.0, 199.0);
    left.cubic_to(105.0, 199.0, 74.0, 157.0, 77.0, 102.0);
    left.cubic_to(100.0, 131.0, 120.0, 146.0, 157.0, 148.0);
    left.line_to(179.0, 187.0); left.close();
    if let Some(path) = left.finish() { paths.push(path); }
    let mut right = PathBuilder::new();
    right.move_to(348.0, 199.0);
    right.cubic_to(407.0, 199.0, 438.0, 157.0, 435.0, 102.0);
    right.cubic_to(412.0, 131.0, 392.0, 146.0, 355.0, 148.0);
    right.line_to(333.0, 187.0); right.close();
    if let Some(path) = right.finish() { paths.push(path); }
    let mut head = PathBuilder::new();
    head.move_to(158.0, 176.0);
    head.cubic_to(187.0, 149.0, 325.0, 149.0, 354.0, 176.0);
    head.line_to(333.0, 297.0);
    head.cubic_to(327.0, 344.0, 293.0, 377.0, 256.0, 377.0);
    head.cubic_to(219.0, 377.0, 185.0, 344.0, 179.0, 297.0);
    head.close();
    if let Some(path) = head.finish() { paths.push(path); }
    paths
}

fn bull_details() -> Vec<(tiny_skia::Path, f32)> {
    let mut paths = Vec::new();
    for (x0, y0, x1, y1, width) in [
        (189.0, 221.0, 221.0, 232.0, 15.0),
        (323.0, 221.0, 291.0, 232.0, 15.0),
        (231.0, 318.0, 231.0, 325.0, 13.0),
        (281.0, 318.0, 281.0, 325.0, 13.0),
    ] {
        let mut path = PathBuilder::new();
        path.move_to(x0, y0); path.line_to(x1, y1);
        if let Some(path) = path.finish() { paths.push((path, width)); }
    }
    paths
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selected_green_profile_color_stays_outside_the_white_bull() {
        let temp = std::env::temp_dir().join(format!("profile-icon-{}", uuid::Uuid::new_v4()));
        let icon = ensure_icon(&temp, "profile", Some("#84CC16")).unwrap();
        let pix = Pixmap::decode_png(&std::fs::read(&icon).unwrap()).unwrap();
        let (_, (_, y0, _, y1)) = body_path(&geometry()).unwrap();
        let band_end = (y0 + (y1 - y0) * 0.30).ceil() as usize;
        let (green_background_pixels, white_bull_pixels, white_body_pixels) = pix
            .data()
            .chunks_exact(4)
            .enumerate()
            .fold((0, 0, 0), |(green, bull, body), (index, pixel)| {
                let y = index / SIZE as usize;
                (
                    green + usize::from(y < band_end && pixel == [132, 204, 22, 255]),
                    bull + usize::from(y < band_end && pixel == [255, 255, 255, 255]),
                    body + usize::from(y >= band_end && pixel == [255, 255, 255, 255]),
                )
            });
        assert!(
            green_background_pixels > 10_000,
            "selected green should fill the background band, got {green_background_pixels} pixels"
        );
        assert!(
            white_bull_pixels > 100,
            "selected green must not tint the white bull, got {white_bull_pixels} pixels"
        );
        assert!(
            white_body_pixels > 10_000,
            "selected green must not tint the white icon body"
        );
        std::fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn selected_dock_color_changes_background_and_keeps_bull_white() {
        let temp = std::env::temp_dir().join(format!("dock-icon-{}", uuid::Uuid::new_v4()));
        let icon = ensure_dock_icon(&temp, "#84CC16").unwrap();
        let pix = Pixmap::decode_png(&std::fs::read(&icon).unwrap()).unwrap();
        let (green_background_pixels, white_bull_pixels) =
            pix.data()
                .chunks_exact(4)
                .fold((0, 0), |(green, white), pixel| {
                    (
                        green + usize::from(pixel == [132, 204, 22, 255]),
                        white + usize::from(pixel == [255, 255, 255, 255]),
                    )
                });
        assert!(
            green_background_pixels > 10_000,
            "selected color must fill the icon background"
        );
        assert!(
            white_bull_pixels > 10_000,
            "selected color must not tint the white bull"
        );
        if let Ok(output) = std::env::var("SHARDX_TEST_DOCK_ICON_OUTPUT") {
            std::fs::copy(&icon, output).unwrap();
        }
        std::fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn windows_taskbar_ico_wraps_the_colored_original_png() {
        let temp = std::env::temp_dir().join(format!("windows-icon-{}", uuid::Uuid::new_v4()));
        let icon = ensure_windows_icon(&temp, "#84CC16").unwrap();
        let ico = std::fs::read(&icon).unwrap();
        assert_eq!(&ico[..4], &[0, 0, 1, 0]);
        let count = u16::from_le_bytes(ico[4..6].try_into().unwrap()) as usize;
        assert_eq!(count, 7);
        let expected_sizes = [16u32, 24, 32, 48, 64, 128, 256];
        for (index, expected_size) in expected_sizes.into_iter().enumerate() {
            let entry = 6 + index * 16;
            let width = if ico[entry] == 0 {
                256
            } else {
                ico[entry] as u32
            };
            let height = if ico[entry + 1] == 0 {
                256
            } else {
                ico[entry + 1] as u32
            };
            assert_eq!((width, height), (expected_size, expected_size));
            assert_eq!(
                u16::from_le_bytes(ico[entry + 4..entry + 6].try_into().unwrap()),
                1
            );
            assert_eq!(
                u16::from_le_bytes(ico[entry + 6..entry + 8].try_into().unwrap()),
                32
            );
            let frame_len =
                u32::from_le_bytes(ico[entry + 8..entry + 12].try_into().unwrap()) as usize;
            let frame_offset =
                u32::from_le_bytes(ico[entry + 12..entry + 16].try_into().unwrap()) as usize;
            let frame_end = frame_offset + frame_len;
            assert!(frame_end <= ico.len());
            let frame = Pixmap::decode_png(&ico[frame_offset..frame_end]).unwrap();
            assert_eq!(
                (frame.width(), frame.height()),
                (expected_size, expected_size)
            );
            let (green, white) =
                frame
                    .data()
                    .chunks_exact(4)
                    .fold((0, 0), |(green, white), pixel| {
                        (
                            green + usize::from(pixel == [132, 204, 22, 255]),
                            white + usize::from(pixel == [255, 255, 255, 255]),
                        )
                    });
            assert!(
                green > expected_size as usize,
                "{expected_size}px frame should keep the selected green background"
            );
            assert!(
                white > 4,
                "{expected_size}px frame should keep white bull pixels"
            );
        }
        std::fs::remove_dir_all(temp).unwrap();
    }
}
