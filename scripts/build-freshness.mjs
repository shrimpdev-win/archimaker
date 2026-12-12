import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

// Browser tests and audits serve the static export in out/. Nothing rebuilds
// it for them, so after a source edit they would silently test the previous UI.
export const buildCheckBypass = "ARCHIMAKER_E2E_SKIP_BUILD_CHECK";

// Dependency and build-config changes alter the export too (e.g. a Next upgrade).
const defaultSources = [
  "src",
  "public",
  "next.config.ts",
  "package.json",
  "pnpm-lock.yaml",
  "postcss.config.mjs",
  "tsconfig.json",
  "scripts/fix-static-export.mjs",
  "scripts/subset-fonts.py",
];
// Unit tests do not reach the export; editing one must not demand a rebuild.
const ignored = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

export async function verifyPreview(baseURL, root = process.cwd()) {
  const reason = await staleBuildReason(root);
  if (reason && process.env[buildCheckBypass] !== "1") throw new Error(reason);
  let local;
  try {
    local = JSON.parse(await readFile(join(root, "out/.build-stamp.json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return; // Exports from older releases have no stamp.
    throw error;
  }
  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  if (local.version !== version || !Number.isFinite(Date.parse(local.timestamp))) {
    throw new Error("Invalid or outdated local build stamp. Run pnpm build.");
  }
  const response = await fetch(new URL("/.build-stamp.json", baseURL), {
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Preview build stamp unavailable (HTTP ${response.status})`);
  const served = await response.json();
  if (served.version !== version || served.timestamp !== local.timestamp) {
    throw new Error("Preview is serving a different build.");
  }
}

async function newestFile(path) {
  let info;
  try {
    info = await stat(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!info.isDirectory()) return ignored.test(path) ? null : { path, mtimeMs: info.mtimeMs };
  let newest = null;
  for (const entry of await readdir(path)) {
    const candidate = await newestFile(join(path, entry));
    if (candidate && (!newest || candidate.mtimeMs > newest.mtimeMs)) newest = candidate;
  }
  return newest;
}

// Next deletes and rewrites out/ on every export, so out/index.html dates the build.
export async function staleBuildReason(root, { sources = defaultSources } = {}) {
  const marker = resolve(root, "out", "index.html");
  const built = await newestFile(marker);
  if (!built) return "out/index.html is missing. Run `pnpm build` first.";
  let newest = null;
  for (const source of sources) {
    const candidate = await newestFile(resolve(root, source));
    if (candidate && (!newest || candidate.mtimeMs > newest.mtimeMs)) newest = candidate;
  }
  if (!newest || newest.mtimeMs <= built.mtimeMs) return null;
  const when = (ms) => new Date(ms).toISOString();
  return (
    `out/ (built ${when(built.mtimeMs)}) is older than ${relative(root, newest.path)} ` +
    `(changed ${when(newest.mtimeMs)}). Run \`pnpm build\` first, or set ${buildCheckBypass}=1 ` +
    "when out/ was produced from this source by other means."
  );
}
