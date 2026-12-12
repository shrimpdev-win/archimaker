import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertIsolatedProfile,
  defaultEvaluationCdp,
  evaluationCdp,
  profileRefusal,
} from "./eval-profile-guard.mjs";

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
