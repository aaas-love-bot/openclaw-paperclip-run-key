import test from "node:test";
import assert from "node:assert/strict";
import { setToken, getEnv } from "./index.ts";

test("returns token for its session only", () => {
  setToken("s1", "tok", 60, 1000);
  assert.deepEqual(getEnv("s1", 2000), { PAPERCLIP_API_KEY: "tok" });
  assert.deepEqual(getEnv("s2", 2000), { RED_PROOF: "deliberately wrong" });
});
test("expires after ttl", () => {
  setToken("s3", "tok", 1, 1000);
  assert.deepEqual(getEnv("s3", 5000), {});
});
