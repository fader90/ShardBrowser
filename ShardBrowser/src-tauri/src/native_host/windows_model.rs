/// Stable native windows need only two geometry checks per second. Newly
/// adopted HWNDs bypass the interval; explicit bounds/selection refresh directly.
pub(super) fn maintenance_due(attached: bool, elapsed: Option<std::time::Duration>) -> bool {
    attached || elapsed.is_none_or(|elapsed| elapsed >= std::time::Duration::from_millis(500))
}

/// Chromium's own hidden toolbar must not receive workspace shortcuts.
/// Virtual-key values are stable Win32 constants; this policy is OS independent.
pub(super) fn discovery_due(has_browsers: bool, missing_windows: bool, elapsed: Option<std::time::Duration>) -> bool {
    has_browsers && (missing_windows || elapsed.is_none_or(|elapsed| elapsed >= std::time::Duration::from_secs(1)))
}

pub(super) fn shortcut(key: u32, control: bool, alt: bool, shift: bool) -> Option<&'static str> {
    if control && !alt && !shift {
        return match key {
            0x4c => Some("address"), 0x54 => Some("newTab"), 0x57 => Some("closeTab"),
            0x52 => Some("reload"), 0x44 => Some("bookmark"), 0x30 => Some("resetZoom"),
            0xbb | 0x6b => Some("zoomIn"), 0xbd | 0x6d => Some("zoomOut"), _ => None,
        };
    }
    if control && !alt && shift && key == 0xbb { return Some("zoomIn"); }
    if alt && !control && !shift {
        return match key { 0x25 => Some("back"), 0x27 => Some("forward"), _ => None };
    }
    if !control && !alt && !shift && key == 0x74 { return Some("reload"); }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stable_geometry_is_bounded_but_new_windows_are_immediate() {
        use std::time::Duration;
        assert!(maintenance_due(true, Some(Duration::ZERO)));
        assert!(maintenance_due(false, None));
        assert!(!maintenance_due(false, Some(Duration::from_millis(499))));
        assert!(maintenance_due(false, Some(Duration::from_millis(500))));
        let mut last = None;
        let mut refreshes = 0;
        for tick in 0..300u64 {
            let now = Duration::from_millis(tick * 100);
            if maintenance_due(false, last.map(|last| now - last)) {
                refreshes += 1;
                last = Some(now);
            }
        }
        assert_eq!(refreshes, 60);
    }
    #[test]
    fn discovery_stays_fast_during_launch_and_limits_idle_global_scans() {
        use std::time::Duration;
        assert!(!discovery_due(false, false, None));
        assert!(discovery_due(true, false, None));
        assert!(discovery_due(true, true, Some(Duration::ZERO)));
        let mut last = None;
        let mut scans = 0;
        for tick in 0..300u64 {
            let now = Duration::from_millis(tick * 100);
            if discovery_due(true, false, last.map(|last| now - last)) {
                scans += 1;
                last = Some(now);
            }
        }
        assert_eq!(scans, 30, "stable browser sessions discover popups once per second");
    }
    #[test]
    fn workspace_shortcuts_preserve_editing_ime_and_website_key_combinations() {
        assert_eq!(shortcut(0x4c, true, false, false), Some("address"));
        assert_eq!(shortcut(0x54, true, false, false), Some("newTab"));
        assert_eq!(shortcut(0xbb, true, false, true), Some("zoomIn"));
        assert_eq!(shortcut(0x25, false, true, false), Some("back"));
        for key in [0x41, 0x43, 0x56, 0x58, 0x59, 0x5a, 0xe5] {
            assert_eq!(shortcut(key, true, false, false), None);
        }
        assert_eq!(shortcut(0x4c, false, false, false), None);
        assert_eq!(shortcut(0x54, true, true, false), None);
        assert_eq!(shortcut(0x57, true, false, true), None);
    }
}
