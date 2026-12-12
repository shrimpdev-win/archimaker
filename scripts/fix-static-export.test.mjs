import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./fix-static-export.mjs", import.meta.url));

test("nested RSC copies preserve existing dotted output and repeated runs", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "archimaker-rsc-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const out = join(cwd, "out", "gallery");
  await mkdir(join(out, "__next.gallery", "nested"), { recursive: true });
  const nested = join(out, "__next.gallery", "nested", "__PAGE__.txt");
  const dotted = join(out, "__next.gallery.nested.__PAGE__.txt");
  const native = join(out, "__next.other.txt");
  await writeFile(nested, "segment");
  await writeFile(join(cwd, "out/index.html"), "<main></main>");
  await writeFile(native, "exporter");
  await writeFile(join(cwd, "package.json"), '{"version":"0.2.0"}');
  const run = () => execFileSync(process.execPath, [script], { cwd, stdio: "pipe" });
  for (let i = 0; i < 2; i++) {
    run();
    for (const file of [nested, dotted]) assert.equal(await readFile(file, "utf8"), "segment");
    assert.equal(await readFile(native, "utf8"), "exporter");
    const stamp = JSON.parse(await readFile(join(cwd, "out/.build-stamp.json"), "utf8"));
    assert.equal(stamp.version, "0.2.0");
    assert.ok(Number.isFinite(Date.parse(stamp.timestamp)));
  }
  await writeFile(dotted, "different canonical export");
  assert.throws(run);
  assert.equal(await readFile(dotted, "utf8"), "different canonical export");
});
