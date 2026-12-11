import test from "node:test";
import assert from "node:assert/strict";
import { setToken, getEnv } from "./index.ts";

test("returns token for its session only", () => {
  setToken("s1", "tok", 60, 1000);
  assert.deepEqual(getEnv("s1", 2000), { PAPERCLIP_API_KEY: "tok" });
  assert.deepEqual(getEnv("s2", 2000), {});
});
test("expires after ttl", () => {
  setToken("s3", "tok", 1, 1000);
  assert.deepEqual(getEnv("s3", 5000), {});
});

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getEnvWithFallback } from "./index.ts";

const dir = mkdtempSync(join(tmpdir(), "rk-"));

test("fallback: no pushed token -> reads token field from claimedApiKeyPath JSON", () => {
  const p = join(dir, "seat.json");
  writeFileSync(p, JSON.stringify({ token: "filetok" }));
  assert.deepEqual(getEnvWithFallback("nopush", p), { PAPERCLIP_API_KEY: "filetok" });
});
test("fallback: plain-text key file works and is trimmed", () => {
  const p = join(dir, "seat.txt");
  writeFileSync(p, "plaintok\n");
  assert.deepEqual(getEnvWithFallback("nopush2", p), { PAPERCLIP_API_KEY: "plaintok" });
});
test("fallback: pushed token wins over the file", () => {
  const p = join(dir, "seat2.json");
  writeFileSync(p, JSON.stringify({ token: "filetok" }));
  setToken("pushed", "pushtok", 60);
  assert.deepEqual(getEnvWithFallback("pushed", p), { PAPERCLIP_API_KEY: "pushtok" });
});
test("fallback: missing file or no path -> empty env, no throw", () => {
  assert.deepEqual(getEnvWithFallback("x", join(dir, "nope")), {});
  assert.deepEqual(getEnvWithFallback("x", undefined), {});
});
