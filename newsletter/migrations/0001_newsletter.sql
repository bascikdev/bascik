-- One row per address. Unsubscribing deletes the row; a pending row that is never confirmed is deleted after
-- seven days (src/subscribers.ts, purge).
CREATE TABLE subscribers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed')),
  created_at INTEGER NOT NULL,
  confirm_sent_at INTEGER,
  confirmed_at INTEGER
);
CREATE INDEX subscribers_status ON subscribers (status, created_at);

-- One row per email written to the list. `key` is the sender's own name for it (such as release-1.2.0), so
-- creating the same issue twice changes nothing.
CREATE TABLE issues (
  key TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  html TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'sending', 'sent')),
  created_at INTEGER NOT NULL,
  -- When a test of exactly this content was last sent, cleared when the content changes. An issue is queued
  -- only once this is set, so what goes to the list is what someone read in an inbox.
  tested_at INTEGER,
  queued_at INTEGER,
  finished_at INTEGER
);

-- One row per issue and subscriber, written when the issue is queued. A row is claimed (queued -> sending)
-- before Gmail is called, so a subscriber never gets an issue twice. `unknown` is a send whose outcome was never
-- learned; it is not retried.
CREATE TABLE deliveries (
  issue_key TEXT NOT NULL,
  subscriber_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'unknown')),
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  error TEXT,
  PRIMARY KEY (issue_key, subscriber_id)
);
CREATE INDEX deliveries_status ON deliveries (status, updated_at);

-- One row per email handed to Gmail, kept for two days, to hold the rolling 24-hour budgets.
CREATE TABLE sends (
  at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('confirm', 'issue'))
);
CREATE INDEX sends_at ON sends (at);
