# openclaw-paperclip-run-key

OpenClaw plugin that puts a run-scoped `PAPERCLIP_API_KEY`, `PAPERCLIP_RUN_ID` and `PAPERCLIP_API_URL` into the exec
environment, held in memory only (OPE-11671).

## Wake harvest (0.3.0)

The Paperclip `openclaw_gateway` adapter sends the run key only as a `PAPERCLIP_API_KEY=<token>` line in the
wake message. The `before_prompt_build` hook reads that line into the per-session store, so every `exec` in the
run gets the key as env and the agent never copies the key into a tool call. Grant the hook access:

```json
{ "plugins": { "entries": { "paperclip-run-key": { "enabled": true, "hooks": { "allowConversationAccess": true } } } } }
```

## Seat key file (fallback)

When no key was pushed for the session, the plugin reads the calling seat's own key file from
`claimedApiKeyPathTemplate` (must contain `{agentId}`).

- Put the key file directly in the seat directory, for example `/seats/{agentId}/paperclip-claimed-api-key.json`.
  `O_NOFOLLOW` covers only the last path component. Links in intermediate directories are refused by the realpath
  check, but that check and the open are two steps, so a subdirectory below the seat directory adds a race window.
- The file is the claim-api-key JSON `{"token": "..."}`: a regular file of at most 8 KiB, with a one-line token.
  Plain text, multi-line text, FIFOs and symlinks give no key.
- `PAPERCLIP_RUN_ID` always comes from the current wake's session key, never from the file.
- When a pushed key has expired and the wake carries no run id, no key is set for that session, on this and every
  later exec, until a new push replaces it. There is no fallback to the seat key file in that case.

## Upgrading from 0.1.0

Breaking: rename `claimedApiKeyPath` to `claimedApiKeyPathTemplate` (with `{agentId}`). See CHANGELOG.md.
