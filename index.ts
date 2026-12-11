let definePluginEntry: any;
try { ({ definePluginEntry } = await import("openclaw/plugin-sdk/plugin-entry")); } catch { definePluginEntry = (x: any) => x; }

import { readFileSync } from "node:fs";

type RunMeta = { runId?: string; apiUrl?: string };
const tokens = new Map<string, { token: string; exp: number } & RunMeta>();

// Builds the exec env. Only non-empty values are set; values are never logged.
function envOf(token: string, runId?: string, apiUrl?: string): Record<string, string> {
  const env: Record<string, string> = { PAPERCLIP_API_KEY: token };
  if (runId) env.PAPERCLIP_RUN_ID = runId;
  if (apiUrl) env.PAPERCLIP_API_URL = apiUrl;
  return env;
}

export function setToken(sessionKey: string, token: string, ttlSec = 3600, now = Date.now(), meta: RunMeta = {}) {
  tokens.set(sessionKey, { token, exp: now + Math.min(ttlSec, 86400) * 1000, runId: meta.runId, apiUrl: meta.apiUrl });
}
export function getEnv(sessionKey: string | undefined, now = Date.now()): Record<string, string> {
  const e = sessionKey ? tokens.get(sessionKey) : undefined;
  if (!e) return {};
  if (e.exp <= now) { tokens.delete(sessionKey!); return {}; }
  return envOf(e.token, e.runId, e.apiUrl);
}

// The calling seat: ctx.agentId if the host passes it, else the OpenClaw session key "agent:<id>:...".
export function agentIdFrom(sessionKey: string | undefined, ctx: any): string | undefined {
  if (typeof ctx?.agentId === "string" && ctx.agentId) return ctx.agentId;
  const m = /^agent:([^:]+):/.exec(sessionKey ?? "");
  return m ? m[1] : undefined;
}

// One key file per seat. The template must contain {agentId}; a gateway-wide path would hand
// every seat the same key, so it is refused. Ids that could leave the directory are refused too.
export function keyPathFor(template: string | undefined, agentId: string | undefined): string | undefined {
  if (!template || !agentId || !template.includes("{agentId}")) return undefined;
  if (!/^[A-Za-z0-9_-]+$/.test(agentId)) return undefined;
  return template.split("{agentId}").join(agentId);
}

// Key file: JSON {token, runId?} or a plain-text key. JSON-looking content without a string
// token is refused, never used raw as the key.
export function parseKeyFile(text: string): { token: string; runId?: string } | undefined {
  const raw = text.trim();
  if (!raw) return undefined;
  if (raw.startsWith("{") || raw.startsWith("[") || raw.startsWith("\"")) {
    let j: any;
    try { j = JSON.parse(raw); } catch { return undefined; }
    if (!j || typeof j.token !== "string" || !j.token.trim()) return undefined;
    return typeof j.runId === "string" && j.runId ? { token: j.token.trim(), runId: j.runId } : { token: j.token.trim() };
  }
  return { token: raw };
}

export type FallbackOpts = { keyPathTemplate?: string; apiUrl?: string; ctx?: any; log?: (msg: string) => void };

// Fallback (OPE-11671): no pushed token (continued/automation wake) -> read the calling seat's
// own key file inside the gateway process.
export function getEnvWithFallback(sessionKey: string | undefined, opts: FallbackOpts = {}, now = Date.now()): Record<string, string> {
  const pushed = getEnv(sessionKey, now);
  if (pushed.PAPERCLIP_API_KEY) return pushed;
  const path = keyPathFor(opts.keyPathTemplate, agentIdFrom(sessionKey, opts.ctx));
  if (!path) return {};
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (e: any) { opts.log?.(`paperclip-run-key: no key file for seat (${e?.code ?? "read error"})`); return {}; }
  const parsed = parseKeyFile(text);
  if (!parsed) { opts.log?.("paperclip-run-key: key file has no usable token"); return {}; }
  return envOf(parsed.token, parsed.runId, opts.apiUrl);
}

export default definePluginEntry({
  id: "paperclip-run-key",
  name: "Paperclip run key",
  description: "Run-scoped PAPERCLIP_API_KEY, PAPERCLIP_RUN_ID and PAPERCLIP_API_URL in exec env, memory only",
  register(api: any) {
    api.registerGatewayMethod("paperclip.runKey.set", ({ params, respond }: any) => {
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
    api.on("resolve_exec_env", (event: any, ctx: any) => getEnvWithFallback(event?.sessionKey ?? ctx?.sessionKey, {
      keyPathTemplate: api?.pluginConfig?.claimedApiKeyPathTemplate,
      apiUrl: api?.pluginConfig?.apiUrl,
      ctx: { agentId: event?.agentId ?? ctx?.agentId },
      log: (m: string) => api?.logger?.warn?.(m),
    }));
  },
});
