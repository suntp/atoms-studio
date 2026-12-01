CREATE TABLE visitors (
  id TEXT PRIMARY KEY NOT NULL,
  token_hash BLOB NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  preferences_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(preferences_json)),
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY NOT NULL,
  visitor_id TEXT NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  model_choice TEXT NOT NULL DEFAULT 'default',
  agent_conversation_id INTEGER UNIQUE,
  current_version_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (id, current_version_id) REFERENCES versions(project_id, id)
);
CREATE INDEX projects_by_visitor ON projects(visitor_id, updated_at DESC, id);

CREATE TABLE runs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  client_request_id TEXT NOT NULL,
  agent_submission_id INTEGER,
  base_version_id TEXT,
  user_prompt TEXT NOT NULL,
  requested_choice TEXT NOT NULL,
  resolved_model TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN
    ('queued','generating','validating','repairing','succeeded','failed','interrupted')),
  assistant_summary TEXT,
  error_code TEXT,
  error_message TEXT,
  drained INTEGER NOT NULL DEFAULT 0 CHECK (drained IN (0,1)),
  trace_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(trace_json)),
  rejected_calls TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(rejected_calls)),
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE (project_id, id),
  UNIQUE (project_id, client_request_id),
  UNIQUE (project_id, agent_submission_id),
  FOREIGN KEY (project_id, base_version_id) REFERENCES versions(project_id, id)
);
CREATE INDEX runs_by_project ON runs(project_id, created_at, id);
CREATE UNIQUE INDEX one_active_run ON runs(project_id)
  WHERE drained = 0;

CREATE TABLE run_attempts (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL CHECK (attempt_no BETWEEN 1 AND 4),
  purpose TEXT NOT NULL CHECK (purpose IN ('generate','continue','repair','retry','compact')),
  provider_response_id TEXT UNIQUE,
  actual_model TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('started','ok','invalid','error','unknown')),
  usage_json TEXT CHECK (usage_json IS NULL OR json_valid(usage_json)),
  diagnostics_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(diagnostics_json)),
  reserved_usd_micros INTEGER NOT NULL CHECK (reserved_usd_micros >= 0),
  estimated_usd_micros INTEGER CHECK (estimated_usd_micros >= 0),
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  PRIMARY KEY (run_id, attempt_no)
);
CREATE INDEX attempts_by_time ON run_attempts(started_at, run_id);

CREATE TABLE run_candidates (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  candidate_hash TEXT NOT NULL,
  artifact_json TEXT NOT NULL CHECK (json_valid(artifact_json)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, candidate_hash)
);

CREATE TABLE versions (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL UNIQUE,
  version_no INTEGER NOT NULL CHECK (version_no > 0),
  parent_version_id TEXT,
  source_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  html TEXT NOT NULL,
  css TEXT NOT NULL,
  js TEXT NOT NULL,
  requirements_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(requirements_json)),
  created_at INTEGER NOT NULL,
  UNIQUE (project_id, id),
  UNIQUE (project_id, version_no),
  FOREIGN KEY (project_id, run_id) REFERENCES runs(project_id, id),
  FOREIGN KEY (project_id, parent_version_id) REFERENCES versions(project_id, id)
);

CREATE TABLE preview_state (
  version_id TEXT PRIMARY KEY NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  state_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(state_json)),
  rev INTEGER NOT NULL DEFAULT 0 CHECK (rev >= 0),
  updated_at INTEGER NOT NULL
);
