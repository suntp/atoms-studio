-- A run keeps the enabled version even if the visitor edits or uninstalls the skill later.
CREATE TABLE skill_bodies (id INTEGER PRIMARY KEY, instructions TEXT NOT NULL UNIQUE);
CREATE TABLE run_skill_snapshots (
 run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, skill_id TEXT NOT NULL,
 body_id INTEGER NOT NULL REFERENCES skill_bodies(id), PRIMARY KEY(run_id,skill_id)
);
ALTER TABLE visitor_skills ADD COLUMN manual_only INTEGER NOT NULL DEFAULT 0;
INSERT OR IGNORE INTO skill_bodies(instructions)
 SELECT json_extract(s.value,'$.instructions') FROM runs r,json_each(r.profile_json,'$.skills') s
 WHERE json_type(s.value,'$.instructions')='text';
INSERT INTO run_skill_snapshots
 SELECT r.id,json_extract(s.value,'$.id'),b.id FROM runs r,json_each(r.profile_json,'$.skills') s
 JOIN skill_bodies b ON b.instructions=json_extract(s.value,'$.instructions')
 WHERE json_type(s.value,'$.id')='text';
UPDATE runs SET profile_json=json_set(profile_json,'$.skills',
 json((SELECT json_group_array(json_remove(s.value,'$.instructions')) FROM json_each(profile_json,'$.skills') s)))
 WHERE json_type(profile_json,'$.skills')='array';
