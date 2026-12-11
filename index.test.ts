import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setToken, getEnv, getEnvWithFallback, agentIdFrom, keyPathFor, parseKeyFile } from "./index.ts";

const dir = mkdtempSync(join(tmpdir(), "rk-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const tpl = join(dir, "{agentId}", "claimed-api-key.json");
const seat = (agentId: string, body: string) => {
  mkdirSync(join(dir, agentId), { recursive: true });
  writeFileSync(join(dir, agentId, "claimed-api-key.json"), body);
};

// --- pushed token ---------------------------------------------------------
test("returns token for its session only", () => {
  setToken("s1", "tok", 60, 1000);
  assert.deepEqual(getEnv("s1", 2000), { PAPERCLIP_API_KEY: "tok" });
  assert.deepEqual(getEnv("s2", 2000), {});
});
test("expires after ttl", () => {
  setToken("s3", "tok", 1, 1000);
  assert.deepEqual(getEnv("s3", 5000), {});
});
// finding b: a write needs the run id and the API URL, not only the key
test("pushed token carries PAPERCLIP_RUN_ID and PAPERCLIP_API_URL", () => {
  setToken("s4", "tok4", 60, 1000, { runId: "run-4", apiUrl: "http://pc:3100" });
  assert.deepEqual(getEnv("s4", 2000), {
    PAPERCLIP_API_KEY: "tok4", PAPERCLIP_RUN_ID: "run-4", PAPERCLIP_API_URL: "http://pc:3100",
  });
});

// --- per-seat key path (finding a) ----------------------------------------
test("agentIdFrom: ctx.agentId first, else agent:<id>: session key, else none", () => {
  assert.equal(agentIdFrom("agent:a1:main", { agentId: "ctx-a" }), "ctx-a");
  assert.equal(agentIdFrom("agent:a1:paperclip:run-1", {}), "a1");
  assert.equal(agentIdFrom("plain-session", {}), undefined);
  assert.equal(agentIdFrom(undefined, undefined), undefined);
});
test("keyPathFor: one path per agent; no agent, no {agentId} or unsafe id -> no path", () => {
  assert.equal(keyPathFor(tpl, "a1"), join(dir, "a1", "claimed-api-key.json"));
  assert.equal(keyPathFor(tpl, undefined), undefined);
  assert.equal(keyPathFor(join(dir, "shared.json"), "a1"), undefined);
  assert.equal(keyPathFor(tpl, "../a2"), undefined);
  assert.equal(keyPathFor(tpl, "a/b"), undefined);
});
test("fallback reads only the calling seat's file, never another seat's key", () => {
  seat("seatA", JSON.stringify({ token: "keyA" }));
  seat("seatB", JSON.stringify({ token: "keyB" }));
  assert.deepEqual(getEnvWithFallback("agent:seatA:x", { keyPathTemplate: tpl }), { PAPERCLIP_API_KEY: "keyA" });
  assert.deepEqual(getEnvWithFallback("agent:seatB:x", { keyPathTemplate: tpl }), { PAPERCLIP_API_KEY: "keyB" });
  assert.deepEqual(getEnvWithFallback("no-agent-session", { keyPathTemplate: tpl }), {});
});

// --- fallback content -----------------------------------------------------
test("fallback: plain-text key file works and is trimmed", () => {
  seat("seatP", "plaintok\n");
  assert.deepEqual(getEnvWithFallback("agent:seatP:x", { keyPathTemplate: tpl }), { PAPERCLIP_API_KEY: "plaintok" });
});
// finding b, fallback side
test("fallback: API URL from config, run id from the key file when present", () => {
  seat("seatR", JSON.stringify({ token: "keyR", runId: "run-R" }));
  assert.deepEqual(getEnvWithFallback("agent:seatR:x", { keyPathTemplate: tpl, apiUrl: "http://pc:3100" }), {
    PAPERCLIP_API_KEY: "keyR", PAPERCLIP_RUN_ID: "run-R", PAPERCLIP_API_URL: "http://pc:3100",
  });
});
// finding c
test("parseKeyFile: JSON without a string token or broken JSON gives no key; plain text and {token} do", () => {
  assert.equal(parseKeyFile(JSON.stringify({ apiKey: "x" })), undefined);
  assert.equal(parseKeyFile(JSON.stringify({ token: 123 })), undefined);
  assert.equal(parseKeyFile("{ broken json"), undefined);
  assert.equal(parseKeyFile(""), undefined);
  assert.deepEqual(parseKeyFile("plaintok\n"), { token: "plaintok" });
  assert.deepEqual(parseKeyFile(JSON.stringify({ token: "k", runId: "r" })), { token: "k", runId: "r" });
});
test("fallback: JSON without a string token is rejected, never injected raw", () => {
  seat("seatJ1", JSON.stringify({ apiKey: "x", agentId: "seatJ1" }));
  seat("seatJ2", JSON.stringify({ token: 123 }));
  seat("seatJ3", "{ broken json");
  for (const s of ["seatJ1", "seatJ2", "seatJ3"]) {
    assert.deepEqual(getEnvWithFallback(`agent:${s}:x`, { keyPathTemplate: tpl }), {}, s);
  }
});
test("fallback: pushed token wins over the file", () => {
  seat("seatW", JSON.stringify({ token: "filetok" }));
  setToken("agent:seatW:x", "pushtok", 60);
  assert.deepEqual(getEnvWithFallback("agent:seatW:x", { keyPathTemplate: tpl }), { PAPERCLIP_API_KEY: "pushtok" });
});
test("fallback: missing file or no template -> empty env, no throw", () => {
  assert.deepEqual(getEnvWithFallback("agent:nofile:x", { keyPathTemplate: tpl }), {});
  assert.deepEqual(getEnvWithFallback("agent:nofile:x", {}), {});
});
