// Run with node src/lib/i18n/sync-locales.mjs after updating messages.json.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const catalog = JSON.parse(readFileSync(new URL("./messages.json", import.meta.url), "utf8"));
const dir = new URL("./locales/", import.meta.url);
mkdirSync(dir, { recursive: true });
for (const [column, locale] of ["en", "zh", "ja"].entries()) {
  const entries = Object.entries(catalog).map(([key, values]) => [key, values[column]]);
  const json = JSON.stringify(Object.fromEntries(entries), null, 2);
  writeFileSync(new URL(`${locale}.json`, dir), `${json}\n`);
}
