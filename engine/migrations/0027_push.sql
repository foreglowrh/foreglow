-- Browser notifications. One row per browser, no account. The row is deleted when the visitor turns it off or the browser drops it.
CREATE TABLE pushes (
  id TEXT PRIMARY KEY,               -- 16 hex
  endpoint_hash TEXT NOT NULL UNIQUE,
  sub TEXT NOT NULL,                 -- { endpoint, p256dh, auth }
  stop_hash TEXT NOT NULL,           -- sha256 of the code that only this browser keeps
  symbols TEXT NOT NULL DEFAULT '[]',
  kinds TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  last_sign_id INTEGER NOT NULL DEFAULT 0,
  fails INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX pushes_cursor ON pushes (last_sign_id);
