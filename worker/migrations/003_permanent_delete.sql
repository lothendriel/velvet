-- Migration 003: permanent delete for hidden posts. A deleted post stays hidden and cannot be restored.
-- Run once in the D1 Console for velvet-moderation. Safe to run on a database created from schema.sql.

-- Mark hidden rows that were permanently deleted. Deleted rows are never restored.
ALTER TABLE hidden ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;

-- Allow the delete_post action in the audit log. Rebuild the table, keeping existing rows.
CREATE TABLE actions_new (
  id TEXT PRIMARY KEY,
  moderator TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('hide_post', 'unhide_post', 'hide_profile', 'unhide_profile', 'dismiss_report', 'approve_creator', 'reject_creator', 'delete_post')),
  target_ref TEXT NOT NULL,
  report_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
INSERT INTO actions_new SELECT * FROM actions;
DROP TABLE actions;
ALTER TABLE actions_new RENAME TO actions;
CREATE INDEX IF NOT EXISTS actions_target ON actions (target_ref, created_at);
