-- Nord Chess Pro migration: profile likes (thumbs-up on the profile banner).
-- Apply BEFORE deploying the updated Worker. The Worker tolerates a
-- pre-migration database (like counts read as 0, liking returns 503),
-- but real likes need this table.
CREATE TABLE IF NOT EXISTS profile_likes (
  from_user_id TEXT NOT NULL REFERENCES users (id),
  to_user_id TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (from_user_id, to_user_id)
);
CREATE INDEX IF NOT EXISTS idx_profile_likes_to ON profile_likes (to_user_id);
