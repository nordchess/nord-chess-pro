-- Puzzle Tower progress: one row per cleared level, best stars kept.
-- Apply BEFORE deploying the Worker build that adds
-- GET /api/puzzles/tower and POST /api/puzzles/tower/complete.
-- Pre-migration the Worker reads empty progress and POST returns 503;
-- the client keeps local progress meanwhile. Safe to re-run.
CREATE TABLE IF NOT EXISTS puzzle_tower_progress (
  user_id TEXT NOT NULL REFERENCES users (id),
  level INTEGER NOT NULL,
  puzzle_id TEXT NOT NULL,
  stars INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, level)
);
CREATE INDEX IF NOT EXISTS idx_puzzle_tower_user ON puzzle_tower_progress (user_id);
