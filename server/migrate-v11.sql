CREATE TABLE preview_runtimes (
  id TEXT PRIMARY KEY NOT NULL CHECK(length(id) = 64),
  script TEXT NOT NULL CHECK(length(script) > 0)
);
