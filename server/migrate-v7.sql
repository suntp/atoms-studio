-- Pi allocates submission IDs inside each runtime database.
ALTER TABLE revision_tasks ADD COLUMN submission_id INTEGER;
