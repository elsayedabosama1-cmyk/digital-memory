-- Full text index maintained by the application (title, content, tags, attachment text).
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
  memory_id UNINDEXED,
  title,
  content,
  tags,
  extra,
  tokenize = 'unicode61 remove_diacritics 2'
);
