import { copyFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspectExtension } from "./lib/extension-variant.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const destination = path.join(
  repoRoot,
  "src-tauri",
  "browser-extension",
  "shardx-web-assistant",
);

const configuredSource = process.env.SHARDX_EXTENSION_SOURCE;
const variant = process.env.NIUNIU_DEPLOYMENT_VARIANT || "local-9000";
const source = configuredSource
  ? path.resolve(repoRoot, configuredSource)
  : path.resolve(repoRoot, "..", "shardx-web-assistant-local");

const runtimeFilePattern = /\.(?:css|gif|html|jpe?g|js|json|png|svg|ttf|txt|webp|woff2?)$/i;

async function isDirectory(directory) {
  try {
    return (await readdir(directory, { withFileTypes: true })).length >= 0;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function syncExtension() {
  if (!(await isDirectory(source))) {
    const bundledManifest = path.join(destination, "manifest.json");
    try {
      await readFile(bundledManifest, "utf8");
      await inspectExtension(destination, variant);
    } catch {
      throw new Error(
        `找不到插件源 ${source}，且仓库内没有可用的 ${bundledManifest}`,
      );
    }
    console.log(`插件源不存在，保留仓库内插件：${destination}`);
    return;
  }

  const sourceEntries = (await readdir(source, { withFileTypes: true }))
    .filter(
      (entry) =>
        entry.isFile() &&
        (entry.name === "manifest.json" || runtimeFilePattern.test(entry.name)),
    )
    .sort((left, right) => left.name.localeCompare(right.name));

  if (!sourceEntries.some((entry) => entry.name === "manifest.json")) {
    throw new Error(`插件源缺少 manifest.json：${source}`);
  }

  // Validate before deleting or replacing any bundled resource.
  await inspectExtension(source, variant);
  await mkdir(destination, { recursive: true });
  const keep = new Set(sourceEntries.map((entry) => entry.name));

  for (const entry of await readdir(destination, { withFileTypes: true })) {
    if (keep.has(entry.name)) continue;
    await rm(path.join(destination, entry.name), {
      force: true,
      recursive: entry.isDirectory(),
    });
  }

  for (const entry of sourceEntries) {
    await copyFile(
      path.join(source, entry.name),
      path.join(destination, entry.name),
    );
  }
  await inspectExtension(destination, variant);

  const manifest = JSON.parse(
    await readFile(path.join(destination, "manifest.json"), "utf8"),
  );
  console.log(
    `已同步插件 ${manifest.name ?? "niuniu Web Assistant"} v${manifest.version ?? "unknown"}：${source} -> ${destination}（${sourceEntries.length} 个运行时文件）`,
  );
}

await syncExtension();
