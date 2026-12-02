//! One source of truth for profile display geometry. Native view bounds only
//! resize the visible viewport; they must never rewrite the fingerprint screen.
use serde_json::{Map, Value};

pub(crate) fn apply(config: &mut Map<String, Value>, donor: &Value) {
    let Some(screen) = donor.get("screen").and_then(Value::as_object).filter(|screen|
        ["width", "height"].iter().all(|key| screen.get(*key).and_then(Value::as_u64)
            .is_some_and(|n| (1..=32768).contains(&n)))) else { return; };
    let current = config.entry("screen").or_insert_with(|| Value::Object(Map::new()));
    if !current.is_object() { *current = Value::Object(Map::new()); }
    let current = current.as_object_mut().unwrap();
    for key in ["width", "height", "avail_width", "avail_height", "device_pixel_ratio", "color_depth", "pixel_depth"] {
        if let Some(value) = screen.get(key) { current.insert(key.into(), value.clone()); }
    }
    if let Some(window) = donor.get("window").filter(|value| value.is_object()) {
        config.insert("window".into(), window.clone());
    }
}

pub(crate) fn synchronize(profile: &mut crate::profile::StoredProfile) -> anyhow::Result<()> {
    if let Some(id) = profile.meta.gpu_preset_id.as_deref().filter(|id| !id.is_empty()) {
        if let Some(entry) = crate::fingerprints::get(id)? { apply(&mut profile.config, &entry.payload); }
    }
    Ok(())
}

pub(crate) fn changed(before: &Map<String, Value>, after: &Map<String, Value>) -> bool {
    ["screen", "window"].iter().any(|key| before.get(*key) != after.get(*key))
}

pub(crate) fn is_host_screen_override(argument: &str) -> bool {
    argument.split('=').next() == Some("--shardx-real-screen")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn fingerprint_screen_replaces_geometry_not_custom_fields_or_refresh_rate() {
        let mut config = json!({"screen":{"width":800,"height":600,"refresh_rate":60,"custom":"kept"},"window":{"outer_width":800}}).as_object().unwrap().clone();
        let donor = json!({"screen":{"width":3840,"height":2160,"avail_width":3840,"avail_height":2120,"device_pixel_ratio":2},"window":{"outer_width":1920,"inner_width":1920}});
        let before = config.clone();
        apply(&mut config,&donor);
        assert_eq!(config["screen"]["width"],3840);
        assert_eq!(config["screen"]["device_pixel_ratio"],2);
        assert_eq!(config["screen"]["refresh_rate"],60);
        assert_eq!(config["screen"]["custom"],"kept");
        assert_eq!(config["window"],donor["window"]);
        assert!(changed(&before,&config));
        let saved=config.clone();apply(&mut config,&donor);assert!(!changed(&saved,&config));
    }
    #[test]
    fn fingerprint_screen_keeps_inline_profiles_and_rejects_bad_donor_geometry() {
        let mut config=json!({"screen":{"width":1440,"height":900}}).as_object().unwrap().clone();
        let old=config.clone();
        for donor in [json!({}),json!({"screen":{"width":0,"height":900}}),json!({"screen":{"width":90000,"height":900}})] {
            apply(&mut config,&donor);assert_eq!(config,old);
        }
    }
    #[test]
    fn only_legacy_host_screen_switches_are_filtered() {
        assert!(is_host_screen_override("--shardx-real-screen"));
        assert!(is_host_screen_override("--shardx-real-screen=true"));
        assert!(is_host_screen_override("--shardx-real-screen=false"));
        for argument in ["--proxy-server=http://localhost:8080", "--window-size=800,600",
            "--shardx-real-screen-extra", "https://example.test/?x=--shardx-real-screen"] {
            assert!(!is_host_screen_override(argument));
        }
    }
}
