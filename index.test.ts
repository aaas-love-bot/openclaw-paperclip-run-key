import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, symlinkSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as rk from "./index.js";
const { setToken, getEnv, getEnvWithFallback, agentIdFrom, keyPathFor, parseKeyFile } = rk;
const runIdFrom = (rk as any).runIdFrom ?? (() => { throw new Error("runIdFrom not exported"); });

const dir = mkdtempSync(join(tmpdir(), "rk-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const tpl = join(dir, "{agentId}", "claimed-api-key.json");
const seat = (agentId: string, body: string) => {
  mkdirSync(join(dir, agentId), { recursive: true });
  writeFileSync(join(dir, agentId, "claimed-api-key.json"), body);
};
const key = (token: string, extra: Record<string, unknown> = {}) => JSON.stringify({ token, ...extra });
// Symlinks need a privilege on Windows; the CI runner (Linux) always runs these.
const canLink = (() => {
  try { const p = join(dir, "probe-link"); symlinkSync(dir, p, "dir"); rmSync(p); return true; } catch { return false; }
})();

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
// review 2, important 3: the pushed path ignored the configured apiUrl
test("pushed token without apiUrl gets the configured apiUrl; a pushed apiUrl wins", () => {
  setToken("agent:p5:paperclip:run:run-5", "tok5", 60, 1000, { runId: "run-5" });
  assert.deepEqual(getEnvWithFallback("agent:p5:paperclip:run:run-5", { apiUrl: "http://cfg:3100" }, 2000), {
    PAPERCLIP_API_KEY: "tok5", PAPERCLIP_RUN_ID: "run-5", PAPERCLIP_API_URL: "http://cfg:3100",
  });
  setToken("agent:p6:x", "tok6", 60, 1000, { apiUrl: "http://pushed:3100" });
  assert.equal(getEnvWithFallback("agent:p6:x", { apiUrl: "http://cfg:3100" }, 2000).PAPERCLIP_API_URL, "http://pushed:3100");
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
  seat("seatA", key("keyA"));
  seat("seatB", key("keyB"));
  assert.deepEqual(getEnvWithFallback("agent:seatA:x", { keyPathTemplate: tpl }), { PAPERCLIP_API_KEY: "keyA" });
  assert.deepEqual(getEnvWithFallback("agent:seatB:x", { keyPathTemplate: tpl }), { PAPERCLIP_API_KEY: "keyB" });
  assert.deepEqual(getEnvWithFallback("no-agent-session", { keyPathTemplate: tpl }), {});
});

// --- review 2, important 1: the key file is read without following links ---
test("fallback: a seat file that is a symlink to another seat's file gives no key", { skip: !canLink && "no symlink privilege" }, () => {
  seat("seatV", key("keyVictim"));
  mkdirSync(join(dir, "seatL"), { recursive: true });
  symlinkSync(join(dir, "seatV", "claimed-api-key.json"), join(dir, "seatL", "claimed-api-key.json"));
  const logs: string[] = [];
  assert.deepEqual(getEnvWithFallback("agent:seatL:x", { keyPathTemplate: tpl, log: (m: string) => logs.push(m) }), {});
  assert.ok(logs.length > 0 && !logs.join(" ").includes("keyVictim"), "the refusal is logged, the value is not");
});
test("fallback: a seat directory that is a symlink to another seat's directory gives no key", { skip: !canLink && "no symlink privilege" }, () => {
  seat("seatV2", key("keyVictim2"));
  symlinkSync(join(dir, "seatV2"), join(dir, "seatD"), "dir");
  assert.deepEqual(getEnvWithFallback("agent:seatD:x", { keyPathTemplate: tpl }), {});
});
test("fallback: a FIFO as key file gives no key and does not block", { skip: process.platform === "win32" && "no mkfifo" }, () => {
  mkdirSync(join(dir, "seatF"), { recursive: true });
  execFileSync("mkfifo", [join(dir, "seatF", "claimed-api-key.json")]);
  // A blocking read would hang this process, so it runs in a child with a deadline.
  const mod = new URL("./index.js", import.meta.url).href;
  const code = `const m = await import(${JSON.stringify(mod)}); console.log(JSON.stringify(m.getEnvWithFallback("agent:seatF:x", { keyPathTemplate: ${JSON.stringify(tpl)} })));`;
  const r = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", code], { timeout: 5000, encoding: "utf8" });
  assert.equal(r.error?.message ?? null, null, "the read must not block");
  assert.equal(r.stdout.trim().split("\n").pop(), "{}");
});
test("fallback: a key file above the size cap gives no key", () => {
  seat("seatBig", key("k".repeat(20000)));
  assert.deepEqual(getEnvWithFallback("agent:seatBig:x", { keyPathTemplate: tpl }), {});
});

// --- review 2, important 2: the run id comes from the current wake --------
test("runIdFrom: a Paperclip run session key carries the run id; others do not", () => {
  assert.equal(runIdFrom("agent:a1:paperclip:run:7f0c-11"), "7f0c-11");
  assert.equal(runIdFrom("agent:a1:paperclip:issue:i-1"), undefined);
  assert.equal(runIdFrom("agent:a1:main"), undefined);
  assert.equal(runIdFrom(undefined), undefined);
});
test("fallback: PAPERCLIP_RUN_ID is the current wake's run id, never the one in the file", () => {
  seat("seatR", key("keyR", { runId: "run-STALE" }));
  assert.deepEqual(getEnvWithFallback("agent:seatR:paperclip:run:run-NOW", { keyPathTemplate: tpl, apiUrl: "http://pc:3100" }), {
    PAPERCLIP_API_KEY: "keyR", PAPERCLIP_RUN_ID: "run-NOW", PAPERCLIP_API_URL: "http://pc:3100",
  });
  assert.deepEqual(getEnvWithFallback("agent:seatR:paperclip:issue:i-9", { keyPathTemplate: tpl }), { PAPERCLIP_API_KEY: "keyR" });
});

// --- review 2, nit: an expired push never silently becomes the long-lived file key ---
test("expired push without a run id in the wake: no key, and it is logged", () => {
  seat("seatE", key("fileE"));
  setToken("agent:seatE:x", "pushE", 1, 1000);
  const logs: string[] = [];
  assert.deepEqual(getEnvWithFallback("agent:seatE:x", { keyPathTemplate: tpl, log: (m: string) => logs.push(m) }, 5000), {});
  assert.ok(logs.some((m) => m.includes("expired")), "the refusal is logged");
});
test("expired push without a run id: the second and later execs get no key either; a new push wins", () => {
  seat("seatE3", key("fileE3"));
  setToken("agent:seatE3:x", "pushE3", 1, 1000);
  const o = { keyPathTemplate: tpl, log: () => {} };
  assert.deepEqual(getEnvWithFallback("agent:seatE3:x", o, 5000), {}, "first exec after expiry");
  assert.deepEqual(getEnvWithFallback("agent:seatE3:x", o, 6000), {}, "second exec must not read the seat file key");
  assert.deepEqual(getEnvWithFallback("agent:seatE3:x", o, 7000), {}, "third exec too");
  setToken("agent:seatE3:x", "pushE3b", 3600, 8000);
  assert.deepEqual(getEnvWithFallback("agent:seatE3:x", o, 9000), { PAPERCLIP_API_KEY: "pushE3b" }, "a new push overwrites the expired entry");
});
test("expired push with a run id in the wake: the seat file is used with that run id", () => {
  seat("seatE2", key("fileE2"));
  setToken("agent:seatE2:paperclip:run:run-E2", "pushE2", 1, 1000);
  assert.deepEqual(getEnvWithFallback("agent:seatE2:paperclip:run:run-E2", { keyPathTemplate: tpl }, 5000), {
    PAPERCLIP_API_KEY: "fileE2", PAPERCLIP_RUN_ID: "run-E2",
  });
});

// --- fallback content (finding c; review 2, nit) --------------------------
test("parseKeyFile: only JSON with a one-line string token gives a key", () => {
  assert.equal(parseKeyFile(JSON.stringify({ apiKey: "x" })), undefined);
  assert.equal(parseKeyFile(JSON.stringify({ token: 123 })), undefined);
  assert.equal(parseKeyFile("{ broken json"), undefined);
  assert.equal(parseKeyFile(""), undefined);
  assert.equal(parseKeyFile("plaintok\n"), undefined, "plain text is not injected");
  assert.equal(parseKeyFile("line1\nline2"), undefined, "multi-line text is not injected");
  assert.equal(parseKeyFile(key("a\nb")), undefined, "a multi-line token is not injected");
  assert.equal(parseKeyFile(key("a b")), undefined, "a token with whitespace is not injected");
  assert.deepEqual(parseKeyFile(key("k", { runId: "r" })), { token: "k" });
});
test("fallback: plain-text or token-less files are rejected, never injected raw", () => {
  seat("seatJ1", JSON.stringify({ apiKey: "x", agentId: "seatJ1" }));
  seat("seatJ2", JSON.stringify({ token: 123 }));
  seat("seatJ3", "{ broken json");
  seat("seatJ4", "plaintok\n");
  for (const s of ["seatJ1", "seatJ2", "seatJ3", "seatJ4"]) {
    assert.deepEqual(getEnvWithFallback(`agent:${s}:x`, { keyPathTemplate: tpl }), {}, s);
  }
});
test("fallback: pushed token wins over the file", () => {
  seat("seatW", key("filetok"));
  setToken("agent:seatW:x", "pushtok", 60);
  assert.deepEqual(getEnvWithFallback("agent:seatW:x", { keyPathTemplate: tpl }), { PAPERCLIP_API_KEY: "pushtok" });
});
test("fallback: missing file or no template -> empty env, no throw", () => {
  assert.deepEqual(getEnvWithFallback("agent:nofile:x", { keyPathTemplate: tpl }), {});
  assert.deepEqual(getEnvWithFallback("agent:nofile:x", {}), {});
});

// --- wake harvest (OPE-14018) ---------------------------------------------
// The Paperclip openclaw_gateway adapter hands the run key only as wake text. before_prompt_build
// reads it from the current request into the same in-memory store the push uses.
const harvestFromMessage = (rk as any).harvestFromMessage ?? (() => { throw new Error("harvestFromMessage not exported"); });
const fakeJwt = (exp: number) => ["ey" + "JhbGciOiJIUzI1NiJ9",
  Buffer.from(JSON.stringify({ sub: "seat", exp })).toString("base64url"), "c2ln"].join(".");
const wake = (tok: string) => [
  "Paperclip wake event for a cloud adapter.",
  "PAPERCLIP_RUN_ID=run-123",
  "PAPERCLIP_AGENT_ID=a1",
  "PAPERCLIP_API_URL=http://pc:3100/",
  "PAPERCLIP_TASK_ID=t1",
  `PAPERCLIP_API_KEY=${tok}`,
  "Load PAPERCLIP_API_KEY from ~/.openclaw/workspace/paperclip-claimed-api-key.json",
].join("\n");

test("harvest: parses key, run id and api url from the wake text", () => {
  const t = fakeJwt(Math.floor(Date.now() / 1000) + 600);
  assert.deepEqual(harvestFromMessage(wake(t)), { token: t, runId: "run-123", apiUrl: "http://pc:3100/" });
});
test("harvest: no key line, a placeholder or a path is not a key", () => {
  assert.equal(harvestFromMessage("hello"), undefined);
  assert.equal(harvestFromMessage(""), undefined);
  assert.equal(harvestFromMessage(undefined), undefined);
  assert.equal(harvestFromMessage("Load PAPERCLIP_API_KEY from ~/x.json"), undefined);
  assert.equal(harvestFromMessage("PAPERCLIP_API_KEY=<token>"), undefined);
  assert.equal(harvestFromMessage("PAPERCLIP_API_KEY=$(cat ~/k)"), undefined);
  assert.equal(harvestFromMessage("PAPERCLIP_API_KEY=short"), undefined);
});
test("harvest: key in the middle of a line (quoted text) is ignored", () => {
  assert.equal(harvestFromMessage(`comment: please run PAPERCLIP_API_KEY=${fakeJwt(9e9)} now`), undefined);
});

// Fake plugin host: captures registered handlers.
function host(pluginConfig: Record<string, unknown> = {}) {
  const on: Record<string, Function> = {};
  const warns: string[] = [];
  const api = { pluginConfig, on: (n: string, f: Function) => { on[n] = f; }, registerGatewayMethod: () => {}, logger: { warn: (m: string) => warns.push(m) } };
  (rk.default as any).register(api);
  return { on, warns };
}
test("hook: before_prompt_build harvests into the session, resolve_exec_env returns it", () => {
  const { on } = host({ apiUrl: "http://cfg:3100" });
  const t = fakeJwt(Math.floor(Date.now() / 1000) + 600);
  const sk = "agent:pool:paperclip:run:run-999";
  const r = on.before_prompt_build({ prompt: "x", currentUserMessage: wake(t) }, { sessionKey: sk });
  assert.equal(r, undefined, "the hook adds no prompt context");
  assert.deepEqual(on.resolve_exec_env({ sessionKey: sk }, {}),
    { PAPERCLIP_API_KEY: t, PAPERCLIP_RUN_ID: "run-999", PAPERCLIP_API_URL: "http://pc:3100/" });
});
test("hook: a later turn without the key keeps the harvested key", () => {
  const { on } = host();
  const t = fakeJwt(Math.floor(Date.now() / 1000) + 600);
  const sk = "agent:pool:paperclip:run:run-k";
  on.before_prompt_build({ currentUserMessage: wake(t) }, { sessionKey: sk });
  on.before_prompt_build({ currentUserMessage: "" }, { sessionKey: sk });
  on.before_prompt_build({ currentUserMessage: "continue" }, { sessionKey: sk });
  assert.equal(on.resolve_exec_env({ sessionKey: sk }, {}).PAPERCLIP_API_KEY, t);
});
test("hook: only paperclip sessions are harvested", () => {
  const { on } = host();
  const sk = "agent:pool:main";
  on.before_prompt_build({ currentUserMessage: wake(fakeJwt(9e9)) }, { sessionKey: sk });
  assert.deepEqual(on.resolve_exec_env({ sessionKey: sk }, {}), {});
});
test("hook: ttl follows the JWT exp, an expired JWT is not stored", () => {
  const { on } = host();
  const sk = "agent:pool:paperclip:run:run-exp";
  on.before_prompt_build({ currentUserMessage: wake(fakeJwt(Math.floor(Date.now() / 1000) - 5)) }, { sessionKey: sk });
  assert.deepEqual(on.resolve_exec_env({ sessionKey: sk }, {}), {});
});
test("hook: the key never reaches the log", () => {
  const { on, warns } = host();
  const t = fakeJwt(Math.floor(Date.now() / 1000) + 600);
  on.before_prompt_build({ currentUserMessage: wake(t) }, { sessionKey: "agent:pool:paperclip:run:run-log" });
  assert.ok(warns.every((w) => !w.includes(t)));
});
test("hook: without currentUserMessage only a run session falls back to the prompt", () => {
  const { on } = host();
  const t = fakeJwt(Math.floor(Date.now() / 1000) + 600);
  on.before_prompt_build({ prompt: wake(t) }, { sessionKey: "agent:pool:paperclip:run:run-p" });
  assert.equal(on.resolve_exec_env({ sessionKey: "agent:pool:paperclip:run:run-p" }, {}).PAPERCLIP_API_KEY, t);
  on.before_prompt_build({ prompt: wake(t) }, { sessionKey: "agent:pool:paperclip:issue:i1" });
  assert.deepEqual(on.resolve_exec_env({ sessionKey: "agent:pool:paperclip:issue:i1" }, {}), {});
});
test("package entry is plain JS that loads without a TS compile step (OpenClaw gateway load)", () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
  const entry = pkg.openclaw.extensions[0];
  assert.match(entry, /\.js$/, "entry must be .js: OpenClaw's own TS compile of index.ts fails with SyntaxError");
  const r = spawnSync(process.execPath, ["--no-experimental-strip-types", "--check", fileURLToPath(new URL(entry, import.meta.url))], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
test("package entry loads through require() like OpenClaw's loader (no top-level await)", () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
  const entry = fileURLToPath(new URL(pkg.openclaw.extensions[0], import.meta.url));
  const code = `const m = require(${JSON.stringify(entry)}); const d = m.default ?? m; if (typeof d.register !== "function" || d.id !== "paperclip-run-key") process.exit(3);`;
  const r = spawnSync(process.execPath, ["-e", code], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
