-- Nord Chess Pro — D1 schema
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email TEXT UNIQUE COLLATE NOCASE,
  phone TEXT UNIQUE,
  birthday TEXT,
  password_hash TEXT,
  password_salt TEXT,
  google_sub TEXT UNIQUE,
  google_picture TEXT,
  avatar TEXT,
  bio TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  rating INTEGER NOT NULL DEFAULT 800,
  peak INTEGER NOT NULL DEFAULT 800,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  draws INTEGER NOT NULL DEFAULT 0,
  streak INTEGER NOT NULL DEFAULT 0,
  best_streak INTEGER NOT NULL DEFAULT 0,
  xp INTEGER NOT NULL DEFAULT 0,
  coins INTEGER NOT NULL DEFAULT 100,
  puzzle_rating INTEGER NOT NULL DEFAULT 800,
  daily_streak INTEGER NOT NULL DEFAULT 0,
  last_daily TEXT,
  owned_items TEXT NOT NULL DEFAULT '[]',
  avatar_frame TEXT,
  last_seen_at TEXT,
  totp_secret TEXT,
  totp_pending_secret TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_rating ON users (rating DESC);
CREATE INDEX IF NOT EXISTS idx_users_username ON users (username COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT,
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  device_label TEXT,
  user_agent TEXT,
  last_active_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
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

CREATE TABLE IF NOT EXISTS pending_google (
  token_hash TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT,
  picture TEXT,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS friend_requests (
  id TEXT PRIMARY KEY,
  from_user_id TEXT NOT NULL REFERENCES users (id),
  to_user_id TEXT NOT NULL REFERENCES users (id),
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_requests_to ON friend_requests (to_user_id, status);
CREATE INDEX IF NOT EXISTS idx_requests_from ON friend_requests (from_user_id, status);

CREATE TABLE IF NOT EXISTS friendships (
  user_id TEXT NOT NULL REFERENCES users (id),
  friend_id TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, friend_id)
);
CREATE INDEX IF NOT EXISTS idx_friendships_user ON friendships (user_id);

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  opponent TEXT NOT NULL,
  opponent_rating INTEGER,
  result TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'bot',
  opening TEXT,
  moves INTEGER,
  pgn TEXT,
  rating_change INTEGER NOT NULL DEFAULT 0,
  rating_after INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_games_user ON games (user_id, created_at DESC);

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

CREATE TABLE IF NOT EXISTS login_attempts (
  rate_key TEXT NOT NULL,
  attempted_at TEXT NOT NULL,
  success INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts (rate_key, attempted_at);

CREATE TABLE IF NOT EXISTS profile_likes (
  from_user_id TEXT NOT NULL REFERENCES users (id),
  to_user_id TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (from_user_id, to_user_id)
);
CREATE INDEX IF NOT EXISTS idx_profile_likes_to ON profile_likes (to_user_id);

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
-- Message box: Gifts / Notifications / Report
CREATE TABLE IF NOT EXISTS inbox_gifts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  gift_key TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  coins INTEGER NOT NULL DEFAULT 0,
  xp INTEGER NOT NULL DEFAULT 0,
  claimed_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, gift_key)
);
CREATE INDEX IF NOT EXISTS idx_inbox_gifts_user ON inbox_gifts (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  actor_username TEXT,
  action TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS player_reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users (id),
  reported_user_id TEXT REFERENCES users (id),
  reported_username TEXT NOT NULL,
  reason TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reports_reporter ON player_reports (reporter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_target ON player_reports (reported_user_id, status);
