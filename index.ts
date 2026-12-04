let definePluginEntry: any;
try { ({ definePluginEntry } = await import("openclaw/plugin-sdk/plugin-entry")); } catch { definePluginEntry = (x: any) => x; }

const tokens = new Map<string, { token: string; exp: number }>();

export function setToken(sessionKey: string, token: string, ttlSec = 3600, now = Date.now()) {
  tokens.set(sessionKey, { token, exp: now + Math.min(ttlSec, 86400) * 1000 });
}
export function getEnv(sessionKey: string | undefined, now = Date.now()): Record<string, string> {
  const e = sessionKey ? tokens.get(sessionKey) : undefined;
  if (!e) return {};
  if (e.exp <= now) { tokens.delete(sessionKey!); return {}; }
  return { PAPERCLIP_API_KEY: e.token };
}

export default definePluginEntry({
  id: "paperclip-run-key",
  name: "Paperclip run key",
  description: "Run-scoped PAPERCLIP_API_KEY in exec env, memory only",
  register(api: any) {
    api.registerGatewayMethod("paperclip.runKey.set", ({ params, respond }: any) => {
      const { sessionKey, token, ttlSec } = params ?? {};
      if (typeof sessionKey !== "string" || typeof token !== "string" || !sessionKey || !token) {
        return respond(false, { error: "sessionKey and token required" });
      }
      setToken(sessionKey, token, typeof ttlSec === "number" ? ttlSec : 3600);
      respond(true, { ok: true });
    });
    api.on("resolve_exec_env", (event: any, ctx: any) => getEnv(event?.sessionKey ?? ctx?.sessionKey));
  },
});
