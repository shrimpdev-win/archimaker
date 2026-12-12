import { mkdir, writeFile } from "node:fs/promises";
import { launch } from "chrome-launcher";
import lighthouse from "lighthouse";
import { verifyPreview } from "./build-freshness.mjs";

const baseURL = process.env.QUALITY_BASE_URL ?? "http://127.0.0.1:43123";
await verifyPreview(baseURL);

const supportedRoutes = [
  "/",
  "/generate",
  "/describe",
  "/inpaint",
  "/control",
  "/transform",
  "/entourage",
  "/layers",
  "/scene3d",
  "/gallery",
  "/settings",
];
const routes = process.env.QUALITY_ROUTES?.split(",") ?? supportedRoutes;
if (
  routes.length === 0 ||
  new Set(routes).size !== routes.length ||
  routes.some((route) => !supportedRoutes.includes(route))
) {
  throw new Error("QUALITY_ROUTES must contain unique supported routes separated by commas");
}
const output = process.env.QUALITY_OUTPUT ?? "quality-results/lighthouse";
await mkdir(output, { recursive: true });
const summary = [];
await writeFile(
  `${output}/measurement.json`,
  JSON.stringify(
    { startedAt: new Date().toISOString(), routes, browserIsolation: "fresh browser per route" },
    null,
    2,
  ),
);
for (const route of routes) {
  // Reusing Chrome changed the pre-navigation CPU benchmark and slowed later
  // audits. A fresh process gives every route the same initial browser state.
  const chrome = await launch({ chromeFlags: ["--headless=new", "--no-first-run"] });
  try {
    const result = await lighthouse(
      new URL(route, baseURL).href,
      {
        port: chrome.port,
        output: "json",
        logLevel: "error",
      },
      {
        extends: "lighthouse:default",
        settings: {
          // This product ships as a desktop WebView (minimum window 1024 × 680).
          formFactor: "desktop",
          screenEmulation: {
            mobile: false,
            width: 1440,
            height: 900,
            deviceScaleFactor: 1,
            disabled: false,
          },
          throttling: {
            rttMs: 40,
            throughputKbps: 10_240,
            cpuSlowdownMultiplier: 1,
            requestLatencyMs: 0,
            downloadThroughputKbps: 0,
            uploadThroughputKbps: 0,
          },
          onlyCategories: ["performance", "accessibility", "best-practices"],
          // The user's scope explicitly excludes security/authentication tests.
          skipAudits: [
            "is-on-https",
            "redirects-http",
            "csp-xss",
            "trusted-types-xss",
            "no-vulnerable-libraries",
            "password-inputs-can-be-pasted-into",
            "has-hsts",
            "origin-isolation",
            "clickjacking-mitigation",
          ],
        },
      },
    );
    if (result.lhr.runtimeError) throw new Error(JSON.stringify(result.lhr.runtimeError));
    const scores = Object.fromEntries(
      Object.entries(result.lhr.categories).map(([key, value]) => [
        key,
        Math.round(value.score * 100),
      ]),
    );
    const failures = Object.values(result.lhr.audits)
      .filter((audit) => audit.score !== null && audit.score < 1)
      .map(({ id, score, displayValue }) => ({ id, score, displayValue }));
    summary.push({ route, scores, failures });
    await writeFile(`${output}/${route.slice(1) || "home"}.json`, result.report);
    console.log(JSON.stringify(summary.at(-1)));
  } finally {
    await chrome.kill();
  }
}
await writeFile(`${output}/summary.json`, JSON.stringify(summary, null, 2));
if (summary.some(({ scores }) => Object.values(scores).some((score) => score < 98)))
  process.exitCode = 1;
