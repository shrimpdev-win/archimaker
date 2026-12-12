import { fileURLToPath } from "node:url";
import { buildCheckBypass, staleBuildReason } from "../scripts/build-freshness.mjs";

// Fail before any browser test runs against an export older than the source.
export default async function globalSetup() {
  if (process.env[buildCheckBypass] === "1") return;
  const reason = await staleBuildReason(fileURLToPath(new URL("..", import.meta.url)));
  if (reason) throw new Error(reason);
}
