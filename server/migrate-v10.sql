ALTER TABLE runs ADD COLUMN task_conversation_id INTEGER;
ALTER TABLE runs ADD COLUMN task_submission_id INTEGER;
CREATE TABLE run_source_drafts (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  files_json TEXT NOT NULL CHECK(json_valid(files_json))
);
