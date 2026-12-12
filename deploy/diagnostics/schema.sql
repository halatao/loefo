CREATE TABLE IF NOT EXISTS batches (
  id TEXT PRIMARY KEY, component TEXT NOT NULL, version TEXT NOT NULL,
  rule TEXT NOT NULL, occurrences INTEGER NOT NULL, received_ms INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS batches_expiry ON batches(received_ms);
CREATE INDEX IF NOT EXISTS batches_signal ON batches(version,rule,received_ms);
CREATE TABLE IF NOT EXISTS capacity (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1), retained INTEGER NOT NULL,
  minute INTEGER NOT NULL, requests INTEGER NOT NULL
);
INSERT OR IGNORE INTO capacity VALUES(1,0,0,0);
CREATE TABLE IF NOT EXISTS triage (
  scope TEXT PRIMARY KEY CHECK(scope IN ('production','acceptance')), state TEXT NOT NULL DEFAULT 'idle',
  version TEXT, build TEXT, owner TEXT, checked_ms INTEGER NOT NULL DEFAULT 0,
  next_ms INTEGER NOT NULL DEFAULT 0, number INTEGER
) WITHOUT ROWID;
INSERT OR IGNORE INTO triage(scope) VALUES('production'),('acceptance');
