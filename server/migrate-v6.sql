CREATE TABLE revision_tasks (
 build_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
 verify_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
 project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 source_id TEXT NOT NULL REFERENCES versions(id), review_revision INTEGER NOT NULL,
 request_id TEXT NOT NULL, signature TEXT NOT NULL, note TEXT NOT NULL,
 input_json TEXT NOT NULL CHECK(json_valid(input_json)), width INTEGER NOT NULL, height INTEGER NOT NULL,
 conversation_id INTEGER, replay_json TEXT CHECK(replay_json IS NULL OR json_valid(replay_json)),
 result TEXT CHECK(result IN ('pass','fail','inconclusive')), reason TEXT,
 UNIQUE(project_id,request_id), UNIQUE(source_id,review_revision)
);
CREATE INDEX revisions_in_project ON revision_tasks(project_id);
CREATE TABLE report_editions(
 run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, series TEXT NOT NULL,
 occurrence INTEGER NOT NULL, snapshot TEXT NOT NULL CHECK(json_valid(snapshot)), UNIQUE(series,occurrence)
);
CREATE TABLE revision_tool_calls(
 run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, call_id TEXT NOT NULL,
 name TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(run_id,call_id)
);
