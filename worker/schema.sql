-- Velvet moderation database (Cloudflare D1).
-- Apply with: npx wrangler d1 execute velvet-moderation --remote --file=worker/schema.sql

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,                 -- random id
  reporter TEXT NOT NULL,              -- reporter pubkey (hex)
  target_type TEXT NOT NULL CHECK (target_type IN ('post', 'profile')),
  target_pubkey TEXT NOT NULL,         -- creator pubkey (hex)
  target_ref TEXT NOT NULL,            -- post address (35421:<pubkey>:<d>) or the pubkey for profiles
  reason TEXT NOT NULL CHECK (reason IN ('minors', 'non_consensual', 'illegal', 'harassment', 'spam', 'impersonation', 'other')),
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'dismissed')),
  created_at INTEGER NOT NULL          -- unix seconds
);
CREATE INDEX IF NOT EXISTS reports_status ON reports (status, created_at);
CREATE INDEX IF NOT EXISTS reports_target ON reports (target_ref);

-- Moderator decisions. Every change is recorded here, so there is an audit trail.
CREATE TABLE IF NOT EXISTS actions (
  id TEXT PRIMARY KEY,
  moderator TEXT NOT NULL,             -- moderator pubkey (hex)
  action TEXT NOT NULL CHECK (action IN ('hide_post', 'unhide_post', 'hide_profile', 'unhide_profile', 'dismiss_report', 'approve_creator', 'reject_creator', 'delete_post')),
  target_ref TEXT NOT NULL,            -- post address or creator pubkey
  report_id TEXT,                      -- optional report this action resolves
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS actions_target ON actions (target_ref, created_at);

-- Current hidden state. One row per target. The latest action decides the state.
CREATE TABLE IF NOT EXISTS hidden (
  target_ref TEXT PRIMARY KEY,         -- post address or creator pubkey
  target_type TEXT NOT NULL CHECK (target_type IN ('post', 'profile')),
  hidden_by TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0   -- 1 = permanently deleted; can never be unhidden
);

-- Creator applications. A user applies by opting in; a moderator approves or rejects.
CREATE TABLE IF NOT EXISTS creator_applications (
  pubkey TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by TEXT,
  note TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS creator_applications_status ON creator_applications (status, updated_at);
