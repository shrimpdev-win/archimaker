import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { pipeline } from "node:stream";
import { pathToFileURL } from "node:url";
import { createGzip } from "node:zlib";

const root = resolve("out");
const types = {
  ".html": "text/html; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
};
export function responseEncoding(header = "", compressible = true) {
  const weights = new Map();
  for (const part of header.toLowerCase().split(",")) {
    const [name, ...params] = part.trim().split(/\s*;\s*/);
    if (!["gzip", "*", "identity"].includes(name)) continue;
    const quality = params.find((param) => /^q\s*=/.test(param));
    const match = quality?.match(/^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/);
    weights.set(name, quality === undefined ? 1 : Number(match?.[1] ?? 0));
  }
  const wildcard = weights.get("*");
  const gzip = compressible ? (weights.get("gzip") ?? wildcard ?? 0) : 0;
  const identity = weights.get("identity");
  if (gzip > 0 && gzip >= (identity ?? 0)) return "gzip";
  return (identity ?? (wildcard === 0 ? 0 : 1)) > 0 ? "identity" : null;
}

function serve(req, res) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  } catch {
    // A malformed escape (e.g. "/%") must not take the whole server down.
    res.writeHead(400).end("Bad request");
    return;
  }
  const requested = resolve(root, `.${pathname}`);
  if (requested !== root && !requested.startsWith(root + sep)) {
    res.writeHead(404).end();
    return;
  }
  // `${root}.html` would point outside out/, so the root only maps to index.html.
  const candidates =
    requested === root
      ? [resolve(root, "index.html")]
      : [requested, `${requested}.html`, resolve(requested, "index.html")];
  const file = candidates.find((path) => existsSync(path) && statSync(path).isFile());
  if (!file) {
    res.writeHead(404).end("Not found");
    return;
  }
  const encoding = responseEncoding(
    req.headers["accept-encoding"],
    /\.(html|txt|js|css|svg)$/.test(file),
  );
  if (!encoding) {
    res.writeHead(406, { Vary: "Accept-Encoding" }).end();
    return;
  }
  const compress = encoding === "gzip";
  res.writeHead(200, {
    "Content-Type": types[extname(file)] ?? "application/octet-stream",
    "Cache-Control": pathname.startsWith("/_next/static/")
      ? "public, max-age=31536000, immutable"
      : "no-cache",
    Vary: "Accept-Encoding",
    ...(compress ? { "Content-Encoding": "gzip" } : {}),
  });
  // pipeline() closes the file handle when the client aborts (Chrome cancels
  // requests on navigation) and turns read errors (e.g. out/ being rebuilt)
  // into a dropped response instead of an unhandled 'error' crash.
  const onDone = (err) => {
    if (err && err.code !== "ERR_STREAM_PREMATURE_CLOSE") console.error(pathname, err.message);
  };
  if (compress) pipeline(createReadStream(file), createGzip(), res, onDone);
  else pipeline(createReadStream(file), res, onDone);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createServer(serve).listen(43123, "127.0.0.1", () =>
    console.log("Static export: http://127.0.0.1:43123"),
  );
}
