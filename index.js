
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { relative, resolve } from "node:path";

                                                   
const tokens = new Map                                                  ();

// Builds the exec env. Only non-empty values are set; values are never logged.
function envOf(token        , runId         , apiUrl         )                         {
  const env                         = { PAPERCLIP_API_KEY: token };
  if (runId) env.PAPERCLIP_RUN_ID = runId;
  if (apiUrl) env.PAPERCLIP_API_URL = apiUrl;
  return env;
}

export function setToken(sessionKey        , token        , ttlSec = 3600, now = Date.now(), meta          = {}) {
  tokens.set(sessionKey, { token, exp: now + Math.min(ttlSec, 86400) * 1000, runId: meta.runId, apiUrl: meta.apiUrl });
}
export function getEnv(sessionKey                    , now = Date.now())                         {
  const e = sessionKey ? tokens.get(sessionKey) : undefined;
  if (!e) return {};
  if (e.exp <= now) { tokens.delete(sessionKey ); return {}; }
  return envOf(e.token, e.runId, e.apiUrl);
}

// The calling seat: ctx.agentId if the host passes it, else the OpenClaw session key "agent:<id>:...".
export function agentIdFrom(sessionKey                    , ctx     )                     {
  if (typeof ctx?.agentId === "string" && ctx.agentId) return ctx.agentId;
  const m = /^agent:([^:]+):/.exec(sessionKey ?? "");
  return m ? m[1] : undefined;
}

// One key file per seat. The template must contain {agentId}; a gateway-wide path would hand
// every seat the same key, so it is refused. Ids that could leave the directory are refused too.
export function keyPathFor(template                    , agentId                    )                     {
  if (!template || !agentId || !template.includes("{agentId}")) return undefined;
  if (!/^[A-Za-z0-9_-]+$/.test(agentId)) return undefined;
  return template.split("{agentId}").join(agentId);
}

// The Paperclip run of the current wake. The gateway adapter's "run" session strategy names the
// session agent:<agentId>:paperclip:run:<runId>; other session keys carry no run id.
export function runIdFrom(sessionKey                    )                     {
  const m = /^agent:[^:]+:paperclip:run:([A-Za-z0-9_-]+)$/.exec(sessionKey ?? "");
  return m ? m[1] : undefined;
}

// Key file: the claim-api-key JSON {token, ...}. Only a one-line printable token is used; plain
// text, multi-line text and JSON without such a token are refused, never injected as the key.
// A runId in the file is ignored: the run id comes from the current wake.
export function parseKeyFile(text        )                                {
  let j     ;
  try { j = JSON.parse(text); } catch { return undefined; }
  const token = typeof j?.token === "string" ? j.token.trim() : "";
  return /^[\x21-\x7e]+$/.test(token) ? { token } : undefined;
}

export const MAX_KEY_FILE_BYTES = 8192;

// The directory the seat part of the template starts in, e.g. /keys for /keys/{agentId}/key.json.
function seatBase(template        )         {
  const i = template.indexOf("{agentId}");
  const cut = Math.max(template.lastIndexOf("/", i), template.lastIndexOf("\\", i));
  return cut < 0 ? "." : cut === 0 ? template.slice(0, 1) : template.slice(0, cut);
}

// Reads the seat's key file without following links: no symlink anywhere below the seat base
// (the real path must be exactly the expected one), a regular file only (no FIFO or device),
// opened with O_NOFOLLOW|O_NONBLOCK where the platform has them, and at most MAX_KEY_FILE_BYTES.
export function readSeatKeyFile(path        , base        )                                     {
  let real        , expected        ;
  try {
    const realBase = realpathSync(base);
    expected = resolve(realBase, relative(resolve(base), resolve(path)));
    real = realpathSync(path);
  } catch (e     ) { return { err: e?.code ?? "read error" }; }
  if (real !== expected) return { err: "key path leaves the seat directory through a link" };
  let st;
  try { st = lstatSync(path); } catch (e     ) { return { err: e?.code ?? "read error" }; }
  if (!st.isFile()) return { err: "key path is not a regular file" };
  if (st.size > MAX_KEY_FILE_BYTES) return { err: "key file above the size cap" };
  let fd        ;
  try { fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); }
  catch (e     ) { return { err: e?.code ?? "open error" }; }
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile()) return { err: "key path is not a regular file" };
    if (fst.size > MAX_KEY_FILE_BYTES) return { err: "key file above the size cap" };
    const buf = Buffer.alloc(fst.size);
    const n = readSync(fd, buf, 0, fst.size, 0);
    return { text: buf.subarray(0, n).toString("utf8") };
  } catch (e     ) {
    return { err: e?.code ?? "read error" };
  } finally { closeSync(fd); }
}

                                                                                                                 

// Pushed token first; the configured apiUrl fills in when the push had none.
// Fallback (OPE-11671): no pushed token (continued/automation wake) -> read the calling seat's
// own key file inside the gateway process, with the current wake's run id. An expired push only
// falls back when the wake carries a run id; otherwise no key is set and that is logged.
export function getEnvWithFallback(sessionKey                    , opts               = {}, now = Date.now())                         {
  const runId = runIdFrom(sessionKey);
  const e = sessionKey ? tokens.get(sessionKey) : undefined;
  if (e && e.exp > now) return envOf(e.token, e.runId, e.apiUrl ?? opts.apiUrl);
  if (e) {
    if (!runId) {
      // Keep the expired entry: it marks this session as push-keyed, so every later exec stays
      // keyless too, until a new push overwrites it. Deleting it here would let the second exec
      // fall through to the seat key file.
      opts.log?.("paperclip-run-key: pushed run key expired and this wake has no run id; no key set (no fallback to the seat key file)");
      return {};
    }
    tokens.delete(sessionKey );
  }
  const path = keyPathFor(opts.keyPathTemplate, agentIdFrom(sessionKey, opts.ctx));
  if (!path) return {};
  const read = readSeatKeyFile(path, seatBase(opts.keyPathTemplate ));
  if ("err" in read) { opts.log?.(`paperclip-run-key: no key file for seat (${read.err})`); return {}; }
  const parsed = parseKeyFile(read.text);
  if (!parsed) { opts.log?.("paperclip-run-key: key file has no usable token"); return {}; }
  if (!runId) opts.log?.("paperclip-run-key: seat key set without PAPERCLIP_RUN_ID (this wake has no run id)");
  return envOf(parsed.token, runId, opts.apiUrl);
}

// Wake harvest (OPE-14018). The Paperclip openclaw_gateway adapter hands the run key only as
// wake text (a line `PAPERCLIP_API_KEY=<token>`), never as env or a gateway-method push. Only a
// whole line counts: a key quoted inside other text, a placeholder, a shell expression or a
// "Load PAPERCLIP_API_KEY from <path>" line is not a key.
const lineValue = (text        , name        )                     => {
  const m = new RegExp(`^\\s*${name}\\s*[=:]\\s*\`?([^\\s\`]+)\`?\\s*$`, "m").exec(text);
  return m ? m[1] : undefined;
};
export function harvestFromMessage(text         )                                            {
  if (typeof text !== "string" || !text) return undefined;
  const token = lineValue(text, "PAPERCLIP_API_KEY");
  if (!token || token.length < 20 || !/^[A-Za-z0-9._~+\/=-]+$/.test(token)) return undefined;
  const runId = lineValue(text, "PAPERCLIP_RUN_ID");
  const apiUrl = lineValue(text, "PAPERCLIP_API_URL");
  return {
    token,
    runId: runId && /^[A-Za-z0-9_-]+$/.test(runId) ? runId : undefined,
    apiUrl: apiUrl && /^https?:\/\//.test(apiUrl) ? apiUrl : undefined,
  };
}

// Seconds until the JWT exp claim; undefined when the token is no JWT or has no exp.
export function jwtTtlSec(token        , now = Date.now())                     {
  const part = token.split(".")[1];
  if (!part) return undefined;
  try {
    const exp = JSON.parse(Buffer.from(part, "base64url").toString("utf8"))?.exp;
    return typeof exp === "number" ? Math.floor(exp - now / 1000) : undefined;
  } catch { return undefined; }
}

const PAPERCLIP_SESSION = /^agent:[^:]+:paperclip(:|$)/;

// Plain object entry: OpenClaw require()s the entry, so no top-level await and no SDK import (0.3.2).
// resolvePluginModuleExport accepts { id, register }; the config schema comes from openclaw.plugin.json.
export default {
  id: "paperclip-run-key",
  name: "Paperclip run key",
  description: "Run-scoped PAPERCLIP_API_KEY, PAPERCLIP_RUN_ID and PAPERCLIP_API_URL in exec env, memory only",
  register(api     ) {
    api.registerGatewayMethod("paperclip.runKey.set", ({ params, respond }     ) => {
      const { sessionKey, token, ttlSec, runId, apiUrl } = params ?? {};
      if (typeof sessionKey !== "string" || typeof token !== "string" || !sessionKey || !token) {
        return respond(false, { error: "sessionKey and token required" });
      }
      setToken(sessionKey, token, typeof ttlSec === "number" ? ttlSec : 3600, Date.now(), {
        runId: typeof runId === "string" ? runId : undefined,
        apiUrl: typeof apiUrl === "string" ? apiUrl : undefined,
      });
      respond(true, { ok: true });
    });
    // Needs plugins.entries.paperclip-run-key.hooks.allowConversationAccess=true (non-bundled plugin).
    // Adds no prompt context; a turn without a key line keeps the stored key.
    api.on("before_prompt_build", (event     , ctx     ) => {
      const sessionKey = ctx?.sessionKey ?? event?.sessionKey;
      if (typeof sessionKey !== "string" || !PAPERCLIP_SESSION.test(sessionKey)) return;
      // currentUserMessage is optional per harness. A run-strategy session holds one run only, so its
      // prompt is a safe fallback; an issue or shared session may hold older runs' keys, so it is not.
      const text = typeof event?.currentUserMessage === "string" ? event.currentUserMessage
        : runIdFrom(sessionKey) ? event?.prompt : undefined;
      const h = harvestFromMessage(text);
      if (!h) return;
      const ttl = jwtTtlSec(h.token) ?? 3600;
      if (ttl <= 0) { api?.logger?.warn?.("paperclip-run-key: wake key already expired; not stored"); return; }
      setToken(sessionKey, h.token, ttl, Date.now(), { runId: runIdFrom(sessionKey) ?? h.runId, apiUrl: h.apiUrl });
    });
    api.on("resolve_exec_env", (event     , ctx     ) => getEnvWithFallback(event?.sessionKey ?? ctx?.sessionKey, {
      keyPathTemplate: api?.pluginConfig?.claimedApiKeyPathTemplate,
      apiUrl: api?.pluginConfig?.apiUrl,
      ctx: { agentId: event?.agentId ?? ctx?.agentId },
      log: (m        ) => api?.logger?.warn?.(m),
    }));
  },
};
