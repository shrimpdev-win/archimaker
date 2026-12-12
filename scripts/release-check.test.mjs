import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkBinary, installerBlock, verifyReleaseFiles } from "./release-check.mjs";

test("release files must agree on version and contain identical offline notices", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "archimaker-release-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const name of ["public", "docs/release", "src-tauri"])
    await mkdir(join(dir, name), { recursive: true });
  const put = (path, data) => writeFile(join(dir, path), data);
  const manifest = JSON.stringify({ version: "0.2.0" });
  await put("package.json", manifest);
  await put("src-tauri/tauri.conf.json", manifest);
  await put(
    "src-tauri/Cargo.toml",
    '[package]\r\nname = "x"\r\nversion = "0.2.0"\r\n\r\n[dependencies]\r\n',
  );
  for (const file of [
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "public/notices.txt",
    "CHANGELOG.md",
    "docs/release/blog-distribution-guide.md",
  ])
    await put(file, "notice");
  assert.equal(await verifyReleaseFiles(dir), "0.2.0");
  await put("public/notices.txt", "different");
  await assert.rejects(verifyReleaseFiles(dir), /원본/);
  await put("public/notices.txt", "  ");
  await assert.rejects(verifyReleaseFiles(dir), /빈 배포/);
  await put("src-tauri/Cargo.toml", '[package]\nversion = "0.1.1"\n');
  await assert.rejects(verifyReleaseFiles(dir), /버전 불일치/);
});

test("binary scan detects encoded paths, including unaligned wide strings", () => {
  const prev = process.env.RELEASE_CHECK_FORBIDDEN;
  process.env.RELEASE_CHECK_FORBIDDEN = "gitlab.internal.example";
  try {
    for (const text of ["c:/Users/example", "D:\\local-build", "GITLAB.INTERNAL.EXAMPLE"]) {
      for (const encoding of ["utf8", "utf16le"]) {
        assert.throws(
          () => checkBinary(Buffer.concat([Buffer.from([0]), Buffer.from(text, encoding)])),
          /개발 환경/,
        );
      }
    }
    checkBinary(Buffer.from("archimaker.exe"));
  } finally {
    if (prev === undefined) delete process.env.RELEASE_CHECK_FORBIDDEN;
    else process.env.RELEASE_CHECK_FORBIDDEN = prev;
  }
});

test("installer verification block describes the exact bytes, including spaces in filename", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "archimaker-installer-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "test installer.exe");
  const data = Buffer.from([77, 90, 0, 254]);
  await writeFile(file, data);
  const block = await installerBlock(file, "0.2.0");
  for (const expected of [
    "test installer.exe",
    "4바이트",
    createHash("sha256").update(data).digest("hex").toUpperCase(),
    "Authenticode",
  ])
    assert.ok(block.includes(expected));
});
