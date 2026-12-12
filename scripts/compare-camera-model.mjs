import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { assertIsolatedProfile, evaluationCdp } from "./eval-profile-guard.mjs";

// Controlled diagnostic: reuse the exact archived native camera-analysis
// requests and images, changing only the requested model and request ID.
// This never supplies a complete-project quality score or retries a request.
const [baselineDirectory, outputDirectory, model] = process.argv.slice(2);
if (!baselineDirectory || !outputDirectory || !model)
  throw new Error("Usage: node scripts/compare-camera-model.mjs <baseline> <new-output> <model>");
const baseline = resolve(baselineDirectory);
const destination = resolve(outputDirectory);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const save = async (file, value) => {
  await writeFile(resolve(destination, file), `${JSON.stringify(value, null, 2)}\n`, {
    flag: "wx",
  });
};
await mkdir(destination, { recursive: true });
await save("comparison.json", {
  purpose: "Model-only comparison against archived inputs; not a complete evaluation",
  baseline,
  model,
  createdAt: new Date().toISOString(),
  cases: 8,
  imageGenerations: 0,
});
const browser = await chromium.connectOverCDP(evaluationCdp());
try {
  const pages = browser.contexts().flatMap((context) => context.pages());
  if (pages.length !== 1 || !(await pages[0].evaluate(() => Boolean(window.isTauri))))
    throw new Error("Expected one isolated native Tauri page");
  const page = pages[0];
  await assertIsolatedProfile(page);
  for (let index = 1; index <= 8; index++) {
    const id = `p4a-codex-${index}`;
    const requestPath = resolve(baseline, "requests", `${id}.json`);
    const archived = JSON.parse(await readFile(requestPath, "utf8"));
    if (archived.ipc.command !== "codex_run" || archived.ipc.req.wantImage !== false)
      throw new Error(`${id}: expected text-only Codex request`);
    const images = [];
    for (const descriptor of archived.ipc.req.images) {
      const bytes = await readFile(resolve(baseline, descriptor.file));
      if (hash(bytes) !== descriptor.sha256) throw new Error(`${id}: input hash mismatch`);
      images.push({ mimeType: descriptor.mimeType, data: bytes.toString("base64") });
    }
    const request = { ...archived.ipc.req, model, requestId: randomUUID(), images };
    await save(`${id}-request.json`, {
      ...archived,
      model,
      comparedWith: requestPath,
      startedAt: new Date().toISOString(),
      ipc: { command: "codex_run", req: { ...request, images: archived.ipc.req.images } },
    });
    console.log(`Starting ${id} (${model}, ${request.effort})`);
    try {
      const response = await page.evaluate(
        (req) => window.__TAURI_INTERNALS__.invoke("codex_run", { req }),
        request,
      );
      await save(`${id}-native.json`, response);
      const result = JSON.parse(response.text);
      const schema = request.outputSchema;
      for (const key of schema.required) {
        const field = schema.properties[key];
        if (typeof result[key] !== "string" || (field.enum && !field.enum.includes(result[key])))
          throw new Error(`${id}: invalid response field ${key}`);
      }
      if (Object.keys(result).some((key) => !schema.properties[key]))
        throw new Error(`${id}: unexpected response field`);
      await save(`${id}.json`, {
        result,
        model: response.model,
        completedAt: new Date().toISOString(),
      });
      console.log(`Completed ${id}`);
    } catch (error) {
      await save(`${id}-error.json`, {
        code: error.code ?? error.name ?? "comparison_error",
        message: error.message ?? "Model comparison failed",
        completedAt: new Date().toISOString(),
      });
      throw new Error(`Stopped at ${id}; inspect saved evidence. No automatic retry.`);
    }
  }
} finally {
  await browser.close();
}
