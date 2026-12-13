// Live AI evaluations must attach (over CDP) to an app started with its own
// WebView2 profile, never to the copy the user works in: they change AI
// settings and spend subscription quota. A single Tauri page alone does not
// prove that — the everyday app is usually the only window too.
//
// The evaluation runners never save to the gallery, so an isolated profile's
// gallery is empty while the everyday profile has the user's images. Refuse a
// non-empty gallery unless the operator explicitly opts in. Anything that
// prevents reading the gallery is a refusal too: an unreadable profile is not
// proof of an isolated one.

// One default for every live-AI script, matching docs/eval/live-ai-protocol.md.
export const defaultEvaluationCdp = "http://127.0.0.1:9333";

export function evaluationCdp() {
  return process.env.ARCHIMAKER_CDP ?? defaultEvaluationCdp;
}

const override =
  "Start the app with a separate WebView2 profile (WEBVIEW2_USER_DATA_FOLDER), or set " +
  "ARCHIMAKER_EVAL_ALLOW_ANY_PROFILE=1 after checking the profile yourself.";

// Runs in the page. Resolves with a status object and never with a bare
// number, so a failure path cannot be mistaken for an empty gallery.
function readGalleryCount(timeoutMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(
      () => resolve({ status: "error", reason: `no IndexedDB response within ${timeoutMs} ms` }),
      timeoutMs,
    );
    const finish = (result) => {
      clearTimeout(timer);
      resolve(result);
    };
    const failure = (what, error) =>
      finish({
        status: "error",
        reason: `${what}${error ? ` (${error.name}: ${error.message})` : ""}`,
      });
    let req;
    try {
      req = indexedDB.open("archimaker");
    } catch (error) {
      failure("indexedDB.open threw", error);
      return;
    }
    // A brand-new profile has no database yet; don't create one here. The
    // abort below also fires onerror, after this promise has settled.
    req.onupgradeneeded = () => {
      req.transaction.abort();
      finish({ status: "absent" });
    };
    req.onblocked = () => failure("opening the gallery database was blocked");
    req.onerror = () => failure("opening the gallery database failed", req.error);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("history")) {
        db.close();
        finish({ status: "count", count: 0 });
        return;
      }
      try {
        const countReq = db.transaction("history", "readonly").objectStore("history").count();
        countReq.onsuccess = () => {
          db.close();
          finish({ status: "count", count: countReq.result });
        };
        countReq.onerror = () => {
          db.close();
          failure("counting gallery images failed", countReq.error);
        };
      } catch (error) {
        db.close();
        failure("reading the gallery store failed", error);
      }
    };
  });
}

// Returns null when the profile is confirmed isolated, otherwise the reason to refuse.
export function profileRefusal(result) {
  if (result?.status === "absent") return null;
  if (result?.status === "count" && result.count === 0) return null;
  if (result?.status === "count" && Number.isInteger(result.count) && result.count > 0)
    return (
      `The attached app has ${result.count} gallery image(s): this looks like the everyday ` +
      `profile. ${override}`
    );
  const reason =
    result?.status === "error" ? result.reason : `unexpected result ${JSON.stringify(result)}`;
  return (
    `Could not read the attached app's gallery, so an isolated profile is not confirmed ` +
    `(${reason}). Refusing to run. ${override}`
  );
}

export async function assertIsolatedProfile(page, { timeoutMs = 10_000 } = {}) {
  if (process.env.ARCHIMAKER_EVAL_ALLOW_ANY_PROFILE === "1") return;
  const refusal = profileRefusal(await page.evaluate(readGalleryCount, timeoutMs));
  if (refusal) throw new Error(refusal);
}

// These functions are serialized by Playwright. Keep all browser state in the
// isolated page, including the command gate used by both evaluation hooks.
export function installCliProfile({ stateKey, model, effort }) {
  if (window.__ARCHIMAKER_EVAL_BUSY__ || window[stateKey])
    throw new Error("Isolated evaluation page is busy");
  const key = "archimaker:ai-settings";
  const ownerKey = "archimaker:eval-guard-owner";
  // Both runners generate a fresh UUID-based state key per run. After a reload
  // inherit the original snapshot, including null, never the forced CLI modes.
  const ownerId = stateKey;
  const raw = localStorage.getItem(ownerKey);
  const prior = raw === null ? null : JSON.parse(raw);
  if (
    raw !== null &&
    (typeof prior?.ownerId !== "string" ||
      (prior.settings !== null && typeof prior.settings !== "string"))
  )
    throw new Error("Invalid evaluation profile owner");
  const settings = prior ? prior.settings : localStorage.getItem(key);
  const parsed = settings === null ? {} : JSON.parse(settings);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("Existing AI settings are not an object");
  const marker = JSON.stringify({ ownerId, settings });

  function assertActive(hook) {
    if (
      window[stateKey] !== profile ||
      window.__ARCHIMAKER_EVAL_BUSY__ !== true ||
      window.__ARCHIMAKER_EVAL_INVOKE__ !== hook ||
      localStorage.getItem(ownerKey) !== marker
    )
      throw new Error("Inactive evaluation profile guard");
  }

  function guard(provider, observe) {
    const expected = provider === "codex" ? "codex_run" : provider === "gemini" ? "agy_run" : null;
    const hook = async (nativeInvoke, command, args, options) => {
      assertActive(hook);
      if (!command.endsWith("_run")) return nativeInvoke(command, args, options);
      if (command !== expected) throw new Error(`Blocked evaluation command: ${command}`);
      // The observer awaits a persisted checkpoint before dispatch.
      const dispatch = () => {
        assertActive(hook);
        return nativeInvoke(command, args, options);
      };
      return observe(dispatch, command, args);
    };
    hook.ownerId = ownerId;
    return hook;
  }
  const idle = guard(null);
  const profile = {
    activate(provider, observe) {
      assertActive(idle);
      const hook = guard(provider, observe);
      window.__ARCHIMAKER_EVAL_INVOKE__ = hook;
      return () => {
        if (window.__ARCHIMAKER_EVAL_INVOKE__ === hook) window.__ARCHIMAKER_EVAL_INVOKE__ = idle;
      };
    },
    api: window.__ARCHIMAKER_EVAL_API__,
    observer: window.__ARCHIMAKER_EVAL_INVOKE__,
    busy: window.__ARCHIMAKER_EVAL_BUSY__,
  };
  localStorage.setItem(ownerKey, marker);
  window[stateKey] = profile;
  window.__ARCHIMAKER_EVAL_BUSY__ = true;
  window.__ARCHIMAKER_EVAL_INVOKE__ = idle;
  localStorage.setItem(
    key,
    JSON.stringify({
      ...parsed,
      ...(model !== undefined && { codexModel: model, codexEffort: effort }),
      openaiMode: "cli",
      geminiMode: "cli",
    }),
  );
  return settings;
}

export function restoreCliProfile({ stateKey }) {
  const ownerKey = "archimaker:eval-guard-owner";
  const owner = JSON.parse(localStorage.getItem(ownerKey));
  if (!owner) return window[stateKey] ? false : null;
  if (owner.ownerId !== stateKey) return null;
  if (owner.settings !== null && typeof owner.settings !== "string")
    throw new Error("Invalid evaluation settings snapshot");
  const previous = window[stateKey];
  const key = "archimaker:ai-settings";
  if (owner.settings === null) localStorage.removeItem(key);
  else localStorage.setItem(key, owner.settings);
  if (localStorage.getItem(key) !== owner.settings) return false;
  localStorage.removeItem(ownerKey);
  // A replacement document has no globals belonging to this run.
  if (previous) {
    for (const [name, value] of [
      ["__ARCHIMAKER_EVAL_API__", previous.api],
      ["__ARCHIMAKER_EVAL_INVOKE__", previous.observer],
      ["__ARCHIMAKER_EVAL_BUSY__", previous.busy],
    ]) {
      if (value === undefined) delete window[name];
      else window[name] = value;
    }
    delete window[stateKey];
  }
  return true;
}
