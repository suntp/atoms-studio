CREATE TABLE run_guidance (
 id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
 request_id TEXT NOT NULL, prompt TEXT NOT NULL, uploads_json TEXT NOT NULL CHECK(json_valid(uploads_json)),
 received_at INTEGER NOT NULL, first_attempt INTEGER, UNIQUE(run_id,request_id)
);
ALTER TABLE run_attempts ADD COLUMN composition_json TEXT CHECK(composition_json IS NULL OR json_valid(composition_json));
CREATE VIEW project_uploads AS
 SELECT r.project_id, r.id AS run_id,r.created_at AS at,0 AS seq,r.waiting,r.uploads_json FROM runs r
 UNION ALL SELECT r.project_id,r.id,g.received_at,g.id,r.waiting,g.uploads_json FROM run_guidance g JOIN runs r ON r.id=g.run_id;
