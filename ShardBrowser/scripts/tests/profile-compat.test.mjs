import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Macintosh" }, configurable: true });

const result = await build({
  entryPoints: [process.env.NIUNIU_PROFILE_FORM_SOURCE || new URL("../../src/entities/profile/model/form.ts", import.meta.url).pathname],
  bundle: true, write: false, format: "esm", platform: "node",
});
const { fromStored, toStored, defaultForm } = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
);

const stored = () => ({
  name: "Customer support", notes: "existing",
  _meta: { id: "profile-a", rev: 7, proxy_id: "proxy-a", gpu_preset_id: "gpu-a", extensions: ["assistant"], color: "#123456", last_launched_at: "2026-11-26T08:00:00Z" },
  navigator: { user_agent: "existing-agent", platform: "MacIntel", platform_version: "15.0.0", custom_claim: "keep" },
  client_hints: { platform_version: "15.0.0", future_hint: "keep" },
  custom_integration: { revision: 42 },
  media_devices: { audio_input_count: 2, custom_device: "keep" },
  noise: { future_vector: { enabled: true, seed: 8 } },
  screen: { width: 1280, height: 800, avail_width: 1280, avail_height: 770, refresh_rate: 60, custom_screen: 123 },
  timezone: "Asia/Shanghai", webrtc: "tcp_only",
});

test("editing notes retains unexposed custom configuration and extension bindings", () => {
  const original = stored();
  const before = structuredClone(original);
  const form = fromStored(original);
  form.notes = "edited";
  const saved = toStored(form, null);
  assert.deepEqual(saved.custom_integration, original.custom_integration);
  assert.equal(saved.navigator.custom_claim, "keep");
  assert.equal(saved.media_devices.custom_device, "keep");
  assert.deepEqual(saved.noise.future_vector, original.noise.future_vector);
  assert.equal(saved.screen.custom_screen, 123);
  assert.deepEqual(saved._meta.extensions, ["assistant"]);
  assert.equal(saved._meta.proxy_id, "proxy-a");
  assert.equal(saved._meta.rev, 7);
  assert.equal(saved._meta.last_launched_at, original._meta.last_launched_at);
  assert.equal(saved.notes, "edited");
  assert.deepEqual(original, before);
});

test("opening and saving retains explicit platform version and leaves the stored snapshot immutable", () => {
  const original = stored();
  const form = fromStored(original);
  assert.equal(form.platform_version, "15.0.0");
  original.custom_integration.revision = 99;
  assert.equal(toStored(form, null).custom_integration.revision, 42);
});

test("changing fingerprint applies donor fields while retaining custom configuration", () => {
  const form = fromStored(stored());
  form.gpu_preset_id = "gpu-b";
  form.platform_version = "16.0.0";
  const lib = { id: "gpu-b", payload: { webgl: { renderer: "new-gpu" }, navigator: { platform: "new-platform" } } };
  const saved = toStored(form, lib);
  assert.equal(saved.webgl.renderer, "new-gpu");
  assert.equal(saved.navigator.platform, "new-platform");
  assert.equal(saved.navigator.custom_claim, "keep");
  assert.equal(saved.client_hints.platform_version, "16.0.0");
  assert.equal(saved.custom_integration.revision, 42);
});

test("existing same-template edits do not replace unrelated stored fields with donor defaults", () => {
  const form = fromStored(stored());
  const saved = toStored(form, { id: "gpu-a", payload: { navigator: { custom_claim: "donor" } } });
  assert.equal(saved.navigator.custom_claim, "keep");
  form.color = "";
  form.android_media = false;
  assert.equal(toStored(form, null)._meta.color, undefined);
  assert.equal(toStored(form, null)._meta.android_media, undefined);
});

test("new profiles still derive complete defaults from the selected template", () => {
  const form = defaultForm();
  form.gpu_preset_id = "gpu-b";
  const saved = toStored(form, { id: "gpu-b", payload: { webgl: { renderer: "donor" } } });
  assert.equal(saved.webgl.renderer, "donor");
  assert.equal(saved._meta.rev, 0);
  assert.deepEqual(saved._meta.extensions, []);
});

test("profiles without library bindings save absent dependencies and retain inline fingerprint data", () => {
  for (const original of [undefined, { ...stored(), _meta: { id: "legacy", proxy_id: "", gpu_preset_id: "" } }]) {
    const form = fromStored(original);
    const saved = toStored(form, null);
    assert.equal(saved._meta.proxy_id, null);
    assert.equal(saved._meta.gpu_preset_id, null);
    assert.equal(saved.navigator.user_agent, form.user_agent);
    if (original) assert.equal(saved.navigator.custom_claim, "keep");
  }
});

test("unrelated edits retain existing noise seeds, tuning and custom vector properties", () => {
  const original = stored();
  original.noise.webgl = { enabled: true, seed: 763, intensity: 0.003, custom: "preserve" };
  const form = fromStored(original);
  assert.deepEqual(toStored(form, null).noise.webgl, original.noise.webgl);
  form.noise_webgl = "real";
  const changed = toStored(form, null).noise.webgl;
  assert.equal(changed.enabled, false);
  assert.equal(changed.intensity, 0);
  assert.equal(changed.seed, 763);
  assert.equal(changed.custom, "preserve");
});
