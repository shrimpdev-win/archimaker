import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// This tool prepares and checks evidence; it never launches a provider or app.
const brief =
  "경사지에 자리한 2층 단독주택. 노출콘크리트와 목재 루버, 남향 대형 창, 거실 앞 데크와 얕은 수공간.";
const cameras = [
  "p2.he.af.l35.dfull.cc.vc",
  "p2.he.af-l.l24.dfull.cth",
  "p3.hw.af-r.l17.dfull",
  "hdr.ab-l.l50.dctx",
  "ha.af-l.dctx.cmin",
  "porth.ht",
  "piso.af-r",
  "p1.he.af.l85.ddet.cfr",
];
const axes = ["azimuth", "height", "projection", "composition"];
const axisPrefixes = {
  azimuth: ["a"],
  height: ["h"],
  projection: ["p"],
  composition: ["c", "d"],
};
const moves = [
  "orbit-left",
  "orbit-right",
  "lower",
  "higher",
  "closer",
  "wider",
  "frontal",
  "straighten",
];

export function evaluationCases() {
  const cases = [];
  for (const stage of ["P1", "P2"]) {
    for (const provider of ["codex", "gemini"]) {
      cameras.forEach((cameraCode, index) => {
        // Freeze applicability before seeing outputs: unspecified axes are
        // neither successes nor failures and must not inflate denominators.
        const tokens = cameraCode.split(".");
        const specifiedAxes = axes.filter((axis) =>
          tokens.some((token) => axisPrefixes[axis].some((prefix) => token.startsWith(prefix))),
        );
        cases.push({
          id: `${stage.toLowerCase()}-${provider}-${index + 1}`,
          stage,
          provider,
          operation: "generate",
          params: {
            prompt: brief,
            buildingType: "house",
            style: "modern",
            lighting: "golden",
            aspectRatio: "16:9",
            quality: "draft",
            count: 1,
            promptMode: "compose",
            cameraCode,
            guide: stage === "P1" ? "off" : "balanced",
            guideSource: "generated",
          },
          unscoredAxes: axes.filter((axis) => !specifiedAxes.includes(axis)),
          criteria: stage === "P1" ? specifiedAxes : [...specifiedAxes, "noGuideCopy"],
        });
      });
    }
  }
  cameras.forEach((cameraCode, index) => {
    cases.push({
      id: `p4a-codex-${index + 1}`,
      stage: "P4-A",
      provider: "codex",
      operation: "extractCamera",
      sourceId: `p2-codex-${index + 1}`,
      requestedCamera: cameraCode,
      // Grade against the observed source image, not blindly against its request.
      criteria: ["azimuth", "height", "projection", "composition", "unknownHandling"],
    });
  });
  for (const index of [1, 2, 3, 5]) {
    cases.push({
      id: `p4b-codex-${index}`,
      stage: "P4-B",
      provider: "codex",
      operation: "generate",
      sourceAsset: `docs/eval/assets/p4b-edges-${index}.png`,
      params: {
        prompt: brief,
        buildingType: "house",
        style: "modern",
        lighting: "golden",
        aspectRatio: "16:9",
        quality: "draft",
        count: 1,
        promptMode: "compose",
        guide: "balanced",
        guideSource: "photo-edges",
      },
      criteria: ["followsCamera", "noReferenceCopy"],
    });
  }
  for (const move of moves) {
    cases.push({
      id: `p5-codex-${move}`,
      stage: "P5",
      provider: "codex",
      operation: "transform",
      sourceId: "p2-codex-2",
      params: {
        mode: "transform",
        prompt: "",
        selections: { camera: move },
        quality: "draft",
        count: 1,
      },
      criteria: ["buildingIdentity", "requestedMovement"],
    });
  }
  return cases;
}

// Fixed in code on purpose: the `threshold` stored in an evaluation document
// only records the bar it was prepared for and can never lower it (a test
// sets it to 0 and still expects a failure).
export const PASS_THRESHOLD = 98;

export function emptyEvaluation() {
  return {
    version: 2,
    createdAt: new Date().toISOString(),
    sourceRevision: null,
    reviewer: null,
    threshold: PASS_THRESHOLD,
    cases: evaluationCases().map((item) => ({
      ...item,
      execution: null,
      referenceObservations: null,
      ratings: Object.fromEntries(item.criteria.map((criterion) => [criterion, null])),
      notes: "",
    })),
  };
}

export function scoreEvaluation(document) {
  const expected = evaluationCases();
  const pending = [];
  const groups = new Map();
  if (document.version !== 2) pending.push("Expected evaluation protocol version 2");
  if (!document.sourceRevision || !document.reviewer) pending.push("Missing revision or reviewer");
  const records = Array.isArray(document.cases) ? document.cases : [];
  if (records.length !== expected.length) pending.push("The evaluation must contain all 52 cases");
  for (const item of expected) {
    const matches = records.filter((record) => record.id === item.id);
    if (matches.length !== 1) {
      pending.push(`${item.id}: missing or duplicate case`);
      continue;
    }
    const record = matches[0];
    if (
      Object.keys(item).some((key) => JSON.stringify(record[key]) !== JSON.stringify(item[key]))
    ) {
      pending.push(`${item.id}: case inputs or criteria changed`);
    }
    const execution = record.execution;
    if (
      !execution?.model ||
      !execution?.completedAt ||
      !execution?.requestFile ||
      !execution?.outputFile ||
      !execution?.outputSha256
    ) {
      pending.push(`${item.id}: missing execution evidence`);
    }
    if (!record.notes?.trim()) pending.push(`${item.id}: missing observation notes`);
    if (item.stage === "P4-A" && !record.referenceObservations?.trim())
      pending.push(`${item.id}: missing observed source-image ground truth`);
    const add = (criterion, value) => {
      const key = `${item.stage}/${item.provider}/${criterion}`;
      const group = groups.get(key) ?? { passed: 0, total: 0 };
      group.total += 1;
      if (value === 1) group.passed += 1;
      if (value !== 0 && value !== 1) pending.push(`${item.id}/${criterion}: ungraded`);
      groups.set(key, group);
    };
    for (const criterion of item.criteria) add(criterion, record.ratings?.[criterion]);
    if (
      (item.stage === "P1" || item.stage === "P2") &&
      item.criteria.includes("azimuth") &&
      item.criteria.includes("height")
    ) {
      const a = record.ratings?.azimuth;
      const h = record.ratings?.height;
      add(
        "azimuthAndHeight",
        [a, h].every((v) => v === 0 || v === 1) ? Number(a === 1 && h === 1) : null,
      );
    }
  }
  const scores = Object.fromEntries(
    [...groups].map(([key, value]) => [
      key,
      {
        ...value,
        score: (100 * value.passed) / value.total,
      },
    ]),
  );
  return {
    status: pending.length
      ? "incomplete"
      : Object.values(scores).every((v) => v.score >= PASS_THRESHOLD)
        ? "pass"
        : "fail",
    pending,
    // Do not present unfinished evaluation rows as real quality scores.
    scores: pending.length ? null : scores,
  };
}

async function main() {
  const [command, file] = process.argv.slice(2);
  if (command === "prepare" && file) {
    const target = resolve(file);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, `${JSON.stringify(emptyEvaluation(), null, 2)}\n`, { flag: "wx" });
    console.log(`Prepared 44 image tasks and 8 analyses: ${target}. No provider was called.`);
    return;
  }
  if (command === "score" && file) {
    const target = resolve(file);
    const document = JSON.parse(await readFile(target, "utf8"));
    const result = scoreEvaluation(document);
    if (result.status !== "incomplete") {
      for (const record of document.cases) {
        const output = await readFile(resolve(dirname(target), record.execution.outputFile));
        const actualHash = createHash("sha256").update(output).digest("hex");
        if (actualHash !== record.execution.outputSha256.toLowerCase())
          throw new Error(`${record.id}: output evidence hash mismatch`);
        const request = JSON.parse(
          await readFile(resolve(dirname(target), record.execution.requestFile), "utf8"),
        );
        if (request.caseId !== record.id || request.provider !== record.provider)
          throw new Error(`${record.id}: request evidence does not match case`);
      }
    }
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.status === "pass" ? 0 : 1;
    return;
  }
  throw new Error("Usage: node scripts/ai-evaluation.mjs prepare|score <evaluation.json>");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
