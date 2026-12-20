-- Import runs process a bounded batch per job invocation so a large library never
-- has to finish inside one request. The session and the number of items already
-- handled live on the run row, which is also what the progress endpoint reads.
ALTER TABLE google_import_runs ADD COLUMN session_id TEXT;
ALTER TABLE google_import_runs ADD COLUMN items_done INTEGER NOT NULL DEFAULT 0;
