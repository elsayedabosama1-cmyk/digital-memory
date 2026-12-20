# Google Photos import: data model and flow

Single owner. Nothing here is multi-tenant, shareable or public, and no token ever
reaches the browser.

## Tables (migration 0004)

| Table | Holds | Why it exists |
| --- | --- | --- |
| `google_accounts` | one row per connected Google account: `google_sub`, email, granted scopes, encrypted refresh token, status | several accounts at once, each revocable and each with its own errors |
| `google_oauth_states` | short-lived PKCE state per authorization attempt | the consent round trip cannot be forged or replayed |
| `google_import_runs` | one row per import: counts of seen, imported, duplicate, failed, plus a cursor and last error | per-run progress and resume, so an interrupted import continues instead of restarting |
| `imported_media` | one row per distinct file content, keyed by `sha256` for the whole library | dedupe across accounts and across re-imports; also the place to record size, dimensions, duration and capture time |
| `media_sources` | every origin of a stored file: provider, account, provider item id | the same photo in two accounts becomes two sources and one stored file |
| `media_enrichment` | OCR text and language, people, place, event id, origin memory | roadmap items 5 to 7 write here later with no migration |

Dedupe is `UNIQUE (user_id, sha256)` on `imported_media`. Uploads made through the
normal attachment form record their hash there too, so "already in the library"
covers everything, not only imports. A perceptual hash is stored when available and
is never used on its own to drop a file: only identical bytes are deduplicated, so a
near-duplicate stays visible rather than being silently discarded.

## Tokens

The refresh token is stored encrypted (AES-GCM) with a key from the Cloudflare secret
store, `token_key_version` allows rotation, and the ciphertext column never leaves the
worker. The client only ever sees account labels, email, status and counts. Revoking
an account sets `revoked_at`, wipes the ciphertext and leaves the imported files
untouched: they are already stored bytes in the memory system, not links back to Google.

## Flow

1. Connect: build a Picker-scoped authorization URL with PKCE, store the state, return
   the URL to the client. Consent happens in Google's own page.
2. Callback: exchange the code, read the account identity, encrypt and store the
   refresh token, create the account row.
3. Import: create a run, list the picked items through the Picker API, and for each
   item download the original bytes, hash them, then either attach to an existing
   memory or create one, insert `imported_media` + `media_sources`, and update the run
   counters. Failures increment `items_failed` and keep the item retryable.
4. Expiry, revocation, rate limits: an expired access token is refreshed from the
   stored refresh token; a revoked account stops the run with a clear status instead of
   retrying forever; 429 and 5xx back off and keep the cursor.
5. Files stay usable after the Google session is gone: they live in the same storage as
   every other attachment and are served by the app, not by Google.

## What belongs where, later

- OCR text and language: `media_enrichment.ocr_text`, `ocr_language`, `ocr_status`.
- People: `media_enrichment.people_json`.
- Place: `media_enrichment.place_json`.
- Timeline and event linking: `media_enrichment.event_id`.
- Origin: `media_enrichment.origin_memory_id`, plus `media_sources` for the provider side.

There is no separate gallery. An imported photo is an attachment on a memory, exactly
like a photo added by hand, and it appears in the same timeline and search.
