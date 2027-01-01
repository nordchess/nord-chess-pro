// End-to-end simulation of account settings + 2FA against the real Worker
// fetch handler with an in-memory fake D1. Run: node test/account.test.js
const assert = require("assert");
const fs = require("fs");

// --- fake D1: pattern-matches only the SQL the exercised routes issue ---
function makeDb() {
  const t = { users: [], sessions: [], pending_2fa: [], recovery_codes: [],
    login_attempts: [], pending_google: [] };
  const norm = (sql) => sql.replace(/\s+/g, " ").trim();
  function exec(sql, a) {
    sql = norm(sql);
    const one = (row) => ({ first: async () => row || null,
      all: async () => ({ results: row ? [row] : [] }), run: async () => ({}) });
    const rows = (rs) => ({ first: async () => rs[0] || null,
      all: async () => ({ results: rs }), run: async () => ({}) });
    let m;
    if ((m = sql.match(/^SELECT id FROM users WHERE (\w+) = \?/)))
      return one(t.users.find((u) => String(u[m[1]] || "").toLowerCase() === String(a[0]).toLowerCase()) && { id: t.users.find((u) => String(u[m[1]] || "").toLowerCase() === String(a[0]).toLowerCase()).id });
    if (sql.startsWith("INSERT INTO users")) {
      const cols = sql.match(/\(([^)]+)\)/)[1].split(",").map((c) => c.trim());
      const u = { avatar: null, bio: "", status: "", rating: 800, peak: 800, wins: 0,
        losses: 0, draws: 0, streak: 0, best_streak: 0, google_sub: null,
        totp_secret: null, totp_pending_secret: null, totp_enabled: 0 };
      cols.forEach((c, i) => { u[c] = a[i]; });
      t.users.push(u); return rows([]);
    }
    if (sql.startsWith("SELECT * FROM users WHERE id = ?"))
      return one(t.users.find((u) => u.id === a[0]));
    if (sql.startsWith("SELECT * FROM users WHERE email = ?"))
      return one(t.users.find((u) => (u.email || "").toLowerCase() === String(a[0]).toLowerCase()));
    if (sql.startsWith("SELECT * FROM users WHERE phone = ?"))
      return one(t.users.find((u) => u.phone === a[0]));
    if (sql.startsWith("INSERT INTO sessions (id,"))
      { t.sessions.push({ id: a[0], token_hash: a[1], user_id: a[2], expires_at: a[3],
        created_at: a[4], device_label: a[5], user_agent: a[6], last_active_at: a[7] }); return rows([]); }
    if (sql.startsWith("SELECT user_id, expires_at FROM sessions"))
      return one(t.sessions.find((s) => s.token_hash === a[0]));
    if (sql.startsWith("UPDATE users SET last_seen_at")) return rows([]);
    if (sql.startsWith("UPDATE sessions SET last_active_at")) return rows([]);
    if (sql.startsWith("SELECT COUNT(*) AS n FROM login_attempts"))
      return one({ n: t.login_attempts.filter((x) => x.rate_key === a[0] && x.attempted_at > a[1]).length });
    if (sql.startsWith("INSERT INTO login_attempts"))
      { t.login_attempts.push({ rate_key: a[0], attempted_at: a[1], success: a[2] }); return rows([]); }
    if (sql.startsWith("DELETE FROM login_attempts"))
      { t.login_attempts = t.login_attempts.filter((x) => x.rate_key !== a[0]); return rows([]); }
    if (sql.startsWith("INSERT INTO pending_2fa"))
      { t.pending_2fa.push({ token_hash: a[0], user_id: a[1], attempts: 0, expires_at: a[2], created_at: a[3] }); return rows([]); }
    if (sql.startsWith("SELECT * FROM pending_2fa"))
      return one(t.pending_2fa.find((x) => x.token_hash === a[0]));
    if (sql.startsWith("UPDATE pending_2fa SET attempts"))
      { const r = t.pending_2fa.find((x) => x.token_hash === a[0]); if (r) r.attempts++; return rows([]); }
    if (sql.startsWith("DELETE FROM pending_2fa WHERE token_hash"))
      { t.pending_2fa = t.pending_2fa.filter((x) => x.token_hash !== a[0]); return rows([]); }
    if (sql.startsWith("DELETE FROM pending_2fa WHERE user_id"))
      { t.pending_2fa = t.pending_2fa.filter((x) => x.user_id !== a[0]); return rows([]); }
    if (sql.startsWith("SELECT id FROM recovery_codes"))
      { const r = t.recovery_codes.find((x) => x.user_id === a[0] && x.code_hash === a[1] && !x.used_at);
        return one(r && { id: r.id }); }
    if (sql.startsWith("UPDATE recovery_codes SET used_at"))
      { const r = t.recovery_codes.find((x) => x.id === a[1]); if (r) r.used_at = a[0]; return rows([]); }
    if (sql.startsWith("INSERT INTO recovery_codes"))
      { t.recovery_codes.push({ id: a[0], user_id: a[1], code_hash: a[2], used_at: null, created_at: a[3] }); return rows([]); }
    if (sql.startsWith("DELETE FROM recovery_codes"))
      { t.recovery_codes = t.recovery_codes.filter((x) => x.user_id !== a[0]); return rows([]); }
    if (sql.startsWith("UPDATE users SET email = ?"))
      { const u = t.users.find((x) => x.id === a[3]); u.email = a[0]; u.phone = a[1]; return rows([]); }
    if (sql.startsWith("UPDATE users SET birthday = ?"))
      { const u = t.users.find((x) => x.id === a[2]); u.birthday = a[0]; return rows([]); }
    if (sql.startsWith("UPDATE users SET totp_pending_secret = ?"))
      { const u = t.users.find((x) => x.id === a[2]); u.totp_pending_secret = a[0]; return rows([]); }
    if (sql.includes("totp_secret = totp_pending_secret"))
      { const u = t.users.find((x) => x.id === a[1]);
        u.totp_secret = u.totp_pending_secret; u.totp_pending_secret = null; u.totp_enabled = 1; return rows([]); }
    if (sql.includes("totp_secret = NULL"))
      { const u = t.users.find((x) => x.id === a[1]);
        u.totp_secret = null; u.totp_pending_secret = null; u.totp_enabled = 0; return rows([]); }
    if (sql.startsWith("SELECT id, token_hash, device_label"))
      return rows(t.sessions.filter((s) => s.user_id === a[0] && s.expires_at > a[1]));
    if (sql.startsWith("SELECT token_hash FROM sessions"))
      return one(t.sessions.find((s) => s.user_id === a[0] && (s.id === a[1] || s.token_hash === a[2])));
    if (sql.startsWith("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?"))
      { t.sessions = t.sessions.filter((s) => !(s.user_id === a[0] && s.token_hash !== a[1])); return rows([]); }
    if (sql.startsWith("DELETE FROM sessions WHERE token_hash"))
      { t.sessions = t.sessions.filter((s) => s.token_hash !== a[0]); return rows([]); }
    throw new Error("fake D1: unhandled SQL: " + sql);
  }
  return {
    _tables: t,
    prepare(sql) {
      return { bind(...a) { return { ...exec(sql, a), _sql: sql, _args: a }; },
        ...exec(sql, []) };
    },
    async batch(stmts) { for (const s of stmts) await s.run(); return []; },
  };
}

(async () => {
  const src = fs.readFileSync(__dirname + "/../src/index.js", "utf8");
  // Extract totpCode to mint valid codes like an authenticator app would.
  const start = src.indexOf("// __TOTP_HELPERS_START__");
  const end = src.indexOf("// __TOTP_HELPERS_END__");
  const timingSafeEqual = (a, b) => a === b;
  eval(src.slice(start, end));

  const worker = (await import("file://" + __dirname + "/../src/index.js")).default;
  const db = makeDb();
  const env = { DB: db };
  const call = async (method, path, body, token, ua) => {
    const res = await worker.fetch(new Request("https://api.test" + path, {
      method,
      headers: { "Content-Type": "application/json", Origin: "https://nordchess.github.io",
        "User-Agent": ua || "Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537.36",
        ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }), env);
    return { status: res.status, data: await res.json() };
  };

  // Signup + second session (PC)
  let r = await call("POST", "/api/signup", { firstName: "Test", lastName: "User",
    username: "testuser1", email: "test@example.com", phone: "01712345678",
    birthday: "2000-01-15", password: "secret1" });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  const token1 = r.data.token;
  assert.strictEqual(r.data.user.twoFactorEnabled, false);
  r = await call("POST", "/api/login", { identifier: "test@example.com", password: "secret1" },
    null, "Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537.36");
  assert.ok(r.data.token); const token2 = r.data.token;

  // Contact info: wrong password rejected, duplicate rejected, good edit works
  r = await call("POST", "/api/account/contact",
    { email: "new@example.com", phone: "01812345678", currentPassword: "wrong" }, token1);
  assert.strictEqual(r.status, 401);
  r = await call("POST", "/api/signup", { firstName: "Other", lastName: "User",
    username: "otheruser", email: "other@example.com", phone: "01912345678",
    birthday: "2001-02-02", password: "secret2" });
  assert.strictEqual(r.status, 201);
  r = await call("POST", "/api/account/contact",
    { email: "other@example.com", phone: "01812345678", currentPassword: "secret1" }, token1);
  assert.strictEqual(r.status, 409);
  r = await call("POST", "/api/account/contact",
    { email: "new@example.com", phone: "+8801812345678", currentPassword: "secret1" }, token1);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.user.email, "new@example.com");
  assert.strictEqual(r.data.user.phone, "01812345678");

  // Birthday edit + invalid rejected
  r = await call("POST", "/api/account/birthday", { birthday: "1999-12-31" }, token1);
  assert.strictEqual(r.data.user.birthday, "1999-12-31");
  r = await call("POST", "/api/account/birthday", { birthday: "2999-01-01" }, token1);
  assert.strictEqual(r.status, 400);

  // 2FA setup + enable with real TOTP code
  r = await call("POST", "/api/account/2fa/setup", {}, token1);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.otpauthUrl, /^otpauth:\/\/totp\//);
  const secret = r.data.secret;
  r = await call("POST", "/api/account/2fa/enable", { code: "000000" }, token1);
  if (r.status === 200) throw new Error("000000 unexpectedly valid; rerun");
  assert.strictEqual(r.status, 401);
  r = await call("POST", "/api/account/2fa/enable", { code: await totpCode(secret) }, token1);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.recoveryCodes.length, 8);
  assert.strictEqual(r.data.user.twoFactorEnabled, true);
  const recovery = r.data.recoveryCodes[0];

  // Password login now challenges; wrong code, then TOTP code succeeds
  r = await call("POST", "/api/login", { identifier: "new@example.com", password: "secret1" });
  assert.strictEqual(r.data.needs2fa, true); assert.ok(!r.data.token);
  const pending = r.data.pendingToken;
  r = await call("POST", "/api/login/2fa", { pendingToken: pending, code: "999999" });
  if (r.status === 200) throw new Error("999999 unexpectedly valid; rerun");
  assert.strictEqual(r.status, 401);
  r = await call("POST", "/api/login/2fa", { pendingToken: pending, code: await totpCode(secret) });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data)); assert.ok(r.data.token);
  // Pending token is single-use
  r = await call("POST", "/api/login/2fa", { pendingToken: pending, code: await totpCode(secret) });
  assert.strictEqual(r.status, 401);

  // Recovery code works once, then is consumed
  r = await call("POST", "/api/login", { identifier: "01812345678", password: "secret1" });
  assert.strictEqual(r.data.needs2fa, true);
  r = await call("POST", "/api/login/2fa", { pendingToken: r.data.pendingToken, code: recovery });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  r = await call("POST", "/api/login", { identifier: "01812345678", password: "secret1" });
  r = await call("POST", "/api/login/2fa", { pendingToken: r.data.pendingToken, code: recovery });
  assert.strictEqual(r.status, 401, "recovery code must be single-use");

  // Sessions list + revoke other + revoke-all-others
  r = await call("GET", "/api/sessions", null, token1);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.sessions.length >= 3);
  const current = r.data.sessions.find((s) => s.current);
  assert.ok(current && /Android/.test(current.device), JSON.stringify(r.data.sessions));
  const pc = r.data.sessions.find((s) => /Windows/.test(s.device));
  assert.ok(pc, "PC session listed with device label");
  r = await call("POST", "/api/sessions/revoke", { id: current.id }, token1);
  assert.strictEqual(r.status, 400, "cannot revoke current session");
  r = await call("POST", "/api/sessions/revoke", { id: pc.id }, token1);
  assert.strictEqual(r.status, 200);
  r = await call("GET", "/api/me", null, token2);
  assert.strictEqual(r.status, 401, "revoked PC session no longer authenticates");
  r = await call("POST", "/api/sessions/revoke", { allOthers: true }, token1);
  assert.strictEqual(r.status, 200);
  r = await call("GET", "/api/sessions", null, token1);
  assert.strictEqual(r.data.sessions.length, 1);
  assert.strictEqual(r.data.sessions[0].current, true);

  // Disable 2FA needs password + code; then login is direct again
  r = await call("POST", "/api/account/2fa/disable",
    { currentPassword: "wrong", code: await totpCode(secret) }, token1);
  assert.strictEqual(r.status, 401);
  r = await call("POST", "/api/account/2fa/disable",
    { currentPassword: "secret1", code: await totpCode(secret) }, token1);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.user.twoFactorEnabled, false);
  r = await call("POST", "/api/login", { identifier: "new@example.com", password: "secret1" });
  assert.ok(r.data.token && !r.data.needs2fa);

  console.log("All account/2FA/sessions simulation tests passed.");
})().catch((e) => { console.error(e); process.exit(1); });
