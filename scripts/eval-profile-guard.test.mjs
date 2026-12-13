import assert from "node:assert/strict";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import {
  assertIsolatedProfile,
  defaultEvaluationCdp,
  evaluationCdp,
  installCliProfile,
  profileRefusal,
  restoreCliProfile,
} from "./eval-profile-guard.mjs";
import { bundleApplication, initializeEvaluationBundle } from "./run-ai-evaluation.mjs";

// The in-page reader needs a real WebView2/Chrome; these tests cover the
// decision made from its result.
const pageReturning = (result) => ({ evaluate: async () => result });

test("only a missing database or an empty gallery confirms an isolated profile", async () => {
  delete process.env.ARCHIMAKER_EVAL_ALLOW_ANY_PROFILE;
  await assertIsolatedProfile(pageReturning({ status: "absent" }));
  await assertIsolatedProfile(pageReturning({ status: "count", count: 0 }));
  await assert.rejects(
    assertIsolatedProfile(pageReturning({ status: "count", count: 3 })),
    /3 gallery image\(s\)/,
  );
});

test("an unreadable gallery refuses instead of passing", async () => {
  delete process.env.ARCHIMAKER_EVAL_ALLOW_ANY_PROFILE;
  for (const result of [
    { status: "error", reason: "opening the gallery database failed (UnknownError: boom)" },
    { status: "error", reason: "no IndexedDB response within 10000 ms" },
    0,
    -1,
    undefined,
    { status: "count", count: Number.NaN },
  ]) {
    const refusal = profileRefusal(result);
    assert.match(refusal, /Could not read the attached app's gallery/);
    assert.match(refusal, /Refusing to run/);
    await assert.rejects(assertIsolatedProfile(pageReturning(result)), /Refusing to run/);
  }
  assert.match(profileRefusal({ status: "error", reason: "UnknownError: boom" }), /boom/);
});

test("the explicit override still skips the check", async () => {
  process.env.ARCHIMAKER_EVAL_ALLOW_ANY_PROFILE = "1";
  try {
    await assertIsolatedProfile({
      evaluate: async () => assert.fail("the override must not read the gallery"),
    });
  } finally {
    delete process.env.ARCHIMAKER_EVAL_ALLOW_ANY_PROFILE;
  }
});

const key = "archimaker:ai-settings";
const ownerKey = "archimaker:eval-guard-owner";
const originals = [null, '{ "openaiMode":"api_key","geminiMode":"auto","codexModel":"old" }'];

function profilePage(storage) {
  const page = createContext({
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
  });
  // Like Playwright, serialize the functions without their module scope.
  page.window = page;
  page.install = runInContext(`(${installCliProfile})`, page);
  page.restore = runInContext(`(${restoreCliProfile})`, page);
  return page;
}

test("both CLI profiles block paid calls before dispatch and restore the exact previous settings", async () => {
  const stateKey = "__profileTest";
  for (const original of originals) {
    const storage = new Map(original === null ? [] : [[key, original]]);
    const page = profilePage(storage);
    const previous = () => {};
    page.__ARCHIMAKER_EVAL_INVOKE__ = previous;
    assert.equal(page.install({ stateKey, model: "diag", effort: "high" }), original);
    const current = JSON.parse(storage.get(key));
    assert.deepEqual(
      [current.openaiMode, current.geminiMode, current.codexModel],
      ["cli", "cli", "diag"],
    );
    assert.throws(() => page.install({ stateKey: "other" }), /busy/);
    for (const [provider, expected, other] of [
      ["codex", "codex_run", "agy_run"],
      ["gemini", "agy_run", "codex_run"],
    ]) {
      const calls = [];
      const native = (command) => calls.push(command);
      const deactivate = page[stateKey].activate(provider, (dispatch) => dispatch());
      const hook = page.__ARCHIMAKER_EVAL_INVOKE__;
      for (const cmd of ["openai_api_run", "gemini_api_run", other, "unknown_run"])
        await assert.rejects(hook(native, cmd), /Blocked evaluation command/);
      assert.deepEqual(calls, []);
      for (const cmd of ["api_key_status", "codex_cancel", expected]) await hook(native, cmd);
      deactivate();
      await assert.rejects(hook(native, expected), /Inactive/);
      assert.deepEqual(calls, ["api_key_status", "codex_cancel", expected]);
    }
    assert.equal(page.restore({ stateKey }), true);
    assert.equal(page.localStorage.getItem(key), original);
    assert.equal(page.__ARCHIMAKER_EVAL_INVOKE__, previous);
    assert.equal(page.__ARCHIMAKER_EVAL_BUSY__, undefined);
    assert.equal(storage.has(ownerKey), false);
  }
});

test("late cleanup after a reload preserves the next runner and its original snapshot", async () => {
  for (const original of originals) {
    const storage = new Map(original === null ? [] : [[key, original]]);
    const first = profilePage(storage);
    first.install({ stateKey: "A", model: "diagnostic", effort: "high" });
    const page = profilePage(storage);
    const api = {};
    assert.equal(page.install({ stateKey: "B" }), original);
    page.__ARCHIMAKER_EVAL_API__ = api;
    const deactivate = page.B.activate("codex", (dispatch) => dispatch());
    const hook = page.__ARCHIMAKER_EVAL_INVOKE__;
    const forced = storage.get(key);
    assert.deepEqual(JSON.parse(storage.get(ownerKey)), { ownerId: "B", settings: original });
    assert.equal(page.restore({ stateKey: "A", installed: true, fallback: original }), null);
    assert.equal(page.__ARCHIMAKER_EVAL_API__, api);
    assert.equal(page.__ARCHIMAKER_EVAL_INVOKE__, hook);
    assert.equal(page.__ARCHIMAKER_EVAL_BUSY__, true);
    assert.equal(storage.get(key), forced);
    assert.equal(JSON.parse(forced).codexModel, original ? "old" : undefined);
    assert.equal(await hook(() => "allowed", "codex_run"), "allowed");
    deactivate();
    assert.equal(page.restore({ stateKey: "B" }), true);
    assert.equal(page.localStorage.getItem(key), original);
    assert.equal(storage.has(ownerKey), false);
    assert.equal(page.__ARCHIMAKER_EVAL_BUSY__, undefined);
    assert.equal(page.__ARCHIMAKER_EVAL_INVOKE__, undefined);
    assert.equal(page.__ARCHIMAKER_EVAL_API__, undefined);
    storage.set(key, "later edit");
    assert.equal(page.restore({ stateKey: "A", installed: true, fallback: original }), null);
    assert.equal(storage.get(key), "later edit");
  }
});

test("the original owner can restore after reload without clearing a new document's globals", () => {
  const storage = new Map([[key, originals[1]]]);
  profilePage(storage).install({ stateKey: "A" });
  const page = profilePage(storage);
  const previous = () => {};
  page.__ARCHIMAKER_EVAL_INVOKE__ = previous;
  assert.equal(page.restore({ stateKey: "A" }), true);
  assert.equal(storage.get(key), originals[1]);
  assert.equal(storage.has(ownerKey), false);
  assert.equal(page.__ARCHIMAKER_EVAL_INVOKE__, previous);
});

test("a stale bundle cannot initialize over the next runner's application API", async () => {
  const storage = new Map();
  profilePage(storage).install({ stateKey: "A" });
  const page = profilePage(storage);
  page.install({ stateKey: "B" });
  const session = {
    send: async (_, { expression }) => {
      runInContext(expression, page);
      return {};
    },
    detach: async () => {},
  };
  const target = { context: () => ({ newCDPSession: async () => session }) };
  const code = 'globalThis.__ARCHIMAKER_EVAL_API__ = "ready";';
  await assert.rejects(initializeEvaluationBundle(target, code, "A"), /Inactive/);
  assert.equal(page.__ARCHIMAKER_EVAL_API__, undefined);
  await initializeEvaluationBundle(target, code, "B");
  assert.equal(page.__ARCHIMAKER_EVAL_API__, "ready");
});

test("the shared IPC bundle refuses missing, inactive and superseded hooks before dispatch", async () => {
  const code = await bundleApplication(`
    import { invoke } from "@tauri-apps/api/core";
    globalThis.testInvoke = invoke;
  `);
  const storage = new Map();
  const page = profilePage(storage);
  const calls = [];
  page.__TAURI_INTERNALS__ = { invoke: (command) => calls.push(command) };
  page.install({ stateKey: "A" });
  runInContext(code, page);
  const deactivate = page.A.activate("codex", (dispatch) => dispatch());
  const hook = page.__ARCHIMAKER_EVAL_INVOKE__;
  await page.testInvoke("codex_run");
  runInContext("delete globalThis.__ARCHIMAKER_EVAL_INVOKE__", page);
  assert.equal(page.__ARCHIMAKER_EVAL_INVOKE__, undefined);
  await assert.rejects(page.testInvoke("openai_api_run"), /Inactive/);
  page.__ARCHIMAKER_EVAL_INVOKE__ = hook;
  page.__ARCHIMAKER_EVAL_BUSY__ = false;
  await assert.rejects(page.testInvoke("codex_run"), /Inactive/);
  page.__ARCHIMAKER_EVAL_BUSY__ = true;
  deactivate();
  page.A.activate("codex", async (dispatch) => {
    await Promise.resolve();
    profilePage(storage).install({ stateKey: "B" });
    return dispatch();
  });
  await assert.rejects(page.testInvoke("codex_run"), /Inactive/);
  assert.deepEqual(calls, ["codex_run"]);
});

test("every live-AI script shares the protocol's CDP default", () => {
  const saved = process.env.ARCHIMAKER_CDP;
  try {
    delete process.env.ARCHIMAKER_CDP;
    assert.equal(evaluationCdp(), "http://127.0.0.1:9333");
    assert.equal(defaultEvaluationCdp, "http://127.0.0.1:9333");
    process.env.ARCHIMAKER_CDP = "http://127.0.0.1:9337";
    assert.equal(evaluationCdp(), "http://127.0.0.1:9337");
  } finally {
    if (saved === undefined) delete process.env.ARCHIMAKER_CDP;
    else process.env.ARCHIMAKER_CDP = saved;
  }
});
