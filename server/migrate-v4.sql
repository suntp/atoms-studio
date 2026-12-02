ALTER TABLE versions ADD COLUMN source_json TEXT CHECK (source_json IS NULL OR json_valid(source_json));
ALTER TABLE runs ADD COLUMN waiting INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN submitted_base TEXT;
ALTER TABLE runs ADD COLUMN uploads_ready INTEGER NOT NULL DEFAULT 1;
ALTER TABLE runs ADD COLUMN manual INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN started_at INTEGER;
ALTER TABLE runs ADD COLUMN first_response_at INTEGER;
UPDATE runs SET submitted_base=base_version_id,
 started_at=(SELECT min(started_at) FROM run_attempts WHERE run_id=runs.id);
DROP INDEX one_active_run;
CREATE UNIQUE INDEX one_active_run ON runs(project_id) WHERE drained=0 AND waiting=0;
CREATE INDEX waiting_runs ON runs(project_id,waiting,drained,created_at);
ALTER TABLE schedules RENAME TO old_schedules;
CREATE TABLE schedules(id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES visitors(id),project_id TEXT REFERENCES projects(id),
 target TEXT NOT NULL CHECK(target IN ('existing','new')),prompt TEXT NOT NULL,model TEXT NOT NULL,frequency TEXT NOT NULL,
 every INTEGER NOT NULL DEFAULT 1,start_at INTEGER NOT NULL,zone TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,
 next_at INTEGER,last_at INTEGER,last_run TEXT REFERENCES runs(id),error TEXT);
INSERT INTO schedules(id,owner,project_id,target,prompt,model,frequency,start_at,zone,enabled,next_at,last_at,last_run,error)
 SELECT s.id,p.visitor_id,p.id,'existing',s.prompt,s.model,s.frequency,s.start_at,s.zone,s.enabled,s.next_at,s.last_at,s.last_run,s.error FROM old_schedules s JOIN projects p ON p.id=s.project_id;
DROP TABLE old_schedules;
CREATE INDEX due_schedules ON schedules(enabled,next_at);
CREATE TABLE marketplace_sources(owner TEXT NOT NULL REFERENCES visitors(id),repo TEXT NOT NULL,enabled INTEGER NOT NULL,PRIMARY KEY(owner,repo));
CREATE TABLE visitor_skills(owner TEXT NOT NULL REFERENCES visitors(id),id TEXT NOT NULL,name TEXT NOT NULL,description TEXT NOT NULL,
 instructions TEXT NOT NULL,source TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(owner,id));

ALTER TABLE schedules ADD COLUMN notification TEXT NOT NULL DEFAULT 'important';
CREATE TABLE schedule_runs(run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE);
INSERT INTO schedule_runs SELECT last_run,id FROM schedules WHERE last_run IS NOT NULL;
CREATE INDEX schedule_run_history ON schedule_runs(schedule_id,run_id);
