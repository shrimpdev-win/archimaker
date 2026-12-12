import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { chromium } from "@playwright/test";
import { assertIsolatedProfile, evaluationCdp } from "./eval-profile-guard.mjs";
import {
  bundleApplication,
  initializeEvaluationBundle,
  sourceFingerprint,
} from "./run-ai-evaluation.mjs";

// Current-app diagnostic on eight fixed archived inputs. This is not the
// 52-case evaluation, does not generate images, and never resumes or retries.
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const timestamp = () => new Date().toISOString();
const extensions = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp" };

function inside(directory, file) {
  if (typeof file !== "string") throw new Error("Missing archived artifact path");
  const target = resolve(directory, file);
  const rel = relative(directory, target);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error("Artifact path must remain inside its evaluation directory");
  return target;
}

function errorEvidence(error) {
  const scrub = (value) =>
    String(value)
      .replace(/\b(?:cookie|set-cookie|authorization)\s*:\s*[^\r\n]*/gi, "[redacted header]")
      .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
      .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,})\b/g, "[redacted]")
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted]")
      .replace(
        /((?:access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|cookie|password|token|secret)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,
        "$1[redacted]",
      );
  return {
    code: scrub(error?.code ?? error?.name ?? "analysis_diagnostic_error"),
    message: scrub(error?.message ?? "Camera-analysis diagnostic failed"),
  };
}

async function archivedCases(baseline) {
  const cases = [];
  for (let index = 1; index <= 8; index++) {
    const id = `p4a-codex-${index}`;
    const requestFile = `requests/${id}.json`;
    const requestBytes = await readFile(inside(baseline, requestFile));
    const archived = JSON.parse(requestBytes.toString("utf8"));
    const req = archived.ipc?.req;
    if (
      archived.caseId !== id ||
      archived.provider !== "codex" ||
      archived.ipc?.command !== "codex_run" ||
      req?.wantImage !== false ||
      !Array.isArray(req.images) ||
      req.images.length !== 1 ||
      archived.source?.caseId !== `p2-codex-${index}`
    )
      throw new Error(`${id}: expected the archived text-only analysis of its fixed P2 input`);
    const descriptor = req.images[0];
    if (!extensions[descriptor.mimeType] || !/^[a-f\d]{64}$/i.test(descriptor.sha256))
      throw new Error(`${id}: invalid archived input descriptor`);
    const bytes = await readFile(inside(baseline, descriptor.file));
    const sha256 = hash(bytes);
    if (
      !bytes.length ||
      sha256 !== descriptor.sha256.toLowerCase() ||
      bytes.length !== descriptor.bytes ||
      sha256 !== archived.source.sha256 ||
      sha256 !== hash(await readFile(inside(baseline, archived.source.file)))
    )
      throw new Error(`${id}: archived input or original P2 source hash mismatch`);
    cases.push({
      id,
      requestFile,
      requestSha256: hash(requestBytes),
      source: archived.source,
      archivedInput: descriptor,
      input: {
        file: `inputs/${id}-1${extensions[descriptor.mimeType]}`,
        mimeType: descriptor.mimeType,
        sha256,
        bytes: bytes.length,
      },
      bytes,
    });
  }
  return cases;
}

async function main() {
  const [baselineDirectory, outputDirectory, model, effort, ...extra] = process.argv.slice(2);
  if (
    !baselineDirectory ||
    !outputDirectory ||
    !model?.trim() ||
    !["low", "medium", "high"].includes(effort) ||
    extra.length
  )
    throw new Error(
      "Usage: node scripts/evaluate-camera-analysis.mjs <baseline-dir> <new-output-dir> <model> <low|medium|high>",
    );
  const baseline = resolve(baselineDirectory);
  const destination = resolve(outputDirectory);
  const cases = await archivedCases(baseline);
  const fingerprint = await sourceFingerprint();
  const code = await bundleApplication();
  if ((await sourceFingerprint()).revision !== fingerprint.revision)
    throw new Error("Application source changed while building the diagnostic bundle");
  const bundleSha256 = hash(code);
  // Claim a brand-new directory; even a failed or interrupted run cannot be
  // overwritten by invoking this CLI again with the same destination.
  await mkdir(dirname(destination), { recursive: true });
  await mkdir(destination);
  const save = async (file, value) => {
    const path = inside(destination, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
  };
  const startedAt = timestamp();
  const cdp = evaluationCdp();
  const completedCaseIds = [];
  // Node-side copy of the app's own AI settings: the in-page copy is lost if
  // the page reloads mid-run, and then this is the only way to put them back.
  let previousSettings;
  let active;
  let browser;
  let page;
  let failure;
  let settingsRestored = null;
  let settingsInstalled = false;
  let nativeRequestCount = 0;
  const stateKey = `__archimakerAnalysisState_${randomUUID().replaceAll("-", "")}`;
  const binding = `__archimakerAnalysisPersist_${randomUUID().replaceAll("-", "")}`;
  try {
    await save("analysis.json", {
      purpose:
        "Current application camera-analysis diagnostic; not the complete 52-case evaluation",
      baseline,
      startedAt,
      requestedModel: model,
      requestedEffort: effort,
      effortPolicy: "The unmodified app chooses the actual analysis effort; each IPC records it.",
      plannedCases: 8,
      plannedTextOnlyRequests: 8,
      plannedImageGenerations: 0,
      automaticRetries: false,
      sourceRevision: fingerprint.revision,
      sourceFiles: fingerprint.files,
      bundleFile: "app-evaluation.js",
      bundleSha256,
      cases: cases.map(({ bytes: _bytes, ...item }) => item),
    });
    await writeFile(inside(destination, "app-evaluation.js"), code, { flag: "wx" });
    await mkdir(inside(destination, "inputs"));
    for (const item of cases)
      await writeFile(inside(destination, item.input.file), item.bytes, { flag: "wx" });

    browser = await chromium.connectOverCDP(cdp);
    const pages = browser.contexts().flatMap((context) => context.pages());
    if (
      pages.length !== 1 ||
      !(await pages[0].evaluate(() =>
        Boolean(window.isTauri && typeof window.__TAURI_INTERNALS__?.invoke === "function"),
      ))
    )
      throw new Error("Expected exactly one isolated native Tauri page");
    await assertIsolatedProfile(pages[0]);
    page = pages[0];
    await page.exposeFunction(binding, async (event) => {
      if (!active || event.command !== "codex_run") throw new Error("Unexpected analysis IPC");
      const { item } = active;
      if (event.kind === "request") {
        if (active.requestRecorded) throw new Error(`${item.id}: automatic retry is forbidden`);
        active.requestRecorded = true;
        const req = event.request;
        if (
          req?.wantImage !== false ||
          req.model !== model ||
          typeof req.effort !== "string" ||
          typeof req.prompt !== "string" ||
          !req.outputSchema ||
          !Array.isArray(req.images) ||
          req.images.length !== 1 ||
          req.images[0].mimeType !== item.input.mimeType ||
          hash(Buffer.from(req.images[0].data, "base64")) !== item.input.sha256
        )
          throw new Error(`${item.id}: actual app request violates the fixed text-only diagnostic`);
        if ((await sourceFingerprint()).revision !== fingerprint.revision)
          throw new Error(`${item.id}: application source changed before native invocation`);
        const allowed = [
          "prompt",
          "model",
          "effort",
          "developerInstructions",
          "outputSchema",
          "jsonSchema",
          "wantImage",
          "requestId",
        ];
        const recorded = Object.fromEntries(
          allowed.filter((key) => req[key] !== undefined).map((key) => [key, req[key]]),
        );
        await save(`requests/${item.id}.json`, {
          caseId: item.id,
          provider: "codex",
          params: { provider: "codex" },
          startedAt: active.startedAt,
          requestRecordedAt: timestamp(),
          requestedModel: model,
          requestedEffort: effort,
          sourceRevision: fingerprint.revision,
          bundleSha256,
          baselineRequest: { file: item.requestFile, sha256: item.requestSha256 },
          source: item.source,
          ipc: { command: event.command, req: { ...recorded, images: [item.input] } },
        });
        nativeRequestCount++;
      } else if (event.kind === "response") {
        // Unexpected returned images are preserved as files, never inline data.
        const images = [];
        for (const [index, image] of (event.response.images ?? []).entries()) {
          const bytes = Buffer.from(image.data, "base64");
          const extension = extensions[image.mimeType];
          if (!extension) throw new Error(`${item.id}: unsupported native response image type`);
          const file = `outputs/${item.id}-unexpected-${index + 1}${extension}`;
          await mkdir(inside(destination, "outputs"), { recursive: true });
          await writeFile(inside(destination, file), bytes, { flag: "wx" });
          images.push({ file, sha256: hash(bytes), mimeType: image.mimeType, bytes: bytes.length });
        }
        await save(`responses/${item.id}-native.json`, {
          ...event.response,
          images,
          receivedAt: timestamp(),
        });
        active.responseRecorded = true;
        if (images.length) throw new Error(`${item.id}: text-only analysis returned images`);
      } else if (event.kind === "error") {
        await save(`responses/${item.id}-error.json`, {
          ...errorEvidence(event.error),
          completedAt: timestamp(),
        });
      } else throw new Error("Unknown analysis checkpoint");
    });
    previousSettings = await page.evaluate(
      ({ stateKey, model, effort }) => {
        if (window.__ARCHIMAKER_EVAL_BUSY__ || window[stateKey])
          throw new Error("Isolated evaluation page is busy");
        const settings = localStorage.getItem("archimaker:ai-settings");
        const parsed = settings === null ? {} : JSON.parse(settings);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
          throw new Error("Existing AI settings are not an object");
        window[stateKey] = {
          settings,
          api: window.__ARCHIMAKER_EVAL_API__,
          observer: window.__ARCHIMAKER_EVAL_INVOKE__,
          busy: window.__ARCHIMAKER_EVAL_BUSY__,
        };
        window.__ARCHIMAKER_EVAL_BUSY__ = true;
        localStorage.setItem(
          "archimaker:ai-settings",
          JSON.stringify({ ...parsed, codexModel: model, codexEffort: effort }),
        );
        return settings;
      },
      { stateKey, model, effort },
    );
    settingsInstalled = true;
    // Also on disk, so a crashed run can still be undone by hand.
    await save("settings-before.json", {
      key: "archimaker:ai-settings",
      value: previousSettings,
    });
    await initializeEvaluationBundle(page, code);
    for (const item of cases) {
      active = { item, startedAt: timestamp(), requestRecorded: false, responseRecorded: false };
      await save(`attempts/${item.id}-started.json`, {
        caseId: item.id,
        startedAt: active.startedAt,
      });
      if ((await sourceFingerprint()).revision !== fingerprint.revision)
        throw new Error(`${item.id}: application source changed; use a new diagnostic directory`);
      if (
        hash(await readFile(inside(baseline, item.requestFile))) !== item.requestSha256 ||
        hash(await readFile(inside(baseline, item.archivedInput.file))) !== item.input.sha256 ||
        hash(await readFile(inside(destination, item.input.file))) !== item.input.sha256
      )
        throw new Error(`${item.id}: archived request or fixed input changed`);
      console.log(`Starting ${item.id}`);
      const outcome = await page.evaluate(
        async ({ input, binding }) => {
          const api = window.__ARCHIMAKER_EVAL_API__;
          if (typeof api?.extractCamera !== "function") throw new Error("Missing application API");
          const previousObserver = window.__ARCHIMAKER_EVAL_INVOKE__;
          const evidence = (error) => ({
            name: error?.name,
            code: error?.code,
            message: error?.message,
          });
          window.__ARCHIMAKER_EVAL_INVOKE__ = async (nativeInvoke, command, args, options) => {
            if (command === "agy_run") throw new Error("Only text-only Codex analysis is allowed");
            if (command !== "codex_run") return nativeInvoke(command, args, options);
            // Persist and validate before delegating the untouched app request.
            await window[binding]({ kind: "request", command, request: args.req });
            let response;
            try {
              response = await nativeInvoke(command, args, options);
            } catch (error) {
              await window[binding]({ kind: "error", command, error: evidence(error) });
              throw error;
            }
            await window[binding]({ kind: "response", command, response });
            return response;
          };
          try {
            const bytes = Uint8Array.from(atob(input.data), (character) => character.charCodeAt(0));
            const result = await api.extractCamera(
              { provider: "codex" },
              new Blob([bytes], { type: input.mimeType }),
            );
            return { ok: true, result };
          } catch (error) {
            return { ok: false, error: evidence(error) };
          } finally {
            if (previousObserver === undefined) delete window.__ARCHIMAKER_EVAL_INVOKE__;
            else window.__ARCHIMAKER_EVAL_INVOKE__ = previousObserver;
          }
        },
        { input: { data: item.bytes.toString("base64"), mimeType: item.input.mimeType }, binding },
      );
      if (!outcome.ok)
        throw Object.assign(
          new Error(outcome.error.message ?? "Application analysis failed"),
          outcome.error,
        );
      if (!active.requestRecorded || !active.responseRecorded)
        throw new Error(`${item.id}: real native request/response evidence is missing`);
      const completedAt = timestamp();
      await save(`outputs/${item.id}.json`, {
        caseId: item.id,
        startedAt: active.startedAt,
        completedAt,
        response: outcome.result,
      });
      completedCaseIds.push(item.id);
      console.log(`Completed ${item.id}`);
      active = null;
    }
  } catch (error) {
    failure = errorEvidence(error);
    await save(active ? `failures/${active.item.id}.json` : "failure.json", {
      caseId: active?.item.id ?? null,
      startedAt: active?.startedAt ?? startedAt,
      completedAt: timestamp(),
      ...failure,
      automaticRetryPerformed: false,
    });
  } finally {
    if (page) {
      let cleanupError;
      try {
        settingsRestored = await page.evaluate(
          ({ stateKey, installed, fallback }) => {
            const previous =
              window[stateKey] ?? (installed ? { settings: fallback ?? null } : undefined);
            if (!previous) return null;
            if (previous.settings === null) localStorage.removeItem("archimaker:ai-settings");
            else localStorage.setItem("archimaker:ai-settings", previous.settings);
            for (const [key, value] of [
              ["__ARCHIMAKER_EVAL_API__", previous.api],
              ["__ARCHIMAKER_EVAL_INVOKE__", previous.observer],
              ["__ARCHIMAKER_EVAL_BUSY__", previous.busy],
            ]) {
              if (value === undefined) delete window[key];
              else window[key] = value;
            }
            const restored = localStorage.getItem("archimaker:ai-settings") === previous.settings;
            delete window[stateKey];
            return restored;
          },
          { stateKey, installed: settingsInstalled, fallback: previousSettings },
        );
        if (settingsInstalled && settingsRestored !== true)
          cleanupError = new Error("Could not verify isolated profile settings restoration");
      } catch (error) {
        cleanupError = error;
      }
      if (cleanupError) {
        settingsRestored = false;
        failure ??= errorEvidence(cleanupError);
        await save("cleanup-error.json", {
          ...errorEvidence(cleanupError),
          recordedAt: timestamp(),
        });
      }
    }
    try {
      if (browser) await browser.close();
    } catch (error) {
      failure ??= errorEvidence(error);
      await save("disconnect-error.json", { ...errorEvidence(error), recordedAt: timestamp() });
    }
    await save("summary.json", {
      status: failure ? "failed" : "completed",
      startedAt,
      completedAt: timestamp(),
      completedCaseIds,
      pendingCaseIds: cases
        .filter((item) => !completedCaseIds.includes(item.id))
        .map((item) => item.id),
      nativeRequestCount,
      imageGenerationRequests: 0,
      automaticRetries: false,
      settingsRestored,
      error: failure ?? null,
      scores: null,
      isCompleteEvaluation: false,
    });
  }
  if (failure) throw new Error("Diagnostic stopped; inspect saved evidence. No automatic retry.");
  console.log("Completed eight text-only camera analyses; this is not an overall quality score.");
}

main().catch((error) => {
  console.error(errorEvidence(error).message);
  process.exitCode = 1;
});
