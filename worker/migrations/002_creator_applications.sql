-- Migration 002: creator applications, and creator approve/reject entries in the audit log.
-- Run ONCE, and only on a database created before this migration existed (from an older schema).
-- NOT safe to re-run: the actions table is rebuilt with DROP TABLE, and the CREATE TABLE actions_new
-- fails if it already exists. Databases created from the current schema.sql already include this
-- migration and must not run it.

CREATE TABLE IF NOT EXISTS creator_applications (
  pubkey TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by TEXT,
  note TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS creator_applications_status ON creator_applications (status, updated_at);

-- Rebuild the audit log so its action list allows creator decisions. Existing rows are kept.
CREATE TABLE actions_new (
  id TEXT PRIMARY KEY,
  moderator TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('hide_post', 'unhide_post', 'hide_profile', 'unhide_profile', 'dismiss_report', 'approve_creator', 'reject_creator')),
  target_ref TEXT NOT NULL,
  report_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
INSERT INTO actions_new SELECT * FROM actions;
DROP TABLE actions;
ALTER TABLE actions_new RENAME TO actions;
CREATE INDEX IF NOT EXISTS actions_target ON actions (target_ref, created_at);
