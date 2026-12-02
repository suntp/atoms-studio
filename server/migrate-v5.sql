CREATE TABLE mobile_pairs (
 project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
 id TEXT NOT NULL UNIQUE, invite_hash BLOB, phone_id TEXT REFERENCES visitors(id),
 compare_code TEXT, permission TEXT CHECK(permission IN ('view','control')),
 expires_at INTEGER NOT NULL, activity INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE mobile_reviews (
 version_id TEXT PRIMARY KEY REFERENCES versions(id) ON DELETE CASCADE,
 verdict TEXT NOT NULL CHECK(verdict IN ('pass','changes')), note TEXT NOT NULL, reviewed_at INTEGER NOT NULL, width INTEGER NOT NULL,height INTEGER NOT NULL,revision INTEGER NOT NULL
);
