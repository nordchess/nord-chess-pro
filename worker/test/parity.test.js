// Server-verified progression parity simulation against the real Worker
// fetch handler with an in-memory fake D1 (style of account.test.js):
// XP/coins game rewards, daily missions (verify + double-claim reject),
// puzzle rating/daily streak (reward once per day), shop buy
// (insufficient/owned/success), avatar frame, leaderboard xp/level, and
// pre-migration tolerance. Run: node test/parity.test.js
const assert = require("assert");

// --- fake D1: pattern-matches only the SQL the exercised routes issue ---
function makeDb() {
  const t = { users: [], sessions: [], games: [], mission_claims: [],
    puzzle_results: [], login_attempts: [] };
  const norm = (sql) => sql.replace(/\s+/g, " ").trim();
  function exec(sql, a) {
    sql = norm(sql);
    const one = (row) => ({ first: async () => row || null,
      all: async () => ({ results: row ? [row] : [] }),
      run: async () => ({ meta: { changes: 1 } }) });
    const rows = (rs, changes = 1) => ({ first: async () => rs[0] || null,
      all: async () => ({ results: rs }),
      run: async () => ({ meta: { changes } }) });
    let m;
    if ((m = sql.match(/^SELECT id FROM users WHERE (\w+) = \?/))) {
      const u = t.users.find((x) =>
        String(x[m[1]] || "").toLowerCase() === String(a[0]).toLowerCase());
      return one(u && { id: u.id });
    }
    if (sql.startsWith("INSERT INTO")) {
      const table = sql.match(/^INSERT INTO (\w+)/)[1];
      const cols = sql.match(/\(([^)]+)\)/)[1].split(",").map((c) => c.trim());
      const row = table === "users"
        ? { avatar: null, bio: "", status: "", rating: 800, peak: 800, wins: 0,
            losses: 0, draws: 0, streak: 0, best_streak: 0, google_sub: null,
            totp_secret: null, totp_pending_secret: null, totp_enabled: 0,
            xp: 0, coins: 100, puzzle_rating: 800, daily_streak: 0,
            last_daily: null, owned_items: "[]", avatar_frame: null }
        : {};
      cols.forEach((c, i) => { row[c] = a[i]; });
      if (table === "mission_claims" && t.mission_claims.some((x) =>
          x.user_id === row.user_id && x.mission_id === row.mission_id && x.day === row.day))
        throw new Error("UNIQUE constraint failed: mission_claims");
      t[table].push(row);
      return rows([]);
    }
    if (sql.startsWith("SELECT * FROM users WHERE id = ?"))
      return one(t.users.find((u) => u.id === a[0]));
    if (sql.startsWith("SELECT * FROM users WHERE username = ?"))
      return one(t.users.find((u) =>
        (u.username || "").toLowerCase() === String(a[0]).toLowerCase()));
    if (sql.startsWith("SELECT * FROM users ORDER BY rating DESC"))
      return rows([...t.users].sort((x, y) => y.rating - x.rating || y.wins - x.wins)
        .slice(0, a[0]));
    if (sql.startsWith("SELECT user_id, expires_at FROM sessions"))
      return one(t.sessions.find((s) => s.token_hash === a[0]));
    if (sql.startsWith("UPDATE users SET last_seen_at")) return rows([]);
    if (sql.startsWith("UPDATE sessions SET last_active_at")) return rows([]);
    if (sql.startsWith("SELECT result, mode FROM games"))
      return rows(t.games.filter((g) => g.user_id === a[0] &&
        String(g.created_at).slice(0, 10) === a[1])
        .map((g) => ({ result: g.result, mode: g.mode })));
    if (sql.startsWith("SELECT solved FROM puzzle_results"))
      return rows(t.puzzle_results.filter((p) => p.user_id === a[0] && p.day === a[1])
        .map((p) => ({ solved: p.solved })));
    if (sql.startsWith("SELECT mission_id FROM mission_claims"))
      return rows(t.mission_claims.filter((c) => c.user_id === a[0] && c.day === a[1])
        .map((c) => ({ mission_id: c.mission_id })));
    if (sql.startsWith("SELECT COUNT(*) AS n FROM friendships")) return one({ n: 0 });
    if (sql.startsWith("SELECT opponent, opponent_rating"))
      return rows(t.games.filter((g) => g.user_id === a[0]).slice(-10).reverse());
    if (sql.startsWith("UPDATE users SET rating = ?")) {
      const withXp = sql.includes("xp = xp + ?");
      const u = t.users.find((x) => x.id === a[a.length - 1]);
      [u.rating, u.peak, u.wins, u.losses, u.draws, u.streak, u.best_streak] = a;
      if (withXp) { u.xp += a[7]; u.coins += a[8]; }
      return rows([]);
    }
    if (sql.startsWith("UPDATE users SET xp = xp + ?")) {
      const u = t.users.find((x) => x.id === a[3]);
      u.xp += a[0]; u.coins += a[1];
      return rows([]);
    }
    if (sql.startsWith("UPDATE users SET puzzle_rating = ?")) {
      const u = t.users.find((x) => x.id === a[6]);
      u.puzzle_rating = a[0]; u.daily_streak = a[1]; u.last_daily = a[2];
      u.xp += a[3]; u.coins += a[4];
      return rows([]);
    }
    if (sql.startsWith("UPDATE users SET coins = coins - ?")) {
      const u = t.users.find((x) => x.id === a[3]);
      if (u.coins < a[4]) return rows([], 0);
      u.coins -= a[0]; u.owned_items = a[1];
      return rows([]);
    }
    if (sql.startsWith("UPDATE users SET avatar_frame = ?")) {
      const u = t.users.find((x) => x.id === a[2]);
      u.avatar_frame = a[0];
      return rows([]);
    }
    throw new Error("fake D1: unhandled SQL: " + sql);
  }
  return {
    _tables: t,
    prepare(sql) {
      let args = [], cached = null;
      const get = () => (cached ??= exec(sql, args));
      return {
        _sql: sql,
        bind(...a) { args = a; return this; },
        async first() { return get().first(); },
        async all() { return get().all(); },
        async run() { return get().run(); },
      };
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}

(async () => {
  const worker = (await import("file://" + __dirname + "/../src/index.js")).default;
  const db = makeDb();
  const env = { DB: db };
  const call = async (method, path, body, token) => {
    const res = await worker.fetch(new Request("https://api.test" + path, {
      method,
      headers: { "Content-Type": "application/json", Origin: "https://nordchess.github.io",
        ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }), env);
    return { status: res.status, data: await res.json() };
  };
  const mission = (data, id) => data.missions.find((x) => x.id === id);

  // Signup: progression defaults in payload
  let r = await call("POST", "/api/signup", { firstName: "Parity", lastName: "User",
    username: "parityuser", email: "parity@example.com", phone: "01712345679",
    birthday: "2000-01-15", password: "secret1" });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  const token = r.data.token;
  assert.deepStrictEqual(
    [r.data.user.xp, r.data.user.coins, r.data.user.level, r.data.user.puzzleRating,
     r.data.user.dailyStreak, r.data.user.ownedItems, r.data.user.avatarFrame],
    [0, 100, 1, 800, 0, [], null]);
  const me = async () => (await call("GET", "/api/me", null, token)).data.user;

  // Missions start empty; claiming incomplete/unknown is rejected
  r = await call("GET", "/api/missions", null, token);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual(r.data.missions.map((x) => x.id),
    ["play1", "winbot", "play3", "puzzle"]);
  assert.ok(r.data.missions.every((x) => x.progress === 0 && !x.completed && !x.claimable));
  r = await call("POST", "/api/missions/claim", { missionId: "play1" }, token);
  assert.strictEqual(r.status, 400, "incomplete mission cannot be claimed");
  r = await call("POST", "/api/missions/claim", { missionId: "nope" }, token);
  assert.strictEqual(r.status, 404);

  // Shop/frame guards before earning anything
  r = await call("POST", "/api/shop/buy", { itemId: "diamond-frame" }, token);
  assert.strictEqual(r.status, 400, "insufficient coins");
  r = await call("POST", "/api/shop/buy", { itemId: "nope" }, token);
  assert.strictEqual(r.status, 404);
  r = await call("POST", "/api/profile/frame", { frame: "platinum-frame" }, token);
  assert.strictEqual(r.status, 403, "frame not owned");
  r = await call("GET", "/api/shop", null, token);
  assert.strictEqual(r.data.shop.length, 13);
  assert.strictEqual(r.data.shop.find((i) => i.id === "royal-amethyst").price, 350);

  // Bot win: rating logic unchanged + server rewards 30xp/20c
  r = await call("POST", "/api/games", { opponent: "Bot", opponentRating: 800,
    result: "win", mode: "bot" }, token);
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  assert.deepStrictEqual(r.data.rewards, { xp: 30, coins: 20 });
  assert.strictEqual(r.data.ratingChange, 16);
  assert.strictEqual(r.data.user.xp, 30);
  assert.strictEqual(r.data.user.coins, 120);

  // Mission progress from games table; claim play1 once only
  r = await call("GET", "/api/missions", null, token);
  assert.strictEqual(mission(r.data, "play1").claimable, true);
  assert.strictEqual(mission(r.data, "winbot").completed, true);
  assert.strictEqual(mission(r.data, "play3").progress, 1);
  assert.strictEqual(mission(r.data, "puzzle").progress, 0);
  r = await call("POST", "/api/missions/claim", { missionId: "play1" }, token);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual(r.data.rewards, { xp: 20, coins: 0 });
  assert.strictEqual(r.data.user.xp, 50);
  assert.strictEqual(mission(r.data, "play1").claimed, true);
  r = await call("POST", "/api/missions/claim", { missionId: "play1" }, token);
  assert.strictEqual(r.status, 409, "double claim rejected");
  assert.strictEqual((await me()).xp, 50, "double claim awards nothing");

  // Local game: no rewards, no W/L, no mission progress
  const winsBefore = (await me()).wins;
  r = await call("POST", "/api/games", { opponent: "Friend", result: "win", mode: "local" }, token);
  assert.deepStrictEqual(r.data.rewards, { xp: 0, coins: 0 });
  assert.strictEqual(r.data.user.wins, winsBefore);
  r = await call("GET", "/api/missions", null, token);
  assert.strictEqual(mission(r.data, "play3").progress, 1, "local game not counted");

  // Draw/loss rewards; third counted game completes play3 (alias accepted)
  r = await call("POST", "/api/games", { opponent: "Bot", opponentRating: 800,
    result: "draw", mode: "bot" }, token);
  assert.deepStrictEqual(r.data.rewards, { xp: 15, coins: 10 });
  r = await call("POST", "/api/games", { opponent: "Bot", opponentRating: 800,
    result: "loss", mode: "online" }, token);
  assert.deepStrictEqual(r.data.rewards, { xp: 10, coins: 5 });
  let before = await me();
  r = await call("POST", "/api/missions/claim", { missionId: "play_3" }, token);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.missionId, "play3");
  assert.strictEqual(r.data.user.xp, before.xp + 40);
  before = await me();
  r = await call("POST", "/api/missions/claim", { missionId: "winbot" }, token);
  assert.deepStrictEqual(r.data.rewards, { xp: 30, coins: 20 });
  assert.strictEqual(r.data.user.coins, before.coins + 20);

  // Shop buy success / already-owned / insufficient
  before = await me();
  r = await call("POST", "/api/shop/buy", { itemId: "cobalt" }, token);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.user.coins, before.coins - 120);
  assert.deepStrictEqual(r.data.user.ownedItems, ["cobalt"]);
  r = await call("POST", "/api/shop/buy", { itemId: "cobalt" }, token);
  assert.strictEqual(r.status, 409, "already owned");
  r = await call("POST", "/api/shop/buy", { itemId: "neon-night" }, token);
  assert.strictEqual(r.status, 400, "insufficient after purchase");

  // Puzzle mission not claimable before solving; daily solve + streak,
  // reward once per day, puzzle rating +12/-8
  r = await call("POST", "/api/missions/claim", { missionId: "puzzle" }, token);
  assert.strictEqual(r.status, 400);
  before = await me();
  r = await call("POST", "/api/puzzles/result",
    { puzzleId: "daily-1", solved: true, daily: true }, token);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual(r.data.rewards, { xp: 40, coins: 15 });
  assert.strictEqual(r.data.dailyStreak, 1);
  assert.strictEqual(r.data.puzzleRating, before.puzzleRating + 12);
  assert.strictEqual(r.data.user.xp, before.xp + 40);
  before = await me();
  r = await call("POST", "/api/puzzles/result",
    { puzzleId: "daily-1", solved: true, daily: true }, token);
  assert.deepStrictEqual(r.data.rewards, { xp: 0, coins: 0 }, "daily reward once per day");
  assert.strictEqual(r.data.dailyStreak, 1);
  assert.strictEqual(r.data.user.xp, before.xp);
  r = await call("POST", "/api/puzzles/result",
    { puzzleId: "p-2", solved: false, daily: true }, token);
  assert.strictEqual(r.data.puzzleRating, before.puzzleRating + 12 - 8);
  assert.strictEqual(r.data.dailyStreak, 1, "failed daily keeps streak");
  r = await call("POST", "/api/puzzles/result", { solved: true }, token);
  assert.strictEqual(r.status, 400, "puzzleId required");

  // Puzzle mission now claimable from puzzle_results, once only
  before = await me();
  r = await call("POST", "/api/missions/claim", { missionId: "puzzle" }, token);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.user.xp, before.xp + 40);
  r = await call("POST", "/api/missions/claim", { missionId: "puzzle" }, token);
  assert.strictEqual(r.status, 409);

  // Streak continuation (yesterday) and reset (gap), via stored row
  const stored = db._tables.users[0];
  const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  stored.last_daily = yesterday; stored.daily_streak = 3;
  before = await me();
  r = await call("POST", "/api/puzzles/result",
    { puzzleId: "daily-2", solved: true, daily: true }, token);
  assert.strictEqual(r.data.dailyStreak, 4, "yesterday -> streak + 1");
  assert.deepStrictEqual(r.data.rewards, { xp: 40, coins: 15 });
  stored.last_daily = "2020-01-01"; stored.daily_streak = 9;
  r = await call("POST", "/api/puzzles/result",
    { puzzleId: "daily-3", solved: true, daily: true }, token);
  assert.strictEqual(r.data.dailyStreak, 1, "gap -> streak resets to 1");

  // Puzzle rating bounds
  stored.puzzle_rating = 2995;
  r = await call("POST", "/api/puzzles/result", { puzzleId: "p-3", solved: true }, token);
  assert.strictEqual(r.data.puzzleRating, 3000);
  stored.puzzle_rating = 105;
  r = await call("POST", "/api/puzzles/result", { puzzleId: "p-4", solved: false }, token);
  assert.strictEqual(r.data.puzzleRating, 100);

  // Earn enough for a frame, buy it, equip / clear / re-equip
  for (let i = 0; i < 10 && (await me()).coins < 150; i++) {
    r = await call("POST", "/api/games", { opponent: "Bot", opponentRating: 800,
      result: "win", mode: "bot" }, token);
    assert.strictEqual(r.status, 201);
  }
  assert.ok((await me()).coins >= 150);
  r = await call("POST", "/api/shop/buy", { itemId: "cobalt-frame" }, token);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.user.ownedItems.includes("cobalt-frame"));
  r = await call("POST", "/api/profile/frame", { frame: "cobalt" }, token);
  assert.strictEqual(r.status, 404, "piece style is not a frame");
  r = await call("POST", "/api/profile/frame", { frame: "cobalt-frame" }, token);
  assert.strictEqual(r.data.user.avatarFrame, "cobalt-frame");
  r = await call("POST", "/api/profile/frame", { frame: null }, token);
  assert.strictEqual(r.data.user.avatarFrame, null);
  r = await call("POST", "/api/profile/frame", { frame: "cobalt-frame" }, token);
  assert.strictEqual(r.data.user.avatarFrame, "cobalt-frame");

  // Level formula + leaderboard/public profile carry xp/level/owned/frame
  const finalMe = await me();
  assert.strictEqual(finalMe.level, Math.floor(finalMe.xp / 300) + 1);
  assert.ok(finalMe.level >= 2, "xp earned in test crosses a level");
  r = await call("GET", "/api/leaderboard");
  assert.strictEqual(r.data.leaderboard[0].xp, finalMe.xp);
  assert.strictEqual(r.data.leaderboard[0].level, finalMe.level);
  r = await call("GET", "/api/profile/parityuser");
  assert.strictEqual(r.data.profile.xp, finalMe.xp);
  assert.strictEqual(r.data.profile.avatarFrame, "cobalt-frame");
  assert.ok(r.data.profile.ownedItems.includes("cobalt"));

  // Pre-migration tolerance: columns absent -> payload defaults, login/me
  // and game recording still work, new write endpoints return 503.
  for (const col of ["xp", "coins", "puzzle_rating", "daily_streak",
                     "last_daily", "owned_items", "avatar_frame"])
    delete stored[col];
  r = await call("GET", "/api/me", null, token);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual(
    [r.data.user.xp, r.data.user.coins, r.data.user.level,
     r.data.user.puzzleRating, r.data.user.ownedItems, r.data.user.avatarFrame],
    [0, 100, 1, 800, [], null]);
  r = await call("POST", "/api/games", { opponent: "Bot", opponentRating: 800,
    result: "win", mode: "bot" }, token);
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  assert.deepStrictEqual(r.data.rewards, { xp: 0, coins: 0 });
  r = await call("GET", "/api/missions", null, token);
  assert.strictEqual(r.status, 200);
  r = await call("POST", "/api/missions/claim", { missionId: "play1" }, token);
  assert.strictEqual(r.status, 503);
  r = await call("POST", "/api/shop/buy", { itemId: "cobalt" }, token);
  assert.strictEqual(r.status, 503);
  r = await call("POST", "/api/puzzles/result",
    { puzzleId: "daily-x", solved: true, daily: true }, token);
  assert.strictEqual(r.status, 503);

  console.log("All progression parity simulation tests passed.");
})().catch((e) => { console.error(e); process.exit(1); });
