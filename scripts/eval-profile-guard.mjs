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
