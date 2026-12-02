import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = name => readFile(new URL(`../../${name}`, import.meta.url), "utf8");
test("desktop title, product and all locale display names use Niu-MōuMōu without changing identity", async () => {
  const config = JSON.parse(await read("src-tauri/tauri.conf.json"));
  assert.equal(config.productName, "Niu-MōuMōu");
  assert.equal(config.app.windows[0].title, "Niu-MōuMōu");
  assert.equal(config.identifier, "com.niuniu.launcher.singlewindow");
  for (const lang of ["en", "zh"]) {
    const locale = JSON.parse(await read(`src/shared/i18n/locales/${lang}.json`));
    assert.equal(locale["titleBar.appName"], "Niu-MōuMōu");
    assert.equal(locale["workspace.preview"], "Niu-MōuMōu");
  }
  assert.match(await read("src-tauri/src/store.rs"), /PREVIEW_DIRECTORY: &str = "niuniu-single-window"/);
});
test("app icon, sidebar and titlebar share the bull asset instead of the old letter mark", async () => {
  const svg = await read("public/niuniu.svg");
  assert.equal(svg, await read("src-tauri/icons/icon-source.svg"));
  assert.match(svg, /niu-moumou-bull-a/);
  assert.match(svg, /M164 199C105 199 74 157 77 102/);
  assert.match(await read("src/shared/ui/ProfileIcon.tsx"), /M164 199C105 199 74 157 77 102/);
  assert.equal(svg, await read("src-tauri/resources/browser-icons/icon-source.svg"));
  assert.match(await read("src/widgets/TitleBar/TitleBar.tsx"), /<ShardMini \/>/);
  assert.match(await read("src/shared/icons/index.tsx"), /src="\/niuniu.svg"/);
  const png = await readFile(new URL("../../src-tauri/icons/128x128@2x.png", import.meta.url));
  assert.equal(png.readUInt32BE(16), 256);
  assert.equal(png.readUInt32BE(20), 256);
});
