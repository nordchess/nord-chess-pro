-- Puzzle Tower rewards: anti-farm claim rows for level coins/XP and
-- one-time milestone chests (10/20/30 cleared levels + Level 38 crown).
-- Apply BEFORE deploying the Worker build that awards tower rewards.
-- Safe to re-run. Pre-migration the Worker still saves tower progress
-- with zero rewards and milestone claim returns 503.
CREATE TABLE IF NOT EXISTS puzzle_tower_reward_claims (
  user_id TEXT NOT NULL REFERENCES users (id),
  level INTEGER NOT NULL,
  stars_rewarded INTEGER NOT NULL DEFAULT 0,
  claim_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, level)
);
CREATE INDEX IF NOT EXISTS idx_puzzle_tower_reward_user
  ON puzzle_tower_reward_claims (user_id);

CREATE TABLE IF NOT EXISTS puzzle_tower_milestone_claims (
  user_id TEXT NOT NULL REFERENCES users (id),
  milestone INTEGER NOT NULL,
  coins INTEGER NOT NULL,
  xp INTEGER NOT NULL,
  claim_id TEXT NOT NULL,
  claimed_at TEXT NOT NULL,
  PRIMARY KEY (user_id, milestone)
);
CREATE INDEX IF NOT EXISTS idx_puzzle_tower_milestone_user
  ON puzzle_tower_milestone_claims (user_id);
