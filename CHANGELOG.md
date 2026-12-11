# Changelog

## 0.2.0

- **Breaking:** the config key `claimedApiKeyPath` is renamed to `claimedApiKeyPathTemplate` and must contain
  `{agentId}`, so each seat reads only its own key file. A config with the old key, or a template without `{agentId}`,
  gives no seat key. Move the key file into the seat directory (see README) and set the template (OPE-11671).
- Seat key file is read with `O_NOFOLLOW`, a realpath check and an 8 KiB limit; only the claim-api-key JSON
  `{"token": "..."}` is accepted.

## 0.1.0

- First release: run-scoped `PAPERCLIP_API_KEY`, `PAPERCLIP_RUN_ID` and `PAPERCLIP_API_URL` in the exec environment.
