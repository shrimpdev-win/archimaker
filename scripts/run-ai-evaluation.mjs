import { createHash, randomUUID } from "node:crypto";
import {
  link,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { emptyEvaluation, evaluationCases } from "./ai-evaluation.mjs";
import {
  assertIsolatedProfile,
  evaluationCdp,
  installCliProfile,
  restoreCliProfile,
} from "./eval-profile-guard.mjs";

// prepare never starts an app or AI request. Only an explicit run command does.
// Run through the unchanged app modules and the real Tauri IPC implementation.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const entry = `
import { generate, edit, extractCamera } from "@/lib/ai/index";
import { decodeCamera } from "@/lib/camera/spec";
import { renderCameraGuideBlob } from "@/lib/camera/guide";
globalThis.__ARCHIMAKER_EVAL_API__ = { generate, edit, extractCamera, decodeCamera, renderCameraGuideBlob };
`;
const bundleName = "app-evaluation.js";
const manifestName = "evaluation.json";
const validationInitialization = {
  method: "CDP Runtime.evaluate",
  allowUnsafeEvalBlockedByCSP: false,
  reason:
    "Initialize the unchanged application bundle under the native CSP so Zod detects the same eval availability as the product, including after asynchronous guide rendering.",
};

function inside(directory, name) {
  const target = resolve(directory, name);
  const rel = relative(directory, target);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Invalid artifact path: ${name}`);
  }
  return target;
}

async function jsonFile(path, data, exclusive = false) {
  await mkdir(dirname(path), { recursive: true });
  const content = `${JSON.stringify(data, null, 2)}\n`;
  if (exclusive) return writeFile(path, content, { flag: "wx" });
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, content, { flag: "wx" });
  await rename(temporary, path);
}

function errorEvidence(error) {
  const scrub = (text) =>
    String(text)
      .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
      .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,})\b/g, "[redacted]");
  return {
    code: scrub(error?.code ?? error?.name ?? "execution_error"),
    message: scrub(error?.message ?? "Evaluation execution failed"),
  };
}

export async function sourceFingerprint() {
  const files = [
    "package.json",
    "pnpm-lock.yaml",
    // Changes to the bundled IPC guard must invalidate old prepared bundles.
    "scripts/run-ai-evaluation.mjs",
    "src-tauri/Cargo.toml",
    "src-tauri/Cargo.lock",
    "src-tauri/tauri.conf.json",
  ];
  async function visit(directory) {
    for (const item of await readdir(resolve(root, directory), { withFileTypes: true })) {
      const name = `${directory}/${item.name}`;
      if (item.isDirectory()) await visit(name);
      else if (/\.(?:ts|tsx|css|rs)$/.test(name) && !/\.(?:test|spec)\.tsx?$/.test(name))
        files.push(name);
    }
  }
  await visit("src");
  await visit("src-tauri/src");
  for (const item of evaluationCases()) if (item.sourceAsset) files.push(item.sourceAsset);
  const hashes = {};
  for (const file of [...new Set(files)].sort())
    hashes[file] = sha256(await readFile(resolve(root, file)));
  return { revision: `sha256:${sha256(JSON.stringify(hashes))}`, files: hashes };
}

export async function bundleApplication(entrySource = entry) {
  const viteRequire = createRequire(
    createRequire(require.resolve("vitest/package.json")).resolve("vite"),
  );
  const { rolldown } = await import(pathToFileURL(viteRequire.resolve("rolldown")).href);
  const entryId = "\0archimaker-evaluation-entry";
  const ipcId = "\0archimaker-evaluation-ipc-observer";
  const corePath = require
    .resolve("@tauri-apps/api/core")
    .replace(/\.cjs$/, ".js")
    .replaceAll("\\", "/");
  const ipcObserver = `
import { invoke as nativeInvoke, isTauri } from ${JSON.stringify(corePath)};
export { isTauri };
const ownerId = globalThis.__ARCHIMAKER_EVAL_INVOKE__?.ownerId;
export async function invoke(command, args, options) {
  const observe = globalThis.__ARCHIMAKER_EVAL_INVOKE__;
  if (!ownerId || globalThis.__ARCHIMAKER_EVAL_BUSY__ !== true ||
      typeof observe !== "function" || observe.ownerId !== ownerId)
    throw new Error("Inactive evaluation profile guard");
  return observe(nativeInvoke, command, args, options);
}
`;
  const bundle = await rolldown({
    cwd: root,
    input: entryId,
    platform: "browser",
    resolve: { alias: { "@": resolve(root, "src") } },
    plugins: [
      {
        name: "archimaker-evaluation-entry",
        resolveId: (id) =>
          id === entryId ? entryId : id === "@tauri-apps/api/core" ? ipcId : null,
        load: (id) => (id === entryId ? entrySource : id === ipcId ? ipcObserver : null),
      },
    ],
    onwarn(warning, handler) {
      if (warning.code !== "MODULE_LEVEL_DIRECTIVE") handler(warning);
    },
  });
  try {
    const { output } = await bundle.generate({ format: "iife", sourcemap: false });
    if (output.length !== 1 || output[0].type !== "chunk")
      throw new Error("Expected one self-contained browser bundle");
    return output[0].code;
  } finally {
    await bundle.close();
  }
}

export async function initializeEvaluationBundle(page, code, stateKey) {
  const session = await page.context().newCDPSession(page);
  try {
    // Playwright's default evaluation can let Zod's initial eval probe pass,
    // while a later parser compilation after an await is blocked by the CSP.
    const { exceptionDetails } = await session.send("Runtime.evaluate", {
      // A reload between installation and CDP evaluation may have handed the
      // document to another runner. Do not replace its application API.
      expression: `if (globalThis.__ARCHIMAKER_EVAL_INVOKE__?.ownerId !== ${JSON.stringify(stateKey)})
        throw new Error("Inactive evaluation profile guard");
        ${code}`,
      allowUnsafeEvalBlockedByCSP: false,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails)
      throw new Error(
        exceptionDetails.exception?.description ??
          exceptionDetails.text ??
          "Evaluation bundle initialization failed",
      );
  } finally {
    await session.detach();
  }
}

// UI-only fixes must not discard paid evaluation evidence. A resume still
// executes the frozen bundle; accept a changed tree only when its compiled AI
// bundle is identical (ignoring comments) and all native inputs are unchanged.
export function compatibleEvaluationSource(prepared, current, preparedCode, currentCode) {
  const changedFiles = [
    ...new Set([...Object.keys(prepared.files), ...Object.keys(current.files)]),
  ].filter((file) => prepared.files[file] !== current.files[file]);
  if (changedFiles.some((file) => file.startsWith("src-tauri/"))) return false;
  const ts = require("typescript");
  const canonical = (code) =>
    ts.transpileModule(code, {
      compilerOptions: { removeComments: true, target: ts.ScriptTarget.ES2022 },
    }).outputText;
  return canonical(preparedCode) === canonical(currentCode);
}

export function validatePlan(document) {
  const expected = evaluationCases();
  if (!Array.isArray(document.cases) || document.cases.length !== expected.length)
    throw new Error("Expected all 52 evaluation cases");
  for (const item of expected) {
    const matches = document.cases.filter((record) => record.id === item.id);
    if (
      matches.length !== 1 ||
      Object.keys(item).some((key) => JSON.stringify(matches[0][key]) !== JSON.stringify(item[key]))
    ) {
      throw new Error(`Evaluation inputs changed: ${item.id}`);
    }
  }
}

async function existingFile(path) {
  try {
    return await stat(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// Write a temporary file, then hard-link it into place: the name appears only
// with complete content, and link() fails with EEXIST instead of replacing an
// existing run (rename() would silently overwrite on Windows).
async function publishExclusive(path, content) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { flag: "wx" });
    await link(temporary, path);
  } catch (error) {
    if (error.code === "EEXIST")
      throw new Error(`${path} already exists; prepare a new run directory`);
    throw error;
  } finally {
    // The published file is complete once link() succeeds; a leftover
    // temporary (e.g. locked by antivirus) must not turn that into a failure
    // that makes prepare() delete what it just published. ENOENT: never created.
    await unlink(temporary).catch((error) => {
      if (error.code !== "ENOENT")
        console.warn(`Could not remove temporary file ${temporary}: ${error.message}`);
    });
  }
}

export async function prepare(
  directory,
  { fingerprintSource = sourceFingerprint, bundle = bundleApplication } = {},
) {
  const target = resolve(directory);
  await mkdir(target, { recursive: true });
  const manifest = inside(target, manifestName);
  const bundlePath = inside(target, bundleName);
  // Refuse a used directory before the slow bundling step; never overwrite a run.
  const previous = await existingFile(manifest);
  if (previous?.size === 0)
    throw new Error(
      `${manifest} is empty: an interrupted prepare from an older runner left it, and no case ` +
        `ran from it. Delete it (and ${bundleName} if present) to reuse ${target}, or prepare a new directory.`,
    );
  const used = previous ? manifest : (await existingFile(bundlePath)) ? bundlePath : null;
  if (used) throw new Error(`${used} already exists; prepare a new run directory`);
  // Everything that can fail slowly happens before any file is published, so a
  // failed prepare leaves the directory reusable.
  const fingerprint = await fingerprintSource();
  const code = await bundle();
  const document = {
    ...emptyEvaluation(),
    sourceRevision: fingerprint.revision,
    sourceFiles: fingerprint.files,
    bundleSha256: sha256(code),
    runnerVersion: 2,
    validationInitialization,
  };
  // The manifest is published last; remove only the bundle this call published.
  await publishExclusive(bundlePath, code);
  try {
    await publishExclusive(manifest, `${JSON.stringify(document, null, 2)}\n`);
  } catch (error) {
    await unlink(bundlePath);
    throw error;
  }
  console.log(
    `Prepared ${document.cases.length} cases (44 images + 8 analyses). No AI called. ${target}`,
  );
  return document;
}

const lockName = ".run.lock";

export function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return error.code === "EPERM";
  }
}

// A run killed before its finally block leaves .run.lock behind. Never remove
// it automatically: a case it left "running" may already have spent quota.
export async function readRunLock(directory) {
  const target = resolve(directory);
  const path = inside(target, lockName);
  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  let owner = null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") owner = parsed;
  } catch {
    // An empty or partial lock means the writer died right after creating it;
    // report it as unreadable rather than guessing an owner.
  }
  const pid = Number.isSafeInteger(owner?.pid) ? owner.pid : null;
  const cases = Array.isArray(owner?.cases) ? owner.cases.map(String) : [];
  let caseStatus = {};
  try {
    const document = JSON.parse(await readFile(inside(target, manifestName), "utf8"));
    caseStatus = Object.fromEntries(
      cases.map((id) => [
        id,
        document.cases?.find((item) => item.id === id)?.attempts?.[0]?.status ?? "not started",
      ]),
    );
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  return {
    path,
    pid,
    startedAt: typeof owner?.startedAt === "string" ? owner.startedAt : null,
    cases,
    caseStatus,
    alive: pid !== null && processAlive(pid),
  };
}

function describeLock(lock) {
  const owner =
    lock.pid === null
      ? "no readable owner record"
      : `pid ${lock.pid}, started ${lock.startedAt ?? "at an unknown time"}`;
  const cases = lock.cases.length
    ? lock.cases.map((id) => `${id}=${lock.caseStatus[id] ?? "unknown"}`).join(", ")
    : "none recorded";
  return `${lock.path} (${owner}; cases ${cases})`;
}

function lockConflict(lock, directory) {
  const unlock = `node scripts/run-ai-evaluation.mjs unlock ${JSON.stringify(directory)}`;
  if (lock.alive)
    return new Error(
      `Another evaluation run holds ${describeLock(lock)} and its process is still running. ` +
        `Wait for it to finish. If that pid now belongs to an unrelated program ` +
        `(check: tasklist /FI "PID eq ${lock.pid}"), release it with: ${unlock} --force`,
    );
  return new Error(
    `Stale run lock ${describeLock(lock)}: the process that wrote it is not running, so an ` +
      `earlier run was interrupted. A case left "running" may already have spent quota and is ` +
      `never retried automatically. Inspect evaluation.json, requests/ and failures/, then ` +
      `release the lock with: ${unlock}`,
  );
}

export async function unlock(directory, { force = false } = {}) {
  const lock = await readRunLock(directory);
  if (!lock) throw new Error(`No run lock in ${resolve(directory)}`);
  if (lock.alive && !force)
    throw new Error(
      `Refusing to unlock: ${describeLock(lock)} is held by a running process. ` +
        `Use --force only after confirming that pid is not an evaluation run.`,
    );
  await unlink(lock.path);
  console.log(
    `Removed ${describeLock(lock)}. Cases left "running" stay recorded as attempted and are not retried.`,
  );
  return lock;
}

function imageExtension(mime) {
  if (mime === "image/png") return ".png";
  if (mime === "image/jpeg") return ".jpg";
  if (mime === "image/webp") return ".webp";
  throw new Error(`Unsupported image type: ${mime}`);
}

async function saveImage(directory, basename, image) {
  const bytes = Buffer.from(image.data, "base64");
  if (!bytes.length) throw new Error("Empty image response");
  const filename = `${basename}${imageExtension(image.mimeType)}`;
  const path = inside(directory, filename);
  const hash = sha256(bytes);
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, bytes, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST" || sha256(await readFile(path)) !== hash) throw error;
  }
  return { file: filename, sha256: hash, mimeType: image.mimeType, bytes: bytes.length };
}

async function sourceInput(directory, document, item, verifyOnly = false) {
  let path;
  let hash;
  let source;
  if (item.sourceId) {
    const dependency = document.cases.find((record) => record.id === item.sourceId);
    if (!dependency?.execution?.outputFile)
      throw new Error(`${item.id}: prerequisite ${item.sourceId} is incomplete`);
    path = inside(directory, dependency.execution.outputFile);
    hash = dependency.execution.outputSha256;
    source = { caseId: item.sourceId, file: dependency.execution.outputFile };
  } else if (item.sourceAsset) {
    path = resolve(root, item.sourceAsset);
    hash = document.sourceFiles[item.sourceAsset];
    source = { asset: item.sourceAsset };
  } else return null;
  const bytes = await readFile(path);
  if (sha256(bytes) !== hash) throw new Error(`${item.id}: source image hash does not match`);
  const mime = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
  }[extname(path).toLowerCase()];
  if (!mime) throw new Error(`${item.id}: unsupported source file`);
  if (verifyOnly) return null;
  return {
    data: bytes.toString("base64"),
    mimeType: mime,
    provenance: { ...source, sha256: hash },
  };
}

async function nativePage(browser) {
  const matches = [];
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      if (
        await page.evaluate(() =>
          Boolean(window.isTauri && typeof window.__TAURI_INTERNALS__?.invoke === "function"),
        )
      )
        matches.push(page);
    }
  }
  if (matches.length !== 1)
    throw new Error(`Expected exactly one native Tauri page; found ${matches.length}`);
  await assertIsolatedProfile(matches[0]);
  return matches[0];
}

async function restoreRunProfile(page, stateKey) {
  const restored = await page.evaluate(restoreCliProfile, { stateKey });
  if (restored === false) throw new Error("Could not verify isolated profile settings restoration");
}

export async function run(directory, ids) {
  if (!ids.length || new Set(ids).size !== ids.length)
    throw new Error("Provide unique, explicit case IDs; no automatic retries");
  const target = resolve(directory);
  // Report a leftover lock before anything else: its interrupted case would
  // otherwise surface only as "already attempted".
  const heldLock = await readRunLock(target);
  if (heldLock) throw lockConflict(heldLock, directory);
  const lockPath = inside(target, lockName);
  let lock;
  try {
    lock = await open(lockPath, "wx");
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const holder = await readRunLock(target);
    if (!holder) throw new Error("Another run took and released the lock meanwhile; start again");
    throw lockConflict(holder, directory);
  }
  let browser;
  let page;
  const stateKey = `__archimakerRunState_${randomUUID().replaceAll("-", "")}`;
  try {
    try {
      await lock.writeFile(
        JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), cases: ids }),
      );
    } finally {
      await lock.close();
    }
    // The lock is the read barrier: never select or write from a pre-lock snapshot.
    const manifest = inside(target, manifestName);
    const document = JSON.parse(await readFile(manifest, "utf8"));
    validatePlan(document);
    const selected = ids.map((id) => {
      const item = document.cases.find((candidate) => candidate.id === id);
      if (!item) throw new Error(`Unknown case: ${id}`);
      if (item.execution || item.attempts?.length)
        throw new Error(`${id} was already attempted; do not retry automatically`);
      return item;
    });
    const ready = new Set();
    for (const item of selected) {
      // Check existing outputs before any call spends quota. Dependencies selected
      // earlier in this run are verified when their consumer is reached.
      if (item.sourceId && !ready.has(item.sourceId))
        await sourceInput(target, document, item, true);
      ready.add(item.id);
    }
    const code = await readFile(inside(target, bundleName), "utf8");
    if (sha256(code) !== document.bundleSha256)
      throw new Error("Prepared browser bundle hash does not match");
    const currentSource = await sourceFingerprint();
    if (currentSource.revision !== document.sourceRevision) {
      if (
        !compatibleEvaluationSource(
          { files: document.sourceFiles },
          currentSource,
          code,
          await bundleApplication(),
        )
      )
        throw new Error("AI or native source changed since prepare; prepare a new run directory");
      document.compatibilityChecks ??= [];
      document.compatibilityChecks.push({
        checkedAt: new Date().toISOString(),
        currentSourceRevision: currentSource.revision,
        proof:
          "Identical compiled AI bundle ignoring comments; all native source inputs unchanged. Executing the original frozen bundle.",
      });
    }
    browser = await chromium.connectOverCDP(evaluationCdp());
    page = await nativePage(browser);
    await page.evaluate(installCliProfile, { stateKey });
    await initializeEvaluationBundle(page, code, stateKey);
    const binding = `__archimakerEvalPersist_${randomUUID().replaceAll("-", "")}`;
    let active;
    await page.exposeFunction(binding, async (event) => {
      if (!active || !["codex_run", "agy_run"].includes(event.command))
        throw new Error("Unexpected evaluation IPC");
      const { item, input } = active;
      if (event.kind === "request") {
        if (active.requestFile)
          throw new Error("Each evaluation case must issue exactly one model request");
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
        const req = Object.fromEntries(
          allowed
            .filter((key) => event.request[key] !== undefined)
            .map((key) => [key, event.request[key]]),
        );
        req.images = [];
        for (const [index, image] of (event.request.images ?? []).entries())
          req.images.push(await saveImage(target, `inputs/${item.id}-${index + 1}`, image));
        active.requestFile = `requests/${item.id}.json`;
        await jsonFile(
          inside(target, active.requestFile),
          {
            caseId: item.id,
            provider: item.provider,
            model: req.model,
            params: event.params,
            prompt: req.prompt,
            source: input?.provenance ?? null,
            sourceRevision: document.sourceRevision,
            bundleSha256: document.bundleSha256,
            startedAt: item.attempts[0].startedAt,
            ipc: { command: event.command, req },
          },
          true,
        );
      } else if (event.kind === "response") {
        const output = event.response;
        const images = [];
        for (const [index, image] of (output.images ?? []).entries())
          images.push(await saveImage(target, `native-outputs/${item.id}-${index + 1}`, image));
        await jsonFile(
          inside(target, `responses/${item.id}-native.json`),
          {
            model: output.model,
            text: output.text,
            revisedPrompts: output.revisedPrompts,
            structured: output.structured,
            images,
          },
          true,
        );
      } else if (event.kind === "error") {
        await jsonFile(
          inside(target, `responses/${item.id}-error.json`),
          errorEvidence(event.error),
          true,
        );
      } else throw new Error("Unknown evaluation checkpoint");
    });
    for (const item of selected) {
      const input = await sourceInput(target, document, item);
      item.attempts = [{ status: "running", startedAt: new Date().toISOString() }];
      await jsonFile(manifest, document);
      active = { item, input, requestFile: null };
      console.log(`Starting ${item.id}`);
      try {
        const outcome = await page.evaluate(
          async ({ item, input, binding, stateKey }) => {
            const api = window.__ARCHIMAKER_EVAL_API__;
            if (!api || !window[stateKey])
              throw new Error("Evaluation API or profile guard missing");
            let params;
            const convert = (image) => {
              const bytes = Uint8Array.from(atob(image.data), (character) =>
                character.charCodeAt(0),
              );
              return new Blob([bytes], { type: image.mimeType });
            };
            const evidence = (error) => ({
              name: error?.name,
              code: error?.code,
              message: error?.message,
            });
            const deactivate = window[stateKey].activate(
              item.provider,
              async (dispatch, command, args) => {
                await window[binding]({ kind: "request", command, request: args.req, params });
                try {
                  const response = await dispatch();
                  await window[binding]({ kind: "response", command, response });
                  return response;
                } catch (error) {
                  await window[binding]({ kind: "error", command, error: evidence(error) });
                  throw error;
                }
              },
            );
            try {
              const { cameraCode, ...storedParams } = item.params ?? {};
              const camera = cameraCode ? api.decodeCamera(cameraCode) : undefined;
              if (cameraCode && !camera) throw new Error("Invalid camera code");
              params = { ...storedParams, provider: item.provider, ...(camera ? { camera } : {}) };
              let result;
              if (item.operation === "generate") {
                const guide =
                  item.stage === "P2"
                    ? await api.renderCameraGuideBlob({
                        camera,
                        buildingType: params.buildingType,
                        aspectRatio: params.aspectRatio,
                      })
                    : input
                      ? convert(input)
                      : undefined;
                result = await api.generate(params, guide ? { references: [], guide } : []);
              } else if (item.operation === "extractCamera") {
                result = await api.extractCamera(params, convert(input));
              } else if (item.operation === "transform") {
                result = await api.edit(params, { image: convert(input) });
              } else throw new Error("Unknown evaluation operation");
              return { ok: true, result };
            } catch (error) {
              return { ok: false, error: evidence(error) };
            } finally {
              deactivate();
            }
          },
          { item, input, binding, stateKey },
        );
        if (!outcome.ok)
          throw Object.assign(
            new Error(outcome.error.message ?? "Evaluation failed"),
            outcome.error,
          );
        const result = outcome.result;
        if (!active.requestFile) {
          if (
            item.operation !== "transform" ||
            item.params.selections.camera !== "straighten" ||
            result.local !== true
          )
            throw new Error("No real native model request was recorded");
          active.requestFile = `requests/${item.id}.json`;
          await jsonFile(
            inside(target, active.requestFile),
            {
              caseId: item.id,
              provider: item.provider,
              model: result.model,
              params: item.params,
              source: input?.provenance,
              sourceRevision: document.sourceRevision,
              bundleSha256: document.bundleSha256,
              executionKind: "local",
              nativeRequests: 0,
            },
            true,
          );
        }
        let output;
        if (item.operation === "extractCamera") {
          const filename = `outputs/${item.id}.json`;
          await jsonFile(inside(target, filename), result, true);
          output = { file: filename, sha256: sha256(await readFile(inside(target, filename))) };
        } else {
          if (result.images?.length !== 1)
            throw new Error(`Expected one output image; got ${result.images?.length ?? 0}`);
          output = await saveImage(target, `outputs/${item.id}-1`, result.images[0]);
          await jsonFile(
            inside(target, `responses/${item.id}-result.json`),
            { ...result, images: [output] },
            true,
          );
        }
        const completedAt = new Date().toISOString();
        item.execution = {
          model: result.model,
          executionKind: result.local ? "local" : "provider",
          completedAt,
          requestFile: active.requestFile,
          outputFile: output.file,
          outputSha256: output.sha256,
        };
        item.attempts[0].status = "completed";
        item.attempts[0].completedAt = completedAt;
        await jsonFile(manifest, document);
        console.log(`Completed ${item.id} (${result.model})`);
      } catch (error) {
        item.attempts[0].status = "failed";
        item.attempts[0].completedAt = new Date().toISOString();
        item.attempts[0].error = errorEvidence(error);
        await jsonFile(inside(target, `failures/${item.id}.json`), item.attempts[0], true);
        await jsonFile(manifest, document);
        console.error(
          `Failed ${item.id}: ${item.attempts[0].error.code}. Evidence saved; no retry.`,
        );
        throw new Error(`Stopped after ${item.id}; inspect saved evidence before any further run`);
      } finally {
        active = null;
      }
    }
  } finally {
    try {
      try {
        if (page) await restoreRunProfile(page, stateKey);
      } finally {
        if (browser) await browser.close();
      }
    } finally {
      await unlink(lockPath);
    }
  }
}

async function main() {
  const [command, directory, ...ids] = process.argv.slice(2);
  if (command === "prepare" && directory && !ids.length) return prepare(directory);
  if (command === "run" && directory) return run(directory, ids);
  if (command === "unlock" && directory && ids.length <= 1 && (!ids.length || ids[0] === "--force"))
    return unlock(directory, { force: ids[0] === "--force" });
  throw new Error(
    "Usage: node scripts/run-ai-evaluation.mjs prepare <dir> | run <dir> <caseIds...> | unlock <dir> [--force]",
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(errorEvidence(error).message);
    process.exitCode = 1;
  });
}
