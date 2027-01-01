-- Nord Chess Pro migration: account settings (contact/birthday already exist),
-- TOTP two-factor, recovery codes, pending 2FA logins, session devices.
-- Apply BEFORE deploying the updated Worker. Run each statement once;
-- ALTER TABLE ... ADD COLUMN errors if re-run (column already exists) — that
-- error is harmless, skip that statement and continue with the rest.
ALTER TABLE users ADD COLUMN totp_secret TEXT;
ALTER TABLE users ADD COLUMN totp_pending_secret TEXT;
ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN id TEXT;
ALTER TABLE sessions ADD COLUMN device_label TEXT;
ALTER TABLE sessions ADD COLUMN user_agent TEXT;
ALTER TABLE sessions ADD COLUMN last_active_at TEXT;
UPDATE sessions SET id = lower(hex(randomblob(16))) WHERE id IS NULL;
UPDATE sessions SET last_active_at = created_at WHERE last_active_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_id ON sessions (id);
CREATE TABLE IF NOT EXISTS recovery_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  code_hash TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recovery_user ON recovery_codes (user_id);
CREATE TABLE IF NOT EXISTS pending_2fa (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pending_2fa_user ON pending_2fa (user_id);
