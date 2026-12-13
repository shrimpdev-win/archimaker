import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { emptyEvaluation } from "./ai-evaluation.mjs";
import { prepare, processAlive, readRunLock, run, unlock } from "./run-ai-evaluation.mjs";

// No test here bundles the app, attaches to an app or calls a provider.
const scratch = await mkdtemp(join(tmpdir(), "archimaker-runner-test-"));
after(() => rm(scratch, { recursive: true, force: true }));
let counter = 0;
const freshDirectory = () => join(scratch, `run-${++counter}`);
const fingerprintSource = async () => ({ revision: "sha256:test", files: { "src/a.ts": "a" } });
const bundle = async () => "globalThis.test = 1;";
const quiet = async (action) => {
  const log = console.log;
  console.log = () => {};
  try {
    return await action();
  } finally {
    console.log = log;
  }
};

function deadPid() {
  const child = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(child.status, 0);
  assert.equal(processAlive(child.pid), false);
  return child.pid;
}

test("a failed prepare leaves nothing behind and the directory stays reusable", async () => {
  const directory = freshDirectory();
  await assert.rejects(
    prepare(directory, {
      fingerprintSource,
      bundle: async () => {
        throw new Error("bundling failed");
      },
    }),
    /bundling failed/,
  );
  assert.deepEqual(await readdir(directory), []);

  const document = await quiet(() => prepare(directory, { fingerprintSource, bundle }));
  assert.deepEqual((await readdir(directory)).sort(), ["app-evaluation.js", "evaluation.json"]);
  const saved = JSON.parse(await readFile(join(directory, "evaluation.json"), "utf8"));
  assert.equal(saved.bundleSha256, document.bundleSha256);
  assert.equal(saved.cases.length, 52);
});

test("prepare never overwrites a prepared run", async () => {
  const directory = freshDirectory();
  await quiet(() => prepare(directory, { fingerprintSource, bundle }));
  const before = await readFile(join(directory, "evaluation.json"), "utf8");
  await assert.rejects(
    prepare(directory, { fingerprintSource, bundle: async () => "changed" }),
    /already exists/,
  );
  assert.equal(await readFile(join(directory, "evaluation.json"), "utf8"), before);
  assert.equal(await readFile(join(directory, "app-evaluation.js"), "utf8"), await bundle());
});

test("a manifest that appears mid-prepare is kept and only this call's bundle is removed", async () => {
  const directory = freshDirectory();
  await assert.rejects(
    prepare(directory, {
      fingerprintSource,
      bundle: async () => {
        await writeFile(join(directory, "evaluation.json"), "{}\n");
        return "code";
      },
    }),
    /already exists/,
  );
  assert.deepEqual(await readdir(directory), ["evaluation.json"]);
  assert.equal(await readFile(join(directory, "evaluation.json"), "utf8"), "{}\n");
});

test("an empty manifest from the old claim-first prepare is explained, not reused", async () => {
  const directory = freshDirectory();
  await quiet(() => prepare(directory, { fingerprintSource, bundle }));
  await writeFile(join(directory, "evaluation.json"), "");
  await assert.rejects(
    prepare(directory, { fingerprintSource, bundle }),
    /is empty: an interrupted prepare/,
  );
});

async function lockedRun(pid) {
  const directory = freshDirectory();
  await quiet(() => prepare(directory, { fingerprintSource, bundle }));
  const document = emptyEvaluation();
  document.cases[0].attempts = [{ status: "running", startedAt: "2026-11-27T00:00:00.000Z" }];
  await writeFile(join(directory, "evaluation.json"), JSON.stringify(document));
  await writeFile(
    join(directory, ".run.lock"),
    JSON.stringify({ pid, startedAt: "2026-11-27T00:00:00.000Z", cases: ["p1-codex-1"] }),
  );
  return directory;
}

test("a stale lock is reported with its owner and kept until explicitly unlocked", async () => {
  const pid = deadPid();
  const directory = await lockedRun(pid);
  const lock = await readRunLock(directory);
  assert.equal(lock.pid, pid);
  assert.equal(lock.alive, false);
  assert.deepEqual(lock.caseStatus, { "p1-codex-1": "running" });
  await assert.rejects(run(directory, ["p1-codex-2"]), (error) => {
    assert.match(error.message, /Stale run lock/);
    assert.match(error.message, new RegExp(`pid ${pid}, started 2026-11-27`));
    assert.match(error.message, /p1-codex-1=running/);
    assert.match(error.message, /run-ai-evaluation\.mjs unlock/);
    return true;
  });
  assert.ok(await readRunLock(directory), "a failed run must not remove the lock");
  await quiet(() => unlock(directory));
  assert.equal(await readRunLock(directory), null);
  await assert.rejects(unlock(directory), /No run lock/);
});

test("a lock held by a live process is only removed with --force", async () => {
  const directory = await lockedRun(process.pid);
  await assert.rejects(run(directory, ["p1-codex-2"]), /still running/);
  await assert.rejects(unlock(directory), /Refusing to unlock/);
  assert.ok(await readRunLock(directory));
  await quiet(() => unlock(directory, { force: true }));
  assert.equal(await readRunLock(directory), null);
});

test("an unreadable lock is still a lock", async () => {
  const directory = freshDirectory();
  await quiet(() => prepare(directory, { fingerprintSource, bundle }));
  await writeFile(join(directory, ".run.lock"), "");
  const lock = await readRunLock(directory);
  assert.equal(lock.pid, null);
  assert.equal(lock.alive, false);
  await assert.rejects(run(directory, ["p1-codex-1"]), /no readable owner record/);
});

test("reads the latest attempts and prerequisites after acquiring the exclusive run lock", async (t) => {
  const directory = freshDirectory();
  const doc = await quiet(() => prepare(directory, { fingerprintSource, bundle }));
  const input = doc.cases.find((c) => c.sourceId);
  const parent = doc.cases.find((c) => c.id === input.sourceId);
  const path = join(directory, "evaluation.json");
  const open = fs.open;
  let replacement;
  // Simulate another process completing between a lock probe and wx acquisition.
  const mocked = t.mock.method(fs, "open", async (file, flags, ...args) => {
    if (file === join(directory, ".run.lock") && flags === "wx") await writeFile(path, replacement);
    return open(file, flags, ...args);
  });
  syncBuiltinESMExports();
  try {
    parent.attempts = [{ status: "completed" }];
    parent.execution = { outputFile: "latest.png" };
    replacement = JSON.stringify(doc);
    await assert.rejects(run(directory, [parent.id]), /already attempted/);
    assert.equal(await readFile(path, "utf8"), replacement);
    assert.equal(await readRunLock(directory), null);

    delete parent.execution;
    replacement = JSON.stringify(doc);
    await assert.rejects(run(directory, [input.id]), /prerequisite .* is incomplete/);
    assert.equal(await readFile(path, "utf8"), replacement);
    assert.equal(await readRunLock(directory), null);

    parent.execution = { outputFile: "latest.png", outputSha256: "outdated" };
    await writeFile(join(directory, "latest.png"), "changed");
    replacement = JSON.stringify(doc);
    await assert.rejects(run(directory, [input.id]), /source image hash does not match/);
    assert.equal(await readRunLock(directory), null);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});
