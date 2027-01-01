-- Nord Chess Pro migration: server-verified progression parity
-- (XP/coins/level, puzzle rating + daily streak, owned shop items,
-- avatar frame, daily mission claims, puzzle results).
-- Apply BEFORE deploying the updated Worker for the new endpoints to work;
-- the Worker tolerates a pre-migration database (payload defaults, games
-- still record, new write endpoints return 503) so login never breaks.
-- Run each statement once; ALTER TABLE ... ADD COLUMN errors if re-run
-- (column already exists) — that error is harmless, skip that statement
-- and continue with the rest.
ALTER TABLE users ADD COLUMN xp INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN coins INTEGER NOT NULL DEFAULT 100;
ALTER TABLE users ADD COLUMN puzzle_rating INTEGER NOT NULL DEFAULT 800;
ALTER TABLE users ADD COLUMN daily_streak INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN last_daily TEXT;
ALTER TABLE users ADD COLUMN owned_items TEXT NOT NULL DEFAULT '[]';
ALTER TABLE users ADD COLUMN avatar_frame TEXT;
CREATE TABLE IF NOT EXISTS mission_claims (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  mission_id TEXT NOT NULL,
  day TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, mission_id, day)
);
CREATE INDEX IF NOT EXISTS idx_mission_claims_user_day ON mission_claims (user_id, day);
CREATE TABLE IF NOT EXISTS puzzle_results (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  puzzle_id TEXT NOT NULL,
  solved INTEGER NOT NULL DEFAULT 0,
  day TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_puzzle_results_user_day ON puzzle_results (user_id, day);
