import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyEvaluation, evaluationCases, scoreEvaluation } from "./ai-evaluation.mjs";
import { compatibleEvaluationSource } from "./run-ai-evaluation.mjs";

test("resuming a frozen evaluation permits UI changes but rejects AI and native changes", () => {
  const before = { files: { "src/components/ui.tsx": "a", "src-tauri/src/lib.rs": "r" } };
  const uiOnly = { files: { ...before.files, "src/components/ui.tsx": "b" } };
  assert.equal(
    compatibleEvaluationSource(before, uiOnly, "// old\nconst a = 1;", "// new\nconst a = 1;"),
    true,
  );
  assert.equal(compatibleEvaluationSource(before, uiOnly, "const a = 1;", "const a = 2;"), false);
  assert.equal(
    compatibleEvaluationSource(before, uiOnly, 'const a = "a b";', 'const a = "ab";'),
    false,
  );
  const native = { files: { ...before.files, "src-tauri/src/lib.rs": "changed" } };
  assert.equal(compatibleEvaluationSource(before, native, "const a = 1;", "const a = 1;"), false);
});

// Synthetic ratings test the evaluator, never model quality or actual execution.
function ratedFixture() {
  const document = emptyEvaluation();
  document.sourceRevision = "synthetic-test";
  document.reviewer = "unit-test";
  for (const item of document.cases) {
    item.execution = {
      model: "fixture",
      completedAt: "2026-11-06",
      requestFile: "fixture.json",
      outputFile: "fixture.png",
      outputSha256: "test-only",
    };
    item.notes = "Synthetic fixture";
    item.referenceObservations = "Synthetic fixture";
    item.ratings = Object.fromEntries(item.criteria.map((key) => [key, 1]));
  }
  return document;
}

test("the plan preserves all stages, providers and their input dependencies", () => {
  const cases = evaluationCases();
  assert.equal(cases.filter((item) => item.operation !== "extractCamera").length, 44);
  assert.equal(cases.filter((item) => item.operation === "extractCamera").length, 8);
  assert.equal(new Set(cases.map((item) => item.id)).size, 52);
  for (const item of cases.filter((item) => item.sourceId)) {
    const sourceIndex = cases.findIndex((source) => source.id === item.sourceId);
    assert.ok(sourceIndex >= 0 && sourceIndex < cases.indexOf(item));
  }
});

test("unexecuted or missing cases cannot produce passing scores", () => {
  const empty = scoreEvaluation(emptyEvaluation());
  assert.equal(empty.status, "incomplete");
  assert.equal(empty.scores, null);
  const missing = ratedFixture();
  missing.cases.pop();
  assert.equal(scoreEvaluation(missing).status, "incomplete");
  const changed = ratedFixture();
  changed.cases[0].params.guide = "balanced";
  assert.equal(scoreEvaluation(changed).status, "incomplete");
  const narrowed = ratedFixture();
  narrowed.cases[0].criteria.pop();
  assert.equal(scoreEvaluation(narrowed).status, "incomplete");
});

test("each current mode, provider and axis must reach 98 independently", () => {
  const document = ratedFixture();
  document.threshold = 0;
  document.cases[0].ratings.azimuth = 0;
  const result = scoreEvaluation(document);
  assert.equal(result.status, "fail");
  assert.equal(result.scores["P1/codex/azimuth"].score, (100 * 6) / 7);
  assert.equal(result.scores["P1/codex/azimuthAndHeight"].score, (100 * 5) / 6);
  assert.equal(result.scores["P2/codex/azimuth"].score, 100);
});

test("unspecified axes are fixed before execution and never count as successes", () => {
  const document = ratedFixture();
  const top = document.cases.find((item) => item.id === "p1-codex-6");
  assert.deepEqual(top.unscoredAxes, ["azimuth", "composition"]);
  assert.deepEqual(top.criteria, ["height", "projection"]);
  const iso = document.cases.find((item) => item.id === "p1-codex-7");
  assert.deepEqual(iso.criteria, ["azimuth", "projection"]);
  const scores = scoreEvaluation(document).scores;
  for (const stage of ["P1", "P2"]) {
    for (const provider of ["codex", "gemini"]) {
      for (const [axis, total] of Object.entries({
        azimuth: 7,
        height: 7,
        projection: 6,
        composition: 6,
        azimuthAndHeight: 6,
      })) {
        assert.equal(scores[`${stage}/${provider}/${axis}`].total, total);
      }
    }
  }
  top.criteria.push("azimuth");
  assert.equal(scoreEvaluation(document).status, "incomplete");
});

test("unknown handling and copy prevention cannot be excluded from scoring", () => {
  for (const [id, criterion] of [
    ["p4a-codex-6", "unknownHandling"],
    ["p4b-codex-1", "noReferenceCopy"],
  ]) {
    const document = ratedFixture();
    delete document.cases.find((item) => item.id === id).ratings[criterion];
    assert.equal(scoreEvaluation(document).status, "incomplete");
  }
});
