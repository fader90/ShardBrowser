import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

// Generated resource trees are validated separately against their declared
// package inputs. Everything else, including untracked source, must stay fixed.
export async function snapshotBuildInputs(root, excluded = []) {
  const names = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).split("\0").filter(Boolean);
  const files = {};
  for (const name of [...new Set(names)].sort()) {
    if (excluded.some(prefix => name === prefix || name.startsWith(`${prefix}/`))) continue;
    try {
      files[name] = createHash("sha256").update(await readFile(path.join(root, name))).digest("hex");
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "EISDIR") throw error;
    }
  }
  return files;
}

export function changedBuildInputs(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(name => before[name] !== after[name]).sort();
}
