-- Google Photos import for a single owner: accounts, server-side tokens, import
-- runs, per-file source references and a global content identity for dedupe.
-- Everything here is scoped to the one user; nothing is shared or public.

CREATE TABLE IF NOT EXISTS google_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  google_sub TEXT NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT,
  scopes TEXT NOT NULL,
  token_cipher TEXT NOT NULL,
  token_key_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active',
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  UNIQUE (user_id, google_sub)
);

CREATE TABLE IF NOT EXISTS google_oauth_states (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  state_hash TEXT NOT NULL UNIQUE,
  code_verifier TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_google_states_expiry ON google_oauth_states(expires_at);

CREATE TABLE IF NOT EXISTS google_import_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  account_id TEXT NOT NULL REFERENCES google_accounts(id),
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  items_seen INTEGER NOT NULL DEFAULT 0,
  items_imported INTEGER NOT NULL DEFAULT 0,
  items_duplicate INTEGER NOT NULL DEFAULT 0,
  items_failed INTEGER NOT NULL DEFAULT 0,
  cursor TEXT,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_import_runs_account ON google_import_runs(account_id, started_at);

-- One row per distinct file content, for the whole library, not just imports.
-- sha256 is the identity: the same bytes arriving from a second account or a
-- second encoding of the same source never creates a second stored file.
CREATE TABLE IF NOT EXISTS imported_media (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  sha256 TEXT NOT NULL,
  media_kind TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  duration_ms INTEGER,
  captured_at TEXT,
  attachment_id TEXT REFERENCES attachments(id),
  memory_id TEXT REFERENCES memories(id),
  perceptual_hash TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, sha256)
);
CREATE INDEX IF NOT EXISTS idx_imported_media_attachment ON imported_media(attachment_id);
CREATE INDEX IF NOT EXISTS idx_imported_media_memory ON imported_media(memory_id);
CREATE INDEX IF NOT EXISTS idx_imported_media_captured ON imported_media(captured_at);

-- Every origin of a stored file. Two Google accounts holding the same photo
-- produce two source rows and one imported_media row.
CREATE TABLE IF NOT EXISTS media_sources (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  imported_media_id TEXT NOT NULL REFERENCES imported_media(id),
  provider TEXT NOT NULL,
  account_id TEXT REFERENCES google_accounts(id),
  source_id TEXT NOT NULL,
  source_url TEXT,
  filename TEXT,
  imported_at TEXT NOT NULL,
  UNIQUE (provider, account_id, source_id)
);
CREATE INDEX IF NOT EXISTS idx_media_sources_media ON media_sources(imported_media_id);

-- Reserved enrichment surface: OCR (including Arabic), people, place, timeline
-- event and the memory a file came from. Written later, without a rewrite of the
-- tables above.
CREATE TABLE IF NOT EXISTS media_enrichment (
  imported_media_id TEXT PRIMARY KEY REFERENCES imported_media(id),
  attachment_id TEXT,
  ocr_text TEXT,
  ocr_language TEXT,
  ocr_status TEXT,
  people_json TEXT,
  place_json TEXT,
  event_id TEXT,
  origin_memory_id TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_enrichment_event ON media_enrichment(event_id);
CREATE INDEX IF NOT EXISTS idx_media_enrichment_origin ON media_enrichment(origin_memory_id);
