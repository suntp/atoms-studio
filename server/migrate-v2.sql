ALTER TABLE runs ADD COLUMN kind TEXT NOT NULL DEFAULT 'app';
ALTER TABLE runs ADD COLUMN live_text TEXT NOT NULL DEFAULT '';
ALTER TABLE runs ADD COLUMN reasoning_summary TEXT NOT NULL DEFAULT '';
ALTER TABLE runs ADD COLUMN sources_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE runs ADD COLUMN question_json TEXT;
ALTER TABLE runs ADD COLUMN profile_json TEXT;
ALTER TABLE runs ADD COLUMN uploads_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE runs ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN creation_key TEXT;
CREATE UNIQUE INDEX project_creation_key ON projects(visitor_id,creation_key);
ALTER TABLE run_attempts RENAME TO previous_attempts;
DROP INDEX attempts_by_time;
CREATE TABLE run_attempts (
 run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, attempt_no INTEGER NOT NULL CHECK (attempt_no BETWEEN 1 AND 8),
 purpose TEXT NOT NULL,provider_response_id TEXT UNIQUE,actual_model TEXT,outcome TEXT NOT NULL,usage_json TEXT,
 diagnostics_json TEXT NOT NULL DEFAULT '[]',reserved_usd_micros INTEGER NOT NULL,estimated_usd_micros INTEGER,
 started_at INTEGER NOT NULL,ended_at INTEGER,input_estimate INTEGER NOT NULL DEFAULT 0,overhead INTEGER NOT NULL DEFAULT 0,web_calls INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(run_id,attempt_no)
);
INSERT INTO run_attempts(run_id,attempt_no,purpose,provider_response_id,actual_model,outcome,usage_json,diagnostics_json,reserved_usd_micros,estimated_usd_micros,started_at,ended_at)
SELECT run_id,attempt_no,purpose,provider_response_id,actual_model,outcome,usage_json,diagnostics_json,reserved_usd_micros,estimated_usd_micros,started_at,ended_at FROM previous_attempts;
DROP TABLE previous_attempts;
CREATE INDEX attempts_by_time ON run_attempts(started_at,run_id);
CREATE TABLE project_files(project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,path TEXT NOT NULL,content TEXT NOT NULL,updated_at INTEGER NOT NULL,PRIMARY KEY(project_id,path));
CREATE TABLE tool_receipts(run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,call_id TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(run_id,call_id));
CREATE TABLE ui_audits(version_id TEXT PRIMARY KEY REFERENCES versions(id) ON DELETE CASCADE,report TEXT NOT NULL);
CREATE TABLE model_limits(model TEXT PRIMARY KEY,tokens INTEGER,requests INTEGER,observed_at INTEGER NOT NULL);
CREATE TABLE schedules(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,prompt TEXT NOT NULL,model TEXT NOT NULL,frequency TEXT NOT NULL,start_at INTEGER NOT NULL,zone TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,next_at INTEGER,last_at INTEGER,last_run TEXT REFERENCES runs(id),error TEXT);
CREATE INDEX due_schedules ON schedules(enabled,next_at);
ALTER TABLE runs ADD COLUMN runtime_scope TEXT NOT NULL DEFAULT 'legacy';
CREATE TABLE isolated_runtimes(project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,conversation_id INTEGER NOT NULL);
