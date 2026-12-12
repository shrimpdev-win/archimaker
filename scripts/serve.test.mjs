import assert from "node:assert/strict";
import test from "node:test";
import { responseEncoding } from "./serve.mjs";

test("preview negotiates gzip using explicit quality before wildcard", () => {
  for (const header of [
    undefined,
    "",
    "br",
    "gzip;q=0",
    "gzip;q=0.2, identity;q=0.8",
    "br, *;q=1, gzip;q=0",
    "gzip;q=invalid",
  ])
    assert.equal(responseEncoding(header), "identity", header);
  for (const header of ["gzip;q=1.0", "br, GZIP; q=0.5", "gzip, *;q=0", "br, *;q=0.4"])
    assert.equal(responseEncoding(header), "gzip", header);
  assert.equal(responseEncoding("*;q=0"), null);
  assert.equal(responseEncoding("identity;q=0,gzip;q=1", false), null);
  assert.equal(responseEncoding("*;q=0, identity;q=0.5"), "identity");
});
