import { constants } from "node:fs";
import { copyFile, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Next's Windows exporter passes backslashes to a slash-only RSC filename
// encoder. Preserve its output and add the dotted filenames the router requests.
const root = "out";
async function visit(directory, segmentRoot = null, parts = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (segmentRoot) {
        await visit(path, segmentRoot, [...parts, entry.name]);
      } else if (entry.name.startsWith("__next.")) {
        await visit(path, directory, [entry.name]);
      } else if (entry.name !== "_next" && entry.name !== "fonts") {
        await visit(path);
      }
    } else if (segmentRoot && entry.name.endsWith(".txt")) {
      const target = join(segmentRoot, [...parts, entry.name].join("."));
      try {
        await copyFile(path, target, constants.COPYFILE_EXCL);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        if (!(await readFile(path)).equals(await readFile(target))) {
          throw new Error(`Conflicting static export filenames: ${target}`);
        }
      }
    }
  }
}
await visit(root);
const { version } = JSON.parse(await readFile("package.json", "utf8"));
const { mtime } = await stat(join(root, "index.html"));
await writeFile(
  join(root, ".build-stamp.json"),
  `${JSON.stringify({ version, timestamp: mtime.toISOString() })}\n`,
);
