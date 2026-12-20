-- Cross-account duplicate detection. Metadata only: an item imported for dedupe
-- keeps its fingerprint and facts, never its bytes.

ALTER TABLE imported_media ADD COLUMN dedupe_only INTEGER NOT NULL DEFAULT 0;
ALTER TABLE imported_media ADD COLUMN phash TEXT;
ALTER TABLE imported_media ADD COLUMN phash_status TEXT;

CREATE TABLE IF NOT EXISTS duplicate_groups (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  confidence REAL NOT NULL,
  item_count INTEGER NOT NULL,
  total_bytes INTEGER NOT NULL,
  reclaimable_bytes INTEGER NOT NULL,
  survivor_media_id TEXT,
  survivor_reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dupe_groups_user ON duplicate_groups(user_id, kind);

CREATE TABLE IF NOT EXISTS duplicate_group_items (
  group_id TEXT NOT NULL REFERENCES duplicate_groups(id),
  item_key TEXT NOT NULL,
  imported_media_id TEXT NOT NULL,
  account_id TEXT,
  account_email TEXT,
  filename TEXT,
  width INTEGER,
  height INTEGER,
  size INTEGER,
  captured_at TEXT,
  sha256 TEXT,
  is_survivor INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, item_key)
);
CREATE INDEX IF NOT EXISTS idx_dupe_items_media ON duplicate_group_items(imported_media_id);
CREATE INDEX IF NOT EXISTS idx_media_sources_account ON media_sources(account_id, imported_media_id);

-- Fast lookup of the cheap pre-filter: same capture second and same dimensions.
CREATE INDEX IF NOT EXISTS idx_imported_media_prefilter ON imported_media(user_id, captured_at, width, height);
