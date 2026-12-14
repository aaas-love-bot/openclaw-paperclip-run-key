# Changelog

## 0.3.2

- Load fix: the entry no longer has a top-level `await import("openclaw/plugin-sdk/plugin-entry")`. OpenClaw
  loads plugin entries with `require()`, which fails on an ESM graph with top-level await
  (`ERR_REQUIRE_ASYNC_MODULE`), so 0.3.1 still never loaded on the gateway. The default export is now a plain
  `{ id, name, description, register }` object, which OpenClaw's `resolvePluginModuleExport` accepts; the config
  schema stays in `openclaw.plugin.json`. No logic change. New test loads the entry through `require()`.

## 0.3.1

- Packaging fix: the plugin entry is now plain JS (`index.js`, made from the former `index.ts` by
  `module.stripTypeScriptTypes`, no logic change). OpenClaw's own TS compile of `index.ts` failed with
  `SyntaxError: Unexpected identifier 'Promise'`, so the plugin never loaded on the gateway. Same convention
  as the other gateway plugins (`extensions: ["./index.js"]`).

## 0.3.0

- New `before_prompt_build` hook takes the run key from the wake text. The Paperclip `openclaw_gateway`
  adapter sends the key only as a `PAPERCLIP_API_KEY=<token>` line in the wake, never as a push. Only a whole
  line with a token-shaped value counts. `PAPERCLIP_RUN_ID` comes from the run session key (or the wake
  line), `PAPERCLIP_API_URL` from the wake line. Only `agent:<id>:paperclip...` sessions are harvested.
  Without `currentUserMessage`, the hook falls back to the prompt only in `paperclip:run:<id>` sessions.
  The TTL follows the JWT `exp` claim. The hook needs
  `plugins.entries.paperclip-run-key.hooks.allowConversationAccess: true` (OPE-14018).

## 0.2.0

- **Breaking:** the config key `claimedApiKeyPath` is renamed to `claimedApiKeyPathTemplate` and must contain
  `{agentId}`, so each seat reads only its own key file. A config with the old key, or a template without `{agentId}`,
  gives no seat key. Move the key file into the seat directory (see README) and set the template (OPE-11671).
- Seat key file is read with `O_NOFOLLOW`, a realpath check and an 8 KiB limit; only the claim-api-key JSON
  `{"token": "..."}` is accepted.

## 0.1.0

- First release: run-scoped `PAPERCLIP_API_KEY`, `PAPERCLIP_RUN_ID` and `PAPERCLIP_API_URL` in the exec environment.
