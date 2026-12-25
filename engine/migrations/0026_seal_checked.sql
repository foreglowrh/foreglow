-- When a waiting seal was last looked at again, so one that never resolves cannot hold up the others.
ALTER TABLE seals ADD COLUMN checked_at TEXT;
