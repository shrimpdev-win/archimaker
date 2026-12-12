import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { staleBuildReason, verifyPreview } from "./build-freshness.mjs";

const scratch = await mkdtemp(join(tmpdir(), "archimaker-freshness-test-"));
after(() => rm(scratch, { recursive: true, force: true }));
let counter = 0;

async function project(files) {
  const root = join(scratch, `project-${++counter}`);
  for (const [path, seconds] of Object.entries(files)) {
    const file = join(root, path);
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, "x");
    await utimes(file, seconds, seconds);
  }
  return root;
}

test("a missing export asks for a build", async () => {
  const root = await project({ "src/app/page.tsx": 1_000 });
  assert.match(await staleBuildReason(root), /out\/index\.html is missing.*pnpm build/);
});

test("preview verifies a stamped build against the server and supports older unstamped exports", async (t) => {
  const root = await project({ "package.json": 1000, "out/index.html": 2000 });
  const url = "http://localhost:43123";
  const manifest = join(root, "package.json");
  await writeFile(manifest, '{"version":"0.2.0"}');
  await utimes(manifest, 1000, 1000);
  const stamp = { version: "0.2.0", timestamp: "2026-01-01T00:00:00Z" };
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(stamp));
  await verifyPreview(url, root);
  assert.equal(fetch.mock.callCount(), 0);
  await writeFile(join(root, "out/.build-stamp.json"), JSON.stringify(stamp));
  await verifyPreview(url, root);
  fetch.mock.mockImplementation(async () =>
    Response.json({ ...stamp, timestamp: "2025-01-01T00:00:00Z" }),
  );
  await assert.rejects(verifyPreview(url, root), /different build/);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 404 }));
  await assert.rejects(verifyPreview(url, root), /HTTP 404/);
});

test("an export newer than every source passes", async () => {
  const root = await project({
    "out/index.html": 2_000,
    "src/app/page.tsx": 1_000,
    "public/fonts/a.woff2": 1_500,
    "next.config.ts": 1_000,
  });
  assert.equal(await staleBuildReason(root), null);
});

test("a source, public file or Next config newer than the export fails", async () => {
  for (const changed of [
    "src/lib/camera/guide.ts",
    "public/icon.svg",
    "next.config.ts",
    "scripts/fix-static-export.mjs",
    "scripts/subset-fonts.py",
  ]) {
    const root = await project({ "out/index.html": 2_000, [changed]: 3_000 });
    const reason = await staleBuildReason(root);
    assert.match(reason, /is older than/);
    assert.match(reason, /pnpm build/);
    assert.match(reason, /ARCHIMAKER_E2E_SKIP_BUILD_CHECK=1/);
  }
});

test("editing a unit test does not demand a rebuild", async () => {
  const root = await project({
    "out/index.html": 2_000,
    "src/lib/prompts.ts": 1_000,
    "src/lib/prompts.test.ts": 3_000,
  });
  assert.equal(await staleBuildReason(root), null);
});
