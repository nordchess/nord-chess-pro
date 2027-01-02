// Nord Chess Pro API — Cloudflare Worker + D1 (free tier)
// Accounts, Google login, friends, public profiles, rating, leaderboard,
// plus server-verified XP/coins, daily missions, puzzles and shop.
// No secrets in code: the Google Client ID below is a public identifier.

const GOOGLE_CLIENT_ID =
  "572725445265-3m46dsgidauork8viknsdkbr9o30sp89.apps.googleusercontent.com";
const ALLOWED_ORIGINS = new Set([
  "https://nordchess.github.io",
  "http://localhost:8000",
  "http://localhost:3000",
  "http://127.0.0.1:8000",
]);
const SESSION_DAYS = 30;
const PENDING_GOOGLE_MINUTES = 15;
const PBKDF2_ITERATIONS = 100000;
const LOGIN_MAX_ATTEMPTS = 10; // per identifier+IP per 15 minutes
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const PENDING_2FA_MINUTES = 10;
const PENDING_2FA_MAX_ATTEMPTS = 5;

// ------------------------------------------------------- progression/shop
// Server is the source of truth for XP, coins, missions and owned items;
// the client only displays what these payloads/endpoints return.
const XP_PER_LEVEL = 300;
const GAME_REWARDS = { // bot + online games (not local/dual); no daily cap
  win: { xp: 30, coins: 20 },
  draw: { xp: 15, coins: 10 },
  loss: { xp: 10, coins: 5 },
};
const DAILY_PUZZLE_REWARD = { xp: 40, coins: 25 }; // first daily solve
const MISSIONS = [
  { id: "play1", title: "Play 1 Game", description: "Play 1 game today",
    target: 1, xp: 20, coins: 0 },
  { id: "winbot", title: "Win vs a Bot", description: "Win a game against a bot today",
    target: 1, xp: 30, coins: 20 },
  { id: "play3", title: "Play 3 Games", description: "Play 3 games today",
    target: 3, xp: 40, coins: 0 },
  { id: "puzzle", title: "Solve Daily Quest", description: "Solve a puzzle today",
    target: 1, xp: 40, coins: 0 },
];
// Accept a few spellings from older clients; canonical ids are above.
const MISSION_ALIASES = {
  play_1: "play1", play1game: "play1",
  win_bot: "winbot", win_vs_bot: "winbot",
  play_3: "play3", play3games: "play3",
  daily_puzzle: "puzzle", daily_quest: "puzzle", solve_puzzle: "puzzle",
};
const SHOP_CATALOG = [
  // board themes
  { id: "platinum-ice", name: "Platinum Ice", type: "board", price: 150 },
  { id: "marble-palace", name: "Marble Palace", type: "board", price: 250 },
  { id: "neon-night", name: "Neon Night", type: "board", price: 300 },
  { id: "emerald-pro", name: "Emerald Pro", type: "board", price: 200 },
  { id: "walnut-wood", name: "Walnut Wood", type: "board", price: 200 },
  { id: "royal-amethyst", name: "Royal Amethyst", type: "board", price: 350 },
  { id: "crimson-steel", name: "Crimson Steel", type: "board", price: 250 },
  { id: "aurora-frost", name: "Aurora Frost", type: "board", price: 280 },
  { id: "obsidian-mist", name: "Obsidian Mist", type: "board", price: 320 },
  { id: "violet-arena", name: "Violet Arena", type: "board", price: 400 },
  // piece styles
  { id: "cobalt", name: "Cobalt", type: "pieces", price: 120 },
  { id: "neon", name: "Neon", type: "pieces", price: 220 },
  { id: "outline", name: "Outline", type: "pieces", price: 180 },
  { id: "silver-frost", name: "Silver Frost", type: "pieces", price: 300 },
  // collectible characters (avatar cosmetics)
  { id: "char-valentina", name: "Valentina", type: "character", price: 100 },
  { id: "char-freya", name: "Freya", type: "character", price: 200 },
  { id: "char-aria", name: "Aria", type: "character", price: 350 },
  { id: "char-viktor", name: "Viktor", type: "character", price: 600 },
  { id: "char-rex", name: "Rex", type: "character", price: 1000 },
  // avatar frames
  { id: "platinum-frame", name: "Platinum Frame", type: "frame", price: 200 },
  { id: "cobalt-frame", name: "Cobalt Frame", type: "frame", price: 150 },
  { id: "diamond-frame", name: "Diamond Frame", type: "frame", price: 400 },
  { id: "violet-frame", name: "Violet Frame", type: "frame", price: 250 },
  { id: "mythic-frame", name: "Mythic Frame", type: "frame", price: 600 },
];
const SHOP_BY_ID = Object.fromEntries(SHOP_CATALOG.map((i) => [i.id, i]));

function levelForXp(xp) {
  return Math.floor(Math.max(0, xp || 0) / XP_PER_LEVEL) + 1;
}
function parseOwnedItems(raw) {
  if (Array.isArray(raw)) return raw.filter((x) => typeof x === "string");
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
// Progression columns exist only after migrations-parity.sql. A row from
// SELECT * on a pre-migration DB simply lacks those keys; payloads then
// fall back to defaults (so login/me never break) and the new write
// endpoints answer 503 until the migration is applied.
function parityReady(row) {
  return !!row && "xp" in row && "coins" in row && "owned_items" in row;
}
function todayStr(now = new Date()) {
  return now.toISOString().slice(0, 10); // UTC day, matches created_at prefix
}
function yesterdayStr(now = new Date()) {
  return new Date(now.getTime() - 864e5).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- helpers

function normalizePhone(raw) {
  if (!raw) return null;
  let p = String(raw).replace(/[\s\-()]/g, "");
  if (p.startsWith("+880")) p = "0" + p.slice(4);
  else if (p.startsWith("880")) p = "0" + p.slice(3);
  else if (p.startsWith("+")) p = p.slice(1);
  return p;
}

function eloChange(rating, opponentRating, score) {
  // score: 1 win, 0.5 draw, 0 loss. K = 32.
  const expected = 1 / (1 + Math.pow(10, (opponentRating - rating) / 400));
  return Math.round(32 * (score - expected));
}

function validUsername(u) {
  return typeof u === "string" && /^[A-Za-z0-9_]{3,20}$/.test(u);
}
function validEmail(e) {
  return typeof e === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254;
}
function validPhone(p) {
  return typeof p === "string" && /^01[3-9]\d{8}$/.test(p);
}
function cleanStr(v, max) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}
function nowIso() {
  return new Date().toISOString();
}
function uid() {
  return crypto.randomUUID();
}
function randomToken() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function hashPassword(password, saltHex) {
  const salt = saltHex
    ? Uint8Array.from(saltHex.match(/../g).map((h) => parseInt(h, 16)))
    : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS }, key, 256);
  const hex = (a) => [...a].map((x) => x.toString(16).padStart(2, "0")).join("");
  return { hash: hex(new Uint8Array(bits)), salt: hex(salt) };
}
function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------------------------------------------------------------- totp
// __TOTP_HELPERS_START__
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Encode(bytes) {
  let bits = 0, value = 0, out = "";
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const clean = String(str || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, value = 0; const out = [];
  for (const ch of clean) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}
async function hotpCode(secretBytes, counter) {
  const msg = new Uint8Array(8);
  let c = BigInt(counter);
  for (let i = 7; i >= 0; i--) { msg[i] = Number(c & 255n); c >>= 8n; }
  const key = await crypto.subtle.importKey(
    "raw", secretBytes, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const offset = sig[sig.length - 1] & 0x0f;
  const binary = ((sig[offset] & 0x7f) << 24) | (sig[offset + 1] << 16) |
    (sig[offset + 2] << 8) | sig[offset + 3];
  return String(binary % 1000000).padStart(6, "0");
}
async function totpCode(secretBase32, nowMs = Date.now()) {
  return hotpCode(base32Decode(secretBase32), Math.floor(nowMs / 30000));
}
async function verifyTotp(secretBase32, code, nowMs = Date.now()) {
  const clean = String(code || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(clean) || !secretBase32) return false;
  const counter = Math.floor(nowMs / 30000);
  for (const step of [-1, 0, 1]) {
    if (timingSafeEqual(await hotpCode(base32Decode(secretBase32), counter + step), clean))
      return true;
  }
  return false;
}
function generateTotpSecret() {
  return base32Encode(crypto.getRandomValues(new Uint8Array(20)));
}
function generateRecoveryCodes(count = 8) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    const raw = base32Encode(crypto.getRandomValues(new Uint8Array(8))).slice(0, 12);
    codes.push(raw.slice(0, 4) + "-" + raw.slice(4, 8) + "-" + raw.slice(8, 12));
  }
  return codes;
}
function normalizeRecoveryCode(code) {
  return String(code || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
}
// __TOTP_HELPERS_END__

function deviceLabel(request) {
  const ua = request.headers.get("User-Agent") || "";
  const browser = /Edg\//.test(ua) ? "Edge"
    : /OPR\//.test(ua) ? "Opera"
    : /Firefox\//.test(ua) ? "Firefox"
    : /Chrome\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari" : "Browser";
  const device = /Android/i.test(ua) ? "Android"
    : /iPhone|iPad|iPod/i.test(ua) ? "iPhone/iPad"
    : /Windows/i.test(ua) ? "Windows PC"
    : /Macintosh|Mac OS/i.test(ua) ? "Mac"
    : /Linux/i.test(ua) ? "Linux" : "Device";
  return browser + " on " + device;
}

// ---------------------------------------------------------------- http

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  const headers = {
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (ALLOWED_ORIGINS.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}
function json(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(request) },
  });
}
function err(request, message, status = 400) {
  return json(request, { error: message }, status);
}
async function readBody(request) {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? body : {};
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------- users

function publicUser(row) {
  if (!row) return null;
  const games = row.wins + row.losses + row.draws;
  // Progression fields default on a pre-migration row (columns absent).
  const xp = Number.isFinite(row.xp) ? row.xp : 0;
  return {
    id: row.id,
    displayName: row.display_name,
    username: row.username,
    avatar: row.avatar || null,
    rating: row.rating,
    peak: row.peak,
    wins: row.wins,
    losses: row.losses,
    draws: row.draws,
    games,
    winRate: games ? Math.round((row.wins / games) * 100) : 0,
    streak: row.streak,
    bestStreak: row.best_streak,
    xp,
    coins: Number.isFinite(row.coins) ? row.coins : 100,
    level: levelForXp(xp),
    levelXp: Math.max(0, xp) % XP_PER_LEVEL,
    xpForNextLevel: XP_PER_LEVEL,
    puzzleRating: Number.isFinite(row.puzzle_rating) ? row.puzzle_rating : 800,
    dailyStreak: Number.isFinite(row.daily_streak) ? row.daily_streak : 0,
    ownedItems: parseOwnedItems(row.owned_items),
    avatarFrame: row.avatar_frame || null,
    bio: row.bio || "",
    status: row.status || "",
    joined: row.created_at,
    online: row.last_seen_at
      ? Date.now() - new Date(row.last_seen_at).getTime() < 2 * 60 * 1000
      : false,
  };
}
function privateUser(row) {
  return {
    ...publicUser(row),
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    phone: row.phone,
    birthday: row.birthday,
    hasPassword: !!row.password_hash,
    googleLinked: !!row.google_sub,
    googlePicture: row.google_picture ||
      (row.avatar && /^https?:\/\//.test(row.avatar) ? row.avatar : null),
    twoFactorEnabled: !!row.totp_enabled,
    lastDaily: row.last_daily || null,
  };
}
async function getUserById(db, id) {
  return db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
}
async function createSession(db, userId, request) {
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  const tokenHash = await sha256Hex(token);
  try {
    await db.prepare(
      `INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at,
         device_label, user_agent, last_active_at) VALUES (?,?,?,?,?,?,?,?)`
    ).bind(uid(), tokenHash, userId, expires, nowIso(),
      request ? deviceLabel(request) : "Browser",
      request ? cleanStr(request.headers.get("User-Agent") || "", 300) : "",
      nowIso()).run();
  } catch {
    // Pre-migration database: sessions table has no device columns yet.
    await db.prepare(
      "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?,?,?,?)"
    ).bind(tokenHash, userId, expires, nowIso()).run();
  }
  return token;
}
function bearerToken(request) {
  const header = request.headers.get("Authorization") || "";
  return header.startsWith("Bearer ") ? header.slice(7) : "";
}
async function authUser(request, db) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return null;
  const session = await db.prepare(
    "SELECT user_id, expires_at FROM sessions WHERE token_hash = ?"
  ).bind(await sha256Hex(token)).first();
  if (!session || new Date(session.expires_at).getTime() < Date.now()) return null;
  const user = await getUserById(db, session.user_id);
  if (user) {
    // Presence heartbeat (fire and forget).
    db.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?")
      .bind(nowIso(), user.id).run().catch(() => {});
    db.prepare("UPDATE sessions SET last_active_at = ? WHERE token_hash = ?")
      .bind(nowIso(), await sha256Hex(token)).run().catch(() => {});
  }
  return user;
}
async function checkUnique(db, { username, email, phone }, excludeId) {
  const checks = [
    ["username", username, "Username is already taken"],
    ["email", email, "Email is already registered"],
    ["phone", phone, "Phone number is already registered"],
  ];
  for (const [col, val, msg] of checks) {
    if (!val) continue;
    const row = await db.prepare(
      `SELECT id FROM users WHERE ${col} = ? COLLATE NOCASE`
    ).bind(val).first();
    if (row && row.id !== excludeId) return msg;
  }
  return null;
}

// ---------------------------------------------------------------- google

let jwksCache = { keys: null, fetchedAt: 0 };
async function googleKeys() {
  if (jwksCache.keys && Date.now() - jwksCache.fetchedAt < 3600e3) return jwksCache.keys;
  const res = await fetch("https://www.googleapis.com/oauth2/v3/certs");
  if (!res.ok) throw new Error("certs_fetch_failed");
  const data = await res.json();
  jwksCache = { keys: data.keys || [], fetchedAt: Date.now() };
  return jwksCache.keys;
}
function b64urlToBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
async function verifyGoogleIdToken(idToken) {
  const parts = String(idToken || "").split(".");
  if (parts.length !== 3) throw new Error("bad_token");
  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  if (header.alg !== "RS256") throw new Error("bad_alg");
  const jwk = (await googleKeys()).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("unknown_kid");
  const key = await crypto.subtle.importKey(
    "jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", key, b64urlToBytes(parts[2]),
    new TextEncoder().encode(parts[0] + "." + parts[1]));
  if (!ok) throw new Error("bad_signature");
  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== GOOGLE_CLIENT_ID) throw new Error("bad_aud");
  if (!["accounts.google.com", "https://accounts.google.com"].includes(payload.iss))
    throw new Error("bad_iss");
  if (!payload.exp || payload.exp < now) throw new Error("expired");
  if (payload.email_verified !== true && payload.email_verified !== "true")
    throw new Error("email_unverified");
  if (!payload.sub || !payload.email) throw new Error("missing_claims");
  return payload;
}

// ---------------------------------------------------------------- 2fa flow

async function startTwoFactorChallenge(request, db, user) {
  const pendingToken = randomToken();
  const expires = new Date(Date.now() + PENDING_2FA_MINUTES * 60e3).toISOString();
  await db.prepare(
    `INSERT INTO pending_2fa (token_hash, user_id, attempts, expires_at, created_at)
     VALUES (?,?,0,?,?)`
  ).bind(await sha256Hex(pendingToken), user.id, expires, nowIso()).run();
  return json(request, { needs2fa: true, pendingToken });
}

// Returns true if code is a valid TOTP or an unused recovery code (consumed).
async function verifySecondFactor(db, user, code) {
  const clean = String(code || "").trim();
  if (/^\d{6}$/.test(clean.replace(/\s/g, "")))
    return verifyTotp(user.totp_secret, clean);
  const normalized = normalizeRecoveryCode(clean);
  if (normalized.length < 8) return false;
  const hash = await sha256Hex(normalized);
  const row = await db.prepare(
    "SELECT id FROM recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL"
  ).bind(user.id, hash).first();
  if (!row) return false;
  await db.prepare("UPDATE recovery_codes SET used_at = ? WHERE id = ?")
    .bind(nowIso(), row.id).run();
  return true;
}

async function handleLogin2fa(request, db) {
  const b = await readBody(request);
  const pending = await db.prepare(
    "SELECT * FROM pending_2fa WHERE token_hash = ?"
  ).bind(await sha256Hex(String(b.pendingToken || ""))).first();
  if (!pending || new Date(pending.expires_at).getTime() < Date.now())
    return err(request, "Verification expired. Please log in again.", 401);
  if (pending.attempts >= PENDING_2FA_MAX_ATTEMPTS) {
    await db.prepare("DELETE FROM pending_2fa WHERE token_hash = ?")
      .bind(pending.token_hash).run();
    return err(request, "Too many incorrect codes. Please log in again.", 429);
  }
  const user = await getUserById(db, pending.user_id);
  if (!user || !user.totp_enabled) {
    await db.prepare("DELETE FROM pending_2fa WHERE token_hash = ?")
      .bind(pending.token_hash).run();
    return err(request, "Verification expired. Please log in again.", 401);
  }
  const ok = await verifySecondFactor(db, user, b.code);
  if (!ok) {
    await db.prepare("UPDATE pending_2fa SET attempts = attempts + 1 WHERE token_hash = ?")
      .bind(pending.token_hash).run();
    return err(request, "Incorrect code. Check your authenticator app and try again.", 401);
  }
  await db.prepare("DELETE FROM pending_2fa WHERE token_hash = ?")
    .bind(pending.token_hash).run();
  return json(request, {
    token: await createSession(db, user.id, request),
    user: privateUser(user),
  });
}

async function verifyCurrentPassword(user, password) {
  if (!user.password_hash) return true; // Google-only account: no password set
  if (!password) return false;
  const { hash } = await hashPassword(password, user.password_salt);
  return timingSafeEqual(hash, user.password_hash);
}

// ---------------------------------------------------------------- routes

async function handleSignup(request, db) {
  const b = await readBody(request);
  const firstName = cleanStr(b.firstName, 50);
  const lastName = cleanStr(b.lastName, 50);
  const username = cleanStr(b.username, 20);
  const email = cleanStr(b.email, 254).toLowerCase();
  const phone = normalizePhone(b.phone);
  const birthday = cleanStr(b.birthday, 10) || null;
  const password = typeof b.password === "string" ? b.password : "";
  if (!firstName) return err(request, "First name is required");
  if (!validUsername(username))
    return err(request, "Username must be 3-20 letters, numbers or underscores");
  if (!validEmail(email)) return err(request, "A valid email is required");
  if (!validPhone(phone)) return err(request, "A valid Bangladeshi phone number is required");
  if (birthday && !/^\d{4}-\d{2}-\d{2}$/.test(birthday))
    return err(request, "Birthday must be YYYY-MM-DD");
  if (password.length < 6) return err(request, "Password must be at least 6 characters");
  const dup = await checkUnique(db, { username, email, phone });
  if (dup) return err(request, dup, 409);
  const { hash, salt } = await hashPassword(password);
  const id = uid();
  const displayName = [firstName, lastName].filter(Boolean).join(" ");
  await db.prepare(
    `INSERT INTO users (id, first_name, last_name, display_name, username, email, phone,
       birthday, password_hash, password_salt, created_at, updated_at, last_seen_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(id, firstName, lastName, displayName, username, email, phone, birthday,
    hash, salt, nowIso(), nowIso(), nowIso()).run();
  const user = await getUserById(db, id);
  return json(request, { token: await createSession(db, id, request), user: privateUser(user) }, 201);
}

async function handleLogin(request, db) {
  const b = await readBody(request);
  const identifierRaw = cleanStr(b.identifier, 254);
  const password = typeof b.password === "string" ? b.password : "";
  if (!identifierRaw || !password) return err(request, "Email/phone and password are required");
  const isEmail = identifierRaw.includes("@");
  const identifier = isEmail ? identifierRaw.toLowerCase() : normalizePhone(identifierRaw);
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const rateKey = identifier + "|" + ip;
  const since = new Date(Date.now() - LOGIN_WINDOW_MS).toISOString();
  const attempts = await db.prepare(
    "SELECT COUNT(*) AS n FROM login_attempts WHERE rate_key = ? AND attempted_at > ?"
  ).bind(rateKey, since).first();
  if (attempts && attempts.n >= LOGIN_MAX_ATTEMPTS)
    return err(request, "Too many login attempts. Try again in 15 minutes.", 429);
  const user = isEmail
    ? await db.prepare("SELECT * FROM users WHERE email = ? COLLATE NOCASE").bind(identifier).first()
    : await db.prepare("SELECT * FROM users WHERE phone = ?").bind(identifier).first();
  let ok = false;
  if (user && user.password_hash) {
    const { hash } = await hashPassword(password, user.password_salt);
    ok = timingSafeEqual(hash, user.password_hash);
  }
  await db.prepare(
    "INSERT INTO login_attempts (rate_key, attempted_at, success) VALUES (?,?,?)"
  ).bind(rateKey, nowIso(), ok ? 1 : 0).run();
  if (!ok) return err(request, "Invalid email/phone or password", 401);
  await db.prepare("DELETE FROM login_attempts WHERE rate_key = ?").bind(rateKey).run();
  if (user.totp_enabled) return startTwoFactorChallenge(request, db, user);
  return json(request, {
    token: await createSession(db, user.id, request),
    user: privateUser(user),
  });
}

async function handleGoogle(request, db) {
  const b = await readBody(request);
  let payload;
  try {
    payload = await verifyGoogleIdToken(b.idToken);
  } catch {
    return err(request, "Google could not verify that sign-in", 401);
  }
  const email = String(payload.email).toLowerCase();
  let user = await db.prepare("SELECT * FROM users WHERE google_sub = ?")
    .bind(payload.sub).first();
  if (!user) {
    user = await db.prepare("SELECT * FROM users WHERE email = ? COLLATE NOCASE")
      .bind(email).first();
  }
  if (user) {
    // Link Google identity + refresh photo avatar unless a demo avatar was
    // manually chosen (demo ids are stored without "http"; photos are URLs).
    const keepAvatar = user.avatar && !user.avatar.startsWith("http");
    const nextAvatar = keepAvatar ? user.avatar : (payload.picture || user.avatar);
    try {
      await db.prepare(
        "UPDATE users SET google_sub = ?, google_picture = ?, avatar = ?, updated_at = ? WHERE id = ?"
      ).bind(payload.sub, payload.picture || user.google_picture || null,
        nextAvatar, nowIso(), user.id).run();
    } catch {
      // Pre-migration database: no google_picture column yet.
      await db.prepare(
        "UPDATE users SET google_sub = ?, avatar = ?, updated_at = ? WHERE id = ?"
      ).bind(payload.sub, nextAvatar, nowIso(), user.id).run();
    }
    user = await getUserById(db, user.id);
    if (user.totp_enabled) return startTwoFactorChallenge(request, db, user);
    return json(request, {
      token: await createSession(db, user.id, request),
      user: privateUser(user),
      needsUsername: false,
    });
  }
  // New Google user: needs a username (and optional phone/birthday) first.
  const pendingToken = randomToken();
  const expires = new Date(Date.now() + PENDING_GOOGLE_MINUTES * 60e3).toISOString();
  await db.prepare(
    `INSERT INTO pending_google (token_hash, google_sub, email, name, picture, expires_at)
     VALUES (?,?,?,?,?,?)`
  ).bind(await sha256Hex(pendingToken), payload.sub, email,
    cleanStr(payload.name, 100), payload.picture || null, expires).run();
  return json(request, {
    needsUsername: true,
    pendingToken,
    profile: { name: payload.name || "", email, picture: payload.picture || null },
  });
}

async function handleGoogleComplete(request, db) {
  const b = await readBody(request);
  const pending = await db.prepare(
    "SELECT * FROM pending_google WHERE token_hash = ?"
  ).bind(await sha256Hex(String(b.pendingToken || ""))).first();
  if (!pending || new Date(pending.expires_at).getTime() < Date.now())
    return err(request, "Google sign-in expired. Please try again.", 401);
  const username = cleanStr(b.username, 20);
  const phone = b.phone ? normalizePhone(b.phone) : null;
  const birthday = cleanStr(b.birthday, 10) || null;
  if (!validUsername(username))
    return err(request, "Username must be 3-20 letters, numbers or underscores");
  if (phone && !validPhone(phone)) return err(request, "A valid Bangladeshi phone number is required");
  if (birthday && !/^\d{4}-\d{2}-\d{2}$/.test(birthday))
    return err(request, "Birthday must be YYYY-MM-DD");
  const dup = await checkUnique(db, { username, email: pending.email, phone });
  if (dup) return err(request, dup, 409);
  const nameParts = (pending.name || "").trim().split(/\s+/).filter(Boolean);
  const firstName = nameParts[0] || username;
  const lastName = nameParts.slice(1).join(" ");
  const id = uid();
  try {
    await db.prepare(
      `INSERT INTO users (id, first_name, last_name, display_name, username, email, phone,
         birthday, google_sub, google_picture, avatar, created_at, updated_at, last_seen_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(id, firstName, lastName, pending.name || username, username, pending.email,
      phone, birthday, pending.google_sub, pending.picture, pending.picture,
      nowIso(), nowIso(), nowIso()).run();
  } catch {
    // Pre-migration database: no google_picture column yet.
    await db.prepare(
      `INSERT INTO users (id, first_name, last_name, display_name, username, email, phone,
         birthday, google_sub, avatar, created_at, updated_at, last_seen_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(id, firstName, lastName, pending.name || username, username, pending.email,
      phone, birthday, pending.google_sub, pending.picture, nowIso(), nowIso(), nowIso()).run();
  }
  await db.prepare("DELETE FROM pending_google WHERE token_hash = ?")
    .bind(pending.token_hash).run();
  const user = await getUserById(db, id);
  return json(request, { token: await createSession(db, id, request), user: privateUser(user) }, 201);
}

// Profile likes (profile_likes table, migrations-profile-likes.sql).
// Pre-migration databases report 0 / not-liked instead of failing.
async function profileLikes(db, userId, viewerId) {
  try {
    const row = await db.prepare(
      "SELECT COUNT(*) AS n FROM profile_likes WHERE to_user_id = ?"
    ).bind(userId).first();
    let likedByMe = false;
    if (viewerId && viewerId !== userId) {
      const mine = await db.prepare(
        "SELECT 1 AS x FROM profile_likes WHERE from_user_id = ? AND to_user_id = ?"
      ).bind(viewerId, userId).first();
      likedByMe = !!mine;
    }
    return { likes: row ? row.n : 0, likedByMe };
  } catch {
    return { likes: 0, likedByMe: false };
  }
}

async function handlePublicProfile(request, db, username) {
  const user = await db.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE")
    .bind(username).first();
  if (!user) return err(request, "Player not found", 404);
  const viewer = await authUser(request, db).catch(() => null);
  const likeInfo = await profileLikes(db, user.id, viewer ? viewer.id : null);
  const [friends, recent] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n FROM friendships WHERE user_id = ?").bind(user.id).first(),
    db.prepare(
      `SELECT opponent, opponent_rating, result, mode, opening, moves, rating_change, created_at
       FROM games WHERE user_id = ? ORDER BY created_at DESC LIMIT 10`
    ).bind(user.id).all(),
  ]);
  return json(request, {
    profile: {
      ...publicUser(user),
      likes: likeInfo.likes,
      likedByMe: likeInfo.likedByMe,
      friendsCount: friends ? friends.n : 0,
      recentGames: (recent.results || []).map((g) => ({
        opponent: g.opponent,
        opponentRating: g.opponent_rating,
        result: g.result,
        mode: g.mode,
        opening: g.opening,
        moves: g.moves,
        ratingChange: g.rating_change,
        date: g.created_at,
      })),
    },
  });
}

async function relationOf(db, meId, otherId) {
  if (meId === otherId) return "self";
  const [friend, outgoing, incoming] = await Promise.all([
    db.prepare("SELECT 1 AS x FROM friendships WHERE user_id = ? AND friend_id = ?")
      .bind(meId, otherId).first(),
    db.prepare(
      "SELECT 1 AS x FROM friend_requests WHERE from_user_id = ? AND to_user_id = ? AND status = 'pending'"
    ).bind(meId, otherId).first(),
    db.prepare(
      "SELECT 1 AS x FROM friend_requests WHERE from_user_id = ? AND to_user_id = ? AND status = 'pending'"
    ).bind(otherId, meId).first(),
  ]);
  if (friend) return "friend";
  if (outgoing) return "requested";
  if (incoming) return "incoming";
  return "none";
}

// ------------------------------------------------- missions/puzzles/shop

function migrationRequired(request) {
  return err(request,
    "Progression is not set up on the server yet (migrations-parity.sql not applied)", 503);
}

// Today's mission progress, computed server-side from games/puzzle_results.
async function missionState(db, userId) {
  const day = todayStr();
  const gamesToday = await db.prepare(
    "SELECT result, mode FROM games WHERE user_id = ? AND substr(created_at, 1, 10) = ?"
  ).bind(userId, day).all();
  // Local/dual games earn no rewards and do not count toward missions.
  const rows = (gamesToday.results || []).filter(
    (g) => g.mode !== "local" && g.mode !== "dual");
  const botWins = rows.filter(
    (g) => g.result === "win" && (g.mode === "bot" || g.mode === "ai")).length;
  let puzzlesSolved = 0;
  let claimed = new Set();
  try {
    const puzzles = await db.prepare(
      "SELECT solved FROM puzzle_results WHERE user_id = ? AND day = ?"
    ).bind(userId, day).all();
    puzzlesSolved = (puzzles.results || []).filter((p) => p.solved).length;
  } catch { /* pre-migration: no puzzle_results table yet */ }
  try {
    const claims = await db.prepare(
      "SELECT mission_id FROM mission_claims WHERE user_id = ? AND day = ?"
    ).bind(userId, day).all();
    claimed = new Set((claims.results || []).map((c) => c.mission_id));
  } catch { /* pre-migration: no mission_claims table yet */ }
  const progress = {
    play1: rows.length,
    winbot: botWins,
    play3: rows.length,
    puzzle: puzzlesSolved,
  };
  const missions = MISSIONS.map((m) => {
    const raw = progress[m.id] || 0;
    const completed = raw >= m.target;
    const isClaimed = claimed.has(m.id);
    return {
      id: m.id,
      title: m.title,
      description: m.description,
      xp: m.xp,
      coins: m.coins,
      reward: { xp: m.xp, coins: m.coins },
      progress: Math.min(raw, m.target),
      target: m.target,
      completed,
      done: completed,
      claimed: isClaimed,
      claimable: completed && !isClaimed,
    };
  });
  return { day, missions };
}

async function handleMissions(request, db, me) {
  const { day, missions } = await missionState(db, me.id);
  return json(request, { day, missions, user: privateUser(me) });
}

async function handleMissionClaim(request, db, me) {
  if (!parityReady(me)) return migrationRequired(request);
  const b = await readBody(request);
  const rawId = cleanStr(b.missionId || b.id, 40);
  const missionId = MISSION_ALIASES[rawId] || rawId;
  const def = MISSIONS.find((m) => m.id === missionId);
  if (!def) return err(request, "Unknown mission", 404);
  const { day, missions } = await missionState(db, me.id);
  const state = missions.find((m) => m.id === missionId);
  if (state.claimed) return err(request, "Mission already claimed today", 409);
  if (!state.completed)
    return json(request, {
      error: "Mission not completed yet",
      mission: state,
    }, 400);
  try {
    // Claim row + reward in one batch (atomic on D1); the UNIQUE
    // (user_id, mission_id, day) constraint stops double claims.
    await db.batch([
      db.prepare(
        `INSERT INTO mission_claims (id, user_id, mission_id, day, created_at)
         VALUES (?,?,?,?,?)`
      ).bind(uid(), me.id, missionId, day, nowIso()),
      db.prepare(
        "UPDATE users SET xp = xp + ?, coins = coins + ?, updated_at = ? WHERE id = ?"
      ).bind(def.xp, def.coins, nowIso(), me.id),
    ]);
  } catch {
    const after = await missionState(db, me.id).catch(() => null);
    if (after && after.missions.find((m) => m.id === missionId).claimed)
      return err(request, "Mission already claimed today", 409);
    return migrationRequired(request);
  }
  const user = await getUserById(db, me.id);
  const refreshed = await missionState(db, me.id);
  return json(request, {
    ok: true,
    missionId,
    rewards: { xp: def.xp, coins: def.coins },
    day,
    missions: refreshed.missions,
    user: privateUser(user),
  });
}

async function handlePuzzleResult(request, db, me) {
  if (!parityReady(me)) return migrationRequired(request);
  const b = await readBody(request);
  const puzzleId = cleanStr(b.puzzleId || b.id, 100);
  if (!puzzleId) return err(request, "puzzleId is required");
  const solved = !!b.solved;
  const daily = !!b.daily;
  const day = todayStr();
  const currentPuzzleRating = Number.isFinite(me.puzzle_rating) ? me.puzzle_rating : 800;
  const newPuzzleRating = Math.max(100, Math.min(3000,
    currentPuzzleRating + (solved ? 12 : -8)));
  let dailyStreak = Number.isFinite(me.daily_streak) ? me.daily_streak : 0;
  let lastDaily = me.last_daily || null;
  let rewards = { xp: 0, coins: 0 };
  if (solved && !daily) {
    // Arena/practice puzzle: 10-18 coins by puzzle number, once per
    // puzzle per day (checked against today's puzzle_results below).
    const num = parseInt(String(puzzleId).replace(/\D/g, ""), 10) || 0;
    try {
      const seen = await db.prepare(
        "SELECT id FROM puzzle_results WHERE user_id = ? AND puzzle_id = ? AND solved = 1 AND day = ?"
      ).bind(me.id, puzzleId, day).first();
      if (!seen) rewards = { xp: 10, coins: 10 + (num % 9) };
    } catch { /* table check happens in the batch below */ }
  }
  if (daily && solved && lastDaily !== day) {
    // Once per day: a repeat daily solve today earns nothing extra.
    dailyStreak = lastDaily === yesterdayStr() ? dailyStreak + 1 : 1;
    lastDaily = day;
    rewards = { ...DAILY_PUZZLE_REWARD };
  }
  try {
    await db.batch([
      db.prepare(
        `INSERT INTO puzzle_results (id, user_id, puzzle_id, solved, day, created_at)
         VALUES (?,?,?,?,?,?)`
      ).bind(uid(), me.id, puzzleId, solved ? 1 : 0, day, nowIso()),
      db.prepare(
        `UPDATE users SET puzzle_rating = ?, daily_streak = ?, last_daily = ?,
           xp = xp + ?, coins = coins + ?, updated_at = ? WHERE id = ?`
      ).bind(newPuzzleRating, dailyStreak, lastDaily,
        rewards.xp, rewards.coins, nowIso(), me.id),
    ]);
  } catch {
    return migrationRequired(request);
  }
  const user = await getUserById(db, me.id);
  return json(request, {
    ok: true,
    puzzleId,
    solved,
    daily,
    rewards,
    puzzleRating: newPuzzleRating,
    puzzleRatingChange: newPuzzleRating - currentPuzzleRating,
    dailyStreak,
    user: privateUser(user),
  });
}


// Puzzle Tower progress + rewards. 50 levels / 5 floors, sequential
// unlock, best stars kept. First clear only pays
// coins = 8 + floor*4 + stars*3 (F1 15-21 ... F5 31-37); replays pay 0.
// Chests every 10 levels pay once. Old 38-level progress/claims carry
// over: levels 1-38 keep their puzzles; an old Level-38 crown claim row
// is simply not in the new milestone list and never re-pays.
// Pre-migration: GET reads empty, complete keeps progress, claim 503.
const TOWER_LEVELS = 50;
function towerRewardFor(level, stars) {
  const floor = Math.min(5, Math.ceil(level / 10));
  return { coins: 8 + floor * 4 + stars * 3,
    xp: 15 + (floor - 1) * 5 + (stars - 1) * 10 };
}
const TOWER_MILESTONES = [
  { milestone: 10, coins: 150, xp: 100, title: "Level 10 Chest" },
  { milestone: 20, coins: 200, xp: 150, title: "Level 20 Chest" },
  { milestone: 30, coins: 250, xp: 200, title: "Level 30 Chest" },
  { milestone: 40, coins: 300, xp: 250, title: "Level 40 Chest" },
  { milestone: 50, coins: 500, xp: 400, title: "Crown Chest" },
];
function towerDoneCount(rows) {
  return (rows || []).filter((r) => r.stars > 0).length;
}
function towerMilestoneState(rows, claimedRows) {
  const done = towerDoneCount(rows);
  const claimed = new Set((claimedRows || []).map((r) => r.milestone));
  return TOWER_MILESTONES.map((m) => ({
    ...m,
    claimed: claimed.has(m.milestone),
    claimable: done >= m.milestone && !claimed.has(m.milestone),
  }));
}
function towerPayload(rows, claimedRows) {
  const levels = (rows || []).map((r) => ({
    level: r.level, puzzleId: r.puzzle_id, stars: r.stars,
  })).sort((a, b) => a.level - b.level);
  const done = new Set(levels.filter((l) => l.stars > 0).map((l) => l.level));
  let unlocked = 1;
  while (unlocked <= TOWER_LEVELS && done.has(unlocked)) unlocked++;
  return {
    levels,
    unlockedLevel: Math.min(unlocked, TOWER_LEVELS),
    totalStars: levels.reduce((a, l) => a + l.stars, 0),
    totalLevels: TOWER_LEVELS,
    levelsCleared: done.size,
    milestones: towerMilestoneState(rows, claimedRows),
    milestonesList: TOWER_MILESTONES,
  };
}
async function towerRows(db, userId) {
  const res = await db.prepare(
    "SELECT level, puzzle_id, stars FROM puzzle_tower_progress WHERE user_id = ?"
  ).bind(userId).all();
  return res.results || [];
}
async function towerMilestoneClaimRows(db, userId) {
  const res = await db.prepare(
    "SELECT milestone, coins, xp, claimed_at FROM puzzle_tower_milestone_claims WHERE user_id = ?"
  ).bind(userId).all();
  return res.results || [];
}
async function towerState(db, userId) {
  const rows = await towerRows(db, userId);
  try {
    return { rows, claims: await towerMilestoneClaimRows(db, userId),
      rewardsReady: true };
  } catch {
    return { rows, claims: [], rewardsReady: false };
  }
}
function towerProgressStmt(db, me, level, puzzleId, stars) {
  return db.prepare(
    `INSERT INTO puzzle_tower_progress
       (user_id, level, puzzle_id, stars, completed_at, updated_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(user_id, level) DO UPDATE SET
       puzzle_id = excluded.puzzle_id,
       stars = MAX(puzzle_tower_progress.stars, excluded.stars),
       updated_at = excluded.updated_at`
  ).bind(me.id, level, puzzleId, stars, nowIso(), nowIso());
}
async function handleTowerGet(request, db, me) {
  try {
    const state = await towerState(db, me.id);
    return json(request, {
      ...towerPayload(state.rows, state.claims),
      ...(state.rewardsReady ? {} : { migrationRequired: true }),
    });
  } catch {
    return json(request, { ...towerPayload([]), migrationRequired: true });
  }
}
async function handleTowerComplete(request, db, me) {
  const b = await readBody(request);
  const level = Math.round(Number(b.level));
  const stars = Math.round(Number(b.stars));
  const puzzleId = cleanStr(b.puzzleId, 100);
  if (!Number.isFinite(level) || level < 1 || level > TOWER_LEVELS)
    return err(request, "level must be between 1 and " + TOWER_LEVELS);
  if (!Number.isFinite(stars) || stars < 1 || stars > 3)
    return err(request, "stars must be between 1 and 3");
  if (!puzzleId) return err(request, "puzzleId is required");
  let rows;
  try {
    rows = await towerRows(db, me.id);
  } catch (e) {
    if (e && /no such table/i.test(String(e.message || e)))
      return err(request,
        "Puzzle Tower is not set up on the server yet (migrations-puzzle-tower.sql not applied)",
        503);
    throw e;
  }
  if (level > 1) {
    const prevLevel = rows.find((r) => r.level === level - 1);
    if (!prevLevel || prevLevel.stars < 1)
      return err(request, "Complete Level " + (level - 1) + " first", 409);
  }
  const previousStars = (rows.find((r) => r.level === level) || {}).stars || 0;
  const bestStars = Math.max(previousStars, stars);
  const firstClear = previousStars === 0;
  const starImproved = stars > previousStars;
  const reward = firstClear
    ? { ...towerRewardFor(level, stars), kind: "first-clear" }
    : { coins: 0, xp: 0, kind: "replay" };
  const doneAfter = towerDoneCount(rows) + (firstClear ? 1 : 0);
  let claims = [], rewardsReady = parityReady(me);
  if (rewardsReady) {
    try { claims = await towerMilestoneClaimRows(db, me.id); }
    catch { rewardsReady = false; }
  }
  const claimedSet = new Set(claims.map((r) => r.milestone));
  const milestoneRewards = rewardsReady
    ? TOWER_MILESTONES.filter((m) =>
        doneAfter >= m.milestone && !claimedSet.has(m.milestone))
    : [];
  if (!rewardsReady) {
    // Progress still saves before the rewards migration; coins/XP are
    // not faked and the client can tell the player they are pending.
    await towerProgressStmt(db, me, level, puzzleId, stars).run();
    const state = await towerState(db, me.id);
    return json(request, {
      ok: true, level, stars, previousStars, bestStars, firstClear,
      reward: { coins: 0, xp: 0, kind: "pending-migration" },
      milestoneRewards: [], totalReward: { coins: 0, xp: 0 },
      migrationRequired: true,
      user: privateUser(me),
      ...towerPayload(state.rows, state.claims),
    });
  }
  // One atomic batch: progress + reward claim rows + balance updates.
  // Each balance update only fires when its claim row carries this
  // attempt's claim_id, so concurrent duplicate solves cannot double-pay.
  const stmts = [towerProgressStmt(db, me, level, puzzleId, stars)];
  let rewardClaimId = null;
  const milestoneClaimIds = {};
  if (firstClear) {
    const claimId = uid(); rewardClaimId = claimId;
    stmts.push(db.prepare(
      `INSERT INTO puzzle_tower_reward_claims
         (user_id, level, stars_rewarded, claim_id, created_at, updated_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(user_id, level) DO UPDATE SET
         stars_rewarded = excluded.stars_rewarded,
         claim_id = excluded.claim_id,
         updated_at = excluded.updated_at
       WHERE excluded.stars_rewarded > puzzle_tower_reward_claims.stars_rewarded`
    ).bind(me.id, level, stars, claimId, nowIso(), nowIso()));
    stmts.push(db.prepare(
      `UPDATE users SET xp = xp + ?, coins = coins + ?, updated_at = ?
       WHERE id = ? AND EXISTS (
         SELECT 1 FROM puzzle_tower_reward_claims
         WHERE user_id = ? AND level = ? AND claim_id = ?)`
    ).bind(reward.xp, reward.coins, nowIso(), me.id, me.id, level, claimId));
  }
  for (const m of milestoneRewards) {
    const claimId = uid(); milestoneClaimIds[m.milestone] = claimId;
    stmts.push(db.prepare(
      `INSERT OR IGNORE INTO puzzle_tower_milestone_claims
         (user_id, milestone, coins, xp, claim_id, claimed_at)
       VALUES (?,?,?,?,?,?)`
    ).bind(me.id, m.milestone, m.coins, m.xp, claimId, nowIso()));
    stmts.push(db.prepare(
      `UPDATE users SET xp = xp + ?, coins = coins + ?, updated_at = ?
       WHERE id = ? AND EXISTS (
         SELECT 1 FROM puzzle_tower_milestone_claims
         WHERE user_id = ? AND milestone = ? AND claim_id = ?)`
    ).bind(m.xp, m.coins, nowIso(), me.id, me.id, m.milestone, claimId));
  }
  try {
    await db.batch(stmts);
  } catch (e) {
    if (e && /no such table|no such column/i.test(String(e.message || e))) {
      await towerProgressStmt(db, me, level, puzzleId, stars).run();
      const state = await towerState(db, me.id);
      return json(request, {
        ok: true, level, stars, previousStars, bestStars, firstClear,
        reward: { coins: 0, xp: 0, kind: "pending-migration" },
        milestoneRewards: [], totalReward: { coins: 0, xp: 0 },
        migrationRequired: true, user: privateUser(me),
        ...towerPayload(state.rows, state.claims),
      });
    }
    throw e;
  }
  const state = await towerState(db, me.id);
  const user = await getUserById(db, me.id);
  // A concurrent duplicate may have won a claim row first; only report
  // rewards whose claim row still carries this attempt's claim_id.
  let paidReward = reward;
  if (rewardClaimId) {
    const row = await db.prepare(
      "SELECT claim_id FROM puzzle_tower_reward_claims WHERE user_id = ? AND level = ?"
    ).bind(me.id, level).first().catch(() => null);
    if (!row || row.claim_id !== rewardClaimId)
      paidReward = { coins: 0, xp: 0, kind: "already-rewarded" };
  }
  const paidMilestones = milestoneRewards.filter((m) =>
    state.claims.some((r) => r.milestone === m.milestone));
  // claim_id is not in the milestone state payload; re-check ownership
  // directly so a lost race is not reported as paid twice.
  const actuallyPaidMilestones = [];
  for (const m of paidMilestones) {
    const row = await db.prepare(
      "SELECT claim_id FROM puzzle_tower_milestone_claims WHERE user_id = ? AND milestone = ?"
    ).bind(me.id, m.milestone).first().catch(() => null);
    if (row && row.claim_id === milestoneClaimIds[m.milestone])
      actuallyPaidMilestones.push(m);
  }
  for (const m of actuallyPaidMilestones)
    await notify(db, me.id, "tower_milestone",
      "Puzzle Tower milestone: " + m.milestone + " levels",
      "Chest reward claimed: +" + m.coins + " coins, +" + m.xp + " XP.",
      null, "puzzles");
  const totalReward = {
    coins: paidReward.coins + actuallyPaidMilestones.reduce((a, m) => a + m.coins, 0),
    xp: paidReward.xp + actuallyPaidMilestones.reduce((a, m) => a + m.xp, 0),
  };
  return json(request, {
    ok: true, level, stars, previousStars, bestStars, firstClear,
    reward: paidReward, milestoneRewards: actuallyPaidMilestones, totalReward,
    user: privateUser(user),
    ...towerPayload(state.rows, state.claims),
  });
}
async function handleTowerMilestoneClaim(request, db, me) {
  if (!parityReady(me)) return migrationRequired(request);
  const b = await readBody(request);
  const milestone = Math.round(Number(b.milestone));
  const def = TOWER_MILESTONES.find((m) => m.milestone === milestone);
  if (!def) return err(request, "Unknown milestone", 404);
  let state;
  try {
    state = await towerState(db, me.id);
    if (!state.rewardsReady) throw new Error("no such table: puzzle_tower_milestone_claims");
  } catch (e) {
    if (e && /no such table/i.test(String(e.message || e)))
      return err(request,
        "Puzzle Tower rewards are not set up on the server yet (migrations-puzzle-tower-rewards.sql not applied)",
        503);
    throw e;
  }
  if (state.claims.some((r) => r.milestone === milestone))
    return err(request, "Milestone chest already claimed", 409);
  if (towerDoneCount(state.rows) < milestone)
    return err(request, "Clear " + milestone + " Puzzle Tower levels first", 400);
  const claimId = uid();
  try {
    await db.batch([
      db.prepare(
        `INSERT OR IGNORE INTO puzzle_tower_milestone_claims
           (user_id, milestone, coins, xp, claim_id, claimed_at)
         VALUES (?,?,?,?,?,?)`
      ).bind(me.id, def.milestone, def.coins, def.xp, claimId, nowIso()),
      db.prepare(
        `UPDATE users SET xp = xp + ?, coins = coins + ?, updated_at = ?
         WHERE id = ? AND EXISTS (
           SELECT 1 FROM puzzle_tower_milestone_claims
           WHERE user_id = ? AND milestone = ? AND claim_id = ?)`
      ).bind(def.xp, def.coins, nowIso(), me.id, me.id, def.milestone, claimId),
    ]);
  } catch (e) {
    if (e && /no such table|no such column/i.test(String(e.message || e)))
      return err(request,
        "Puzzle Tower rewards are not set up on the server yet (migrations-puzzle-tower-rewards.sql not applied)",
        503);
    throw e;
  }
  const own = await db.prepare(
    "SELECT claim_id FROM puzzle_tower_milestone_claims WHERE user_id = ? AND milestone = ?"
  ).bind(me.id, def.milestone).first().catch(() => null);
  if (!own || own.claim_id !== claimId)
    return err(request, "Milestone chest already claimed", 409);
  const after = await towerState(db, me.id);
  const user = await getUserById(db, me.id);
  return json(request, {
    ok: true, milestone: def.milestone,
    reward: { coins: def.coins, xp: def.xp, title: def.title },
    user: privateUser(user),
    ...towerPayload(after.rows, after.claims),
  });
}


// ---------------------------------------------------------------- inbox
// Message box: Gifts / Notifications / Report. Tables come from
// migrations-inbox.sql; every helper tolerates a pre-migration DB so
// friend requests, likes and tower claims never break before it lands.
const INBOX_MIGRATION_MSG =
  "Message box is not set up on the server yet (migrations-inbox.sql not applied)";
async function notify(db, userId, type, title, body, actorUsername, action) {
  try {
    await db.prepare(
      `INSERT INTO notifications (id, user_id, type, title, body, actor_username, action, read_at, created_at)
       VALUES (?,?,?,?,?,?,?,NULL,?)`
    ).bind(uid(), userId, type, title, body || "", actorUsername || null,
      action || null, nowIso()).run();
  } catch { /* pre-migration: notifications simply do not exist yet */ }
}
async function seedGift(db, me, key, title, body, coins, xp) {
  const existing = await db.prepare(
    "SELECT id FROM inbox_gifts WHERE user_id = ? AND gift_key = ?"
  ).bind(me.id, key).first();
  if (existing) return false;
  await db.prepare(
    `INSERT OR IGNORE INTO inbox_gifts
       (id, user_id, gift_key, title, body, coins, xp, claimed_at, created_at)
     VALUES (?,?,?,?,?,?,?,NULL,?)`
  ).bind(uid(), me.id, key, title, body, coins, xp, nowIso()).run();
  return true;
}
async function seedInbox(db, me) {
  // Welcome gift + welcome notification, once per account (new or old).
  if (await seedGift(db, me, "welcome", "Welcome Gift",
      "Welcome to Nord Chess Pro. Here are coins to start your climb.", 100, 50))
    await notify(db, me.id, "system", "Welcome to Nord Chess Pro",
      "Your welcome gift is waiting in the Gifts tab.", null, "gifts");
  // Daily gift, once per UTC day.
  const day = todayStr();
  if (await seedGift(db, me, "daily-" + day, "Daily Gift",
      "Come back every day for a fresh gift.", 25, 10))
    await notify(db, me.id, "gift", "Daily gift arrived",
      "Open the Gifts tab to claim today's coins.", null, "gifts");
  // Puzzle Tower milestone bonus gifts (every 10 cleared).
  try {
    const rows = await towerRows(db, me.id);
    const done = towerDoneCount(rows);
    for (const m of [10, 20, 30, 40, 50]) {
      if (done >= m)
        await seedGift(db, me, "tower-" + m, "Puzzle Tower " + m + " Gift",
          "You cleared " + m + " Puzzle Tower levels. Bonus reward inside.",
          m === 50 ? 250 : 50, m === 50 ? 100 : 25);
    }
  } catch { /* tower table may not exist yet */ }
}
function giftPayload(r) {
  return { id: r.id, key: r.gift_key, title: r.title, body: r.body,
    coins: r.coins, xp: r.xp, claimed: !!r.claimed_at,
    claimedAt: r.claimed_at, createdAt: r.created_at };
}
function notifPayload(r) {
  return { id: r.id, type: r.type, title: r.title, body: r.body,
    actorUsername: r.actor_username, action: r.action,
    read: !!r.read_at, createdAt: r.created_at };
}
async function handleInboxGet(request, db, me) {
  try {
    await seedInbox(db, me);
    const [gifts, notifs, reports] = await Promise.all([
      db.prepare(
        "SELECT * FROM inbox_gifts WHERE user_id = ? ORDER BY claimed_at IS NOT NULL, created_at DESC LIMIT 50"
      ).bind(me.id).all(),
      db.prepare(
        "SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50"
      ).bind(me.id).all(),
      db.prepare(
        "SELECT reported_username, reason, status, created_at FROM player_reports WHERE reporter_id = ? ORDER BY created_at DESC LIMIT 50"
      ).bind(me.id).all().catch(() => ({ results: [] })),
    ]);
    const notifications = (notifs.results || []).map(notifPayload);
    const giftList = (gifts.results || []).map(giftPayload);
    return json(request, {
      gifts: giftList, notifications,
      reports: (reports.results || []).map((r) => ({
        username: r.reported_username, reason: r.reason,
        status: r.status, createdAt: r.created_at })),
      unread: notifications.filter((n) => !n.read).length,
      unclaimedGifts: giftList.filter((g) => !g.claimed).length,
      user: privateUser(me),
    });
  } catch (e) {
    if (e && /no such table/i.test(String(e.message || e)))
      return json(request, { gifts: [], notifications: [], reports: [], unread: 0,
        unclaimedGifts: 0, migrationRequired: true, user: privateUser(me) });
    throw e;
  }
}
async function handleGiftClaim(request, db, me, giftId) {
  if (!parityReady(me)) return migrationRequired(request);
  let gift;
  try {
    gift = await db.prepare(
      "SELECT * FROM inbox_gifts WHERE id = ? AND user_id = ?"
    ).bind(giftId, me.id).first();
  } catch (e) {
    if (e && /no such table/i.test(String(e.message || e)))
      return err(request, INBOX_MIGRATION_MSG, 503);
    throw e;
  }
  if (!gift) return err(request, "Gift not found", 404);
  if (gift.claimed_at) return err(request, "Gift already claimed", 409);
  // Atomic claim: only the attempt that flips claimed_at gets paid.
  const claimStamp = nowIso();
  const res = await db.prepare(
    "UPDATE inbox_gifts SET claimed_at = ? WHERE id = ? AND user_id = ? AND claimed_at IS NULL"
  ).bind(claimStamp, gift.id, me.id).run();
  if (res && res.meta && res.meta.changes === 0)
    return err(request, "Gift already claimed", 409);
  await db.prepare(
    "UPDATE users SET coins = coins + ?, xp = xp + ?, updated_at = ? WHERE id = ?"
  ).bind(gift.coins, gift.xp, nowIso(), me.id).run();
  const user = await getUserById(db, me.id);
  return json(request, { ok: true,
    gift: { ...giftPayload(gift), claimed: true, claimedAt: claimStamp },
    reward: { coins: gift.coins, xp: gift.xp },
    user: privateUser(user) });
}
async function handleGiftSend(request, db, me) {
  if (!parityReady(me)) return migrationRequired(request);
  const b = await readBody(request);
  const username = cleanStr(b.username, 20).replace(/^@/, "");
  const coins = Math.round(Number(b.coins));
  if (!username) return err(request, "Friend username is required");
  if (!Number.isFinite(coins) || coins < 1 || coins > 10000)
    return err(request, "Coins must be between 1 and 10000");
  const target = await db.prepare(
    "SELECT id, username FROM users WHERE username = ? COLLATE NOCASE"
  ).bind(username).first();
  if (!target) return err(request, "Player not found", 404);
  if (target.id === me.id) return err(request, "You cannot gift yourself");
  const giftId = uid();
  try {
    // Deduct first with a balance guard; only then create the gift row.
    const res = await db.prepare(
      "UPDATE users SET coins = coins - ?, updated_at = ? WHERE id = ? AND coins >= ?"
    ).bind(coins, nowIso(), me.id, coins).run();
    if (res && res.meta && res.meta.changes === 0)
      return err(request, "Not enough coins", 400);
    await db.prepare(
      `INSERT INTO inbox_gifts
         (id, user_id, gift_key, title, body, coins, xp, claimed_at, created_at)
       VALUES (?,?,?,?,?,?,0,NULL,?)`
    ).bind(giftId, target.id, "friend-" + giftId,
      "Gift from @" + me.username,
      "@" + me.username + " sent you " + coins + " coins.",
      coins, nowIso()).run();
  } catch (e) {
    if (e && /no such table/i.test(String(e.message || e)))
      return err(request, INBOX_MIGRATION_MSG, 503);
    throw e;
  }
  await notify(db, target.id, "gift", "Gift from @" + me.username,
    coins + " coins are waiting in your Gifts tab.", me.username, "gifts");
  const user = await getUserById(db, me.id);
  return json(request, { ok: true,
    message: "Sent " + coins + " coins to @" + target.username + ".",
    user: privateUser(user) }, 201);
}
async function handleNotifRead(request, db, me) {
  const b = await readBody(request);
  try {
    if (b.all) {
      await db.prepare(
        "UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL"
      ).bind(nowIso(), me.id).run();
    } else {
      const id = cleanStr(b.id, 100);
      if (!id) return err(request, "Notification id is required");
      await db.prepare(
        "UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL"
      ).bind(nowIso(), id, me.id).run();
    }
  } catch (e) {
    if (e && /no such table/i.test(String(e.message || e)))
      return err(request, INBOX_MIGRATION_MSG, 503);
    throw e;
  }
  const row = await db.prepare(
    "SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL"
  ).bind(me.id).first().catch(() => ({ c: 0 }));
  return json(request, { ok: true, unread: row ? row.c : 0 });
}
async function handleReport(request, db, me) {
  const b = await readBody(request);
  const username = cleanStr(b.username, 20).replace(/^@/, "");
  const reason = ["cheating", "abuse", "spam", "other"].includes(b.reason)
    ? b.reason : null;
  const details = cleanStr(b.details, 500);
  if (!username) return err(request, "Reported player's username is required");
  if (!reason) return err(request, "Choose a reason: cheating, abuse, spam or other");
  const target = await db.prepare(
    "SELECT id, username FROM users WHERE username = ? COLLATE NOCASE"
  ).bind(username).first();
  if (!target) return err(request, "Player not found", 404);
  if (target.id === me.id) return err(request, "You cannot report yourself");
  try {
    // One open report per reporter/target/reason per day keeps spam down.
    const dup = await db.prepare(
      `SELECT id FROM player_reports WHERE reporter_id = ? AND reported_user_id = ?
         AND reason = ? AND created_at >= ?`
    ).bind(me.id, target.id, reason,
      new Date(Date.now() - 864e5).toISOString()).first();
    if (dup) return err(request, "You already reported this player for this reason today", 409);
    await db.prepare(
      `INSERT INTO player_reports
         (id, reporter_id, reported_user_id, reported_username, reason, details, status, created_at)
       VALUES (?,?,?,?,?,?,?,?)`
    ).bind(uid(), me.id, target.id, target.username, reason, details,
      "open", nowIso()).run();
  } catch (e) {
    if (e && /no such table/i.test(String(e.message || e)))
      return err(request, INBOX_MIGRATION_MSG, 503);
    throw e;
  }
  return json(request, { ok: true,
    message: "Report sent. Our team will review @" + target.username + "." }, 201);
}
async function handleChallengeNotify(request, db, me) {
  const b = await readBody(request);
  const username = cleanStr(b.username, 20).replace(/^@/, "");
  const roomCode = cleanStr(b.roomCode, 12).toUpperCase();
  const target = await db.prepare(
    "SELECT id, username FROM users WHERE username = ? COLLATE NOCASE"
  ).bind(username).first();
  if (!target) return err(request, "Player not found", 404);
  if (target.id === me.id) return err(request, "You cannot challenge yourself");
  await notify(db, target.id, "challenge",
    "@" + me.username + " challenged you",
    roomCode ? "Join with room code " + roomCode + "." : "Open Friends to play.",
    me.username, roomCode ? "room:" + roomCode : "friends");
  return json(request, { ok: true });
}

function shopPayload(me) {
  const owned = new Set(parseOwnedItems(me.owned_items));
  return SHOP_CATALOG.map((item) => ({ ...item, coins: item.price, owned: owned.has(item.id) }));
}

async function handleShopBuy(request, db, me) {
  if (!parityReady(me)) return migrationRequired(request);
  const b = await readBody(request);
  const itemId = cleanStr(b.itemId || b.id, 60);
  const item = SHOP_BY_ID[itemId];
  if (!item) return err(request, "Unknown item", 404);
  const owned = parseOwnedItems(me.owned_items);
  if (owned.includes(itemId)) return err(request, "Item already owned", 409);
  const coins = Number.isFinite(me.coins) ? me.coins : 100;
  if (coins < item.price) return err(request, "Not enough coins", 400);
  let res;
  try {
    // coins >= price guard keeps a concurrent buy from going negative.
    res = await db.prepare(
      `UPDATE users SET coins = coins - ?, owned_items = ?, updated_at = ?
       WHERE id = ? AND coins >= ?`
    ).bind(item.price, JSON.stringify([...owned, itemId]), nowIso(), me.id, item.price).run();
  } catch {
    return migrationRequired(request);
  }
  if (res && res.meta && res.meta.changes === 0)
    return err(request, "Not enough coins", 400);
  const user = await getUserById(db, me.id);
  return json(request, {
    ok: true,
    item: { ...item, coins: item.price, owned: true },
    shop: shopPayload(user),
    user: privateUser(user),
  });
}

async function handleProfileFrame(request, db, me) {
  if (!parityReady(me)) return migrationRequired(request);
  const b = await readBody(request);
  const frame = b.frame === null || b.frame === undefined || b.frame === ""
    ? null : cleanStr(b.frame, 60);
  if (frame !== null) {
    const item = SHOP_BY_ID[frame];
    if (!item || item.type !== "frame") return err(request, "Unknown avatar frame", 404);
    if (!parseOwnedItems(me.owned_items).includes(frame))
      return err(request, "You do not own that avatar frame", 403);
  }
  try {
    await db.prepare(
      "UPDATE users SET avatar_frame = ?, updated_at = ? WHERE id = ?"
    ).bind(frame, nowIso(), me.id).run();
  } catch {
    return migrationRequired(request);
  }
  return json(request, { ok: true, user: privateUser(await getUserById(db, me.id)) });
}

export default {
  async fetch(request, env) {
    const db = env.DB;
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method;
    if (method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request) });

    try {
      if (path === "/api/health" && method === "GET")
        return json(request, { ok: true, service: "nord-chess-api" });
      if (path === "/api/signup" && method === "POST") return handleSignup(request, db);
      if (path === "/api/login" && method === "POST") return handleLogin(request, db);
      if (path === "/api/login/2fa" && method === "POST") return handleLogin2fa(request, db);
      if (path === "/api/google" && method === "POST") return handleGoogle(request, db);
      if (path === "/api/google/complete" && method === "POST")
        return handleGoogleComplete(request, db);

      if (path === "/api/leaderboard" && method === "GET") {
        const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get("limit") || "50", 10) || 50));
        const rows = await db.prepare(
          "SELECT * FROM users ORDER BY rating DESC, wins DESC LIMIT ?"
        ).bind(limit).all();
        return json(request, {
          leaderboard: (rows.results || []).map((r, i) => ({ rank: i + 1, ...publicUser(r) })),
        });
      }

      const profileMatch = path.match(/^\/api\/profile\/([^/]+)$/);
      if (profileMatch && method === "GET")
        return handlePublicProfile(request, db, decodeURIComponent(profileMatch[1]));

      // Everything below needs a session.
      const me = await authUser(request, db);
      if (!me) return err(request, "Login required", 401);

      if (path === "/api/me" && method === "GET") {
        const likeInfo = await profileLikes(db, me.id, null);
        return json(request, { user: { ...privateUser(me), likes: likeInfo.likes } });
      }

      // Toggle a profile like: one per player, never your own profile.
      const likeMatch = path.match(/^\/api\/profile\/([^/]+)\/like$/);
      if (likeMatch && method === "POST") {
        const target = await db.prepare(
          "SELECT id, username FROM users WHERE username = ? COLLATE NOCASE"
        ).bind(decodeURIComponent(likeMatch[1])).first();
        if (!target) return err(request, "Player not found", 404);
        if (target.id === me.id)
          return err(request, "You cannot like your own profile", 400);
        try {
          const existing = await db.prepare(
            "SELECT 1 AS x FROM profile_likes WHERE from_user_id = ? AND to_user_id = ?"
          ).bind(me.id, target.id).first();
          if (existing) {
            await db.prepare(
              "DELETE FROM profile_likes WHERE from_user_id = ? AND to_user_id = ?"
            ).bind(me.id, target.id).run();
          } else {
            await db.prepare(
              "INSERT INTO profile_likes (from_user_id, to_user_id, created_at) VALUES (?,?,?)"
            ).bind(me.id, target.id, nowIso()).run();
            await notify(db, target.id, "profile_like",
              "@" + me.username + " liked your profile",
              "Tap to view their profile.", me.username, "profile:" + me.username);
          }
          const likeInfo = await profileLikes(db, target.id, me.id);
          return json(request, { ok: true, liked: likeInfo.likedByMe, likes: likeInfo.likes });
        } catch {
          return err(request,
            "Profile likes are not set up on the server yet (migrations-profile-likes.sql not applied)", 503);
        }
      }

      if (path === "/api/account/google-photo" && method === "POST") {
        const b = await readBody(request);
        let payload;
        try {
          payload = await verifyGoogleIdToken(b.idToken);
        } catch {
          return err(request, "Google could not verify that sign-in", 401);
        }
        const email = String(payload.email || "").toLowerCase();
        if ((me.google_sub && me.google_sub !== payload.sub) ||
            (!me.google_sub && me.email && me.email.toLowerCase() !== email))
          return err(request,
            "That Google account does not match this account's email", 403);
        if (!payload.picture)
          return err(request, "That Google account has no profile photo");
        try {
          await db.prepare(
            "UPDATE users SET google_sub = ?, google_picture = ?, avatar = ?, updated_at = ? WHERE id = ?"
          ).bind(payload.sub, payload.picture, payload.picture, nowIso(), me.id).run();
        } catch {
          // Pre-migration database: store as avatar only; privateUser
          // still surfaces it as googlePicture.
          await db.prepare(
            "UPDATE users SET google_sub = ?, avatar = ?, updated_at = ? WHERE id = ?"
          ).bind(payload.sub, payload.picture, nowIso(), me.id).run();
        }
        return json(request, { user: privateUser(await getUserById(db, me.id)) });
      }

      if (path === "/api/logout" && method === "POST") {
        const token = (request.headers.get("Authorization") || "").slice(7);
        await db.prepare("DELETE FROM sessions WHERE token_hash = ?")
          .bind(await sha256Hex(token)).run();
        return json(request, { ok: true });
      }

      if (path === "/api/change-password" && method === "POST") {
        const b = await readBody(request);
        const current = typeof b.currentPassword === "string" ? b.currentPassword : "";
        const next = typeof b.newPassword === "string" ? b.newPassword : "";
        if (next.length < 6) return err(request, "Password must be at least 6 characters");
        if (me.password_hash) {
          const { hash } = await hashPassword(current, me.password_salt);
          if (!timingSafeEqual(hash, me.password_hash))
            return err(request, "Current password is incorrect", 401);
        }
        const { hash, salt } = await hashPassword(next);
        await db.prepare(
          "UPDATE users SET password_hash = ?, password_salt = ?, updated_at = ? WHERE id = ?"
        ).bind(hash, salt, nowIso(), me.id).run();
        // Invalidate other sessions.
        const token = (request.headers.get("Authorization") || "").slice(7);
        await db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?")
          .bind(me.id, await sha256Hex(token)).run();
        return json(request, { ok: true });
      }

      if (path === "/api/account/contact" && method === "POST") {
        const b = await readBody(request);
        const email = b.email !== undefined ? cleanStr(b.email, 254).toLowerCase() : me.email;
        const phone = b.phone !== undefined
          ? (cleanStr(b.phone, 20) ? normalizePhone(b.phone) : null) : me.phone;
        if (!validEmail(email)) return err(request, "A valid email is required");
        if (phone && !validPhone(phone))
          return err(request, "A valid Bangladeshi phone number is required");
        if (me.password_hash &&
            !(await verifyCurrentPassword(me, typeof b.currentPassword === "string" ? b.currentPassword : "")))
          return err(request, "Current password is incorrect", 401);
        const dup = await checkUnique(db, { email, phone }, me.id);
        if (dup) return err(request, dup, 409);
        await db.prepare(
          "UPDATE users SET email = ?, phone = ?, updated_at = ? WHERE id = ?"
        ).bind(email, phone, nowIso(), me.id).run();
        return json(request, { user: privateUser(await getUserById(db, me.id)) });
      }

      if (path === "/api/account/birthday" && method === "POST") {
        const b = await readBody(request);
        const birthday = cleanStr(b.birthday, 10) || null;
        if (birthday) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(birthday) ||
              Number.isNaN(Date.parse(birthday)) ||
              new Date(birthday).getTime() > Date.now())
            return err(request, "Enter a valid birthday");
        }
        await db.prepare(
          "UPDATE users SET birthday = ?, updated_at = ? WHERE id = ?"
        ).bind(birthday, nowIso(), me.id).run();
        return json(request, { user: privateUser(await getUserById(db, me.id)) });
      }

      if (path === "/api/account/2fa/setup" && method === "POST") {
        if (me.totp_enabled) return err(request, "Two-factor authentication is already on", 409);
        const secret = generateTotpSecret();
        await db.prepare(
          "UPDATE users SET totp_pending_secret = ?, updated_at = ? WHERE id = ?"
        ).bind(secret, nowIso(), me.id).run();
        const label = encodeURIComponent("Nord Chess Pro:" + me.username);
        return json(request, {
          secret,
          otpauthUrl: "otpauth://totp/" + label +
            "?secret=" + secret + "&issuer=" + encodeURIComponent("Nord Chess Pro") +
            "&digits=6&period=30",
        });
      }

      if (path === "/api/account/2fa/enable" && method === "POST") {
        const b = await readBody(request);
        if (me.totp_enabled) return err(request, "Two-factor authentication is already on", 409);
        if (!me.totp_pending_secret)
          return err(request, "Start two-factor setup first");
        if (!(await verifyTotp(me.totp_pending_secret, b.code)))
          return err(request, "Incorrect code. Check your authenticator app and try again.", 401);
        const recoveryCodes = generateRecoveryCodes(8);
        const stmts = [
          db.prepare(
            `UPDATE users SET totp_secret = totp_pending_secret, totp_pending_secret = NULL,
               totp_enabled = 1, updated_at = ? WHERE id = ?`
          ).bind(nowIso(), me.id),
          db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").bind(me.id),
        ];
        for (const code of recoveryCodes) {
          stmts.push(db.prepare(
            `INSERT INTO recovery_codes (id, user_id, code_hash, used_at, created_at)
             VALUES (?,?,?,NULL,?)`
          ).bind(uid(), me.id, await sha256Hex(normalizeRecoveryCode(code)), nowIso()));
        }
        await db.batch(stmts);
        return json(request, {
          ok: true, recoveryCodes,
          user: privateUser(await getUserById(db, me.id)),
        });
      }

      if (path === "/api/account/2fa/disable" && method === "POST") {
        const b = await readBody(request);
        if (!me.totp_enabled) return err(request, "Two-factor authentication is not on", 409);
        if (me.password_hash &&
            !(await verifyCurrentPassword(me, typeof b.currentPassword === "string" ? b.currentPassword : "")))
          return err(request, "Current password is incorrect", 401);
        if (!(await verifySecondFactor(db, me, b.code)))
          return err(request, "Incorrect code. Check your authenticator app and try again.", 401);
        await db.batch([
          db.prepare(
            `UPDATE users SET totp_secret = NULL, totp_pending_secret = NULL,
               totp_enabled = 0, updated_at = ? WHERE id = ?`
          ).bind(nowIso(), me.id),
          db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").bind(me.id),
          db.prepare("DELETE FROM pending_2fa WHERE user_id = ?").bind(me.id),
        ]);
        return json(request, { ok: true, user: privateUser(await getUserById(db, me.id)) });
      }

      if (path === "/api/sessions" && method === "GET") {
        const currentHash = await sha256Hex(bearerToken(request));
        let rows;
        try {
          rows = await db.prepare(
            `SELECT id, token_hash, device_label, created_at, last_active_at, expires_at
             FROM sessions WHERE user_id = ? AND expires_at > ?
             ORDER BY COALESCE(last_active_at, created_at) DESC`
          ).bind(me.id, nowIso()).all();
        } catch {
          rows = await db.prepare(
            `SELECT token_hash, created_at, expires_at FROM sessions
             WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC`
          ).bind(me.id, nowIso()).all();
        }
        return json(request, {
          sessions: (rows.results || []).map((r) => ({
            id: r.id || r.token_hash,
            device: r.device_label || "Browser",
            createdAt: r.created_at,
            lastActiveAt: r.last_active_at || r.created_at,
            current: r.token_hash === currentHash,
          })),
        });
      }

      if (path === "/api/sessions/revoke" && method === "POST") {
        const b = await readBody(request);
        const currentHash = await sha256Hex(bearerToken(request));
        if (b.allOthers) {
          await db.prepare(
            "DELETE FROM sessions WHERE user_id = ? AND token_hash != ?"
          ).bind(me.id, currentHash).run();
          return json(request, { ok: true });
        }
        const id = cleanStr(b.id, 100);
        if (!id) return err(request, "Session id is required");
        let target = null;
        try {
          target = await db.prepare(
            "SELECT token_hash FROM sessions WHERE user_id = ? AND (id = ? OR token_hash = ?)"
          ).bind(me.id, id, id).first();
        } catch {
          target = await db.prepare(
            "SELECT token_hash FROM sessions WHERE user_id = ? AND token_hash = ?"
          ).bind(me.id, id).first();
        }
        if (!target) return err(request, "Session not found", 404);
        if (target.token_hash === currentHash)
          return err(request, "This is your current device. Use Log Out instead.");
        await db.prepare("DELETE FROM sessions WHERE token_hash = ?")
          .bind(target.token_hash).run();
        return json(request, { ok: true });
      }

      if (path === "/api/profile/update" && method === "POST") {
        const b = await readBody(request);
        const displayName = b.displayName !== undefined ? cleanStr(b.displayName, 60) : me.display_name;
        const bio = b.bio !== undefined ? cleanStr(b.bio, 160) : me.bio;
        const status = b.status !== undefined ? cleanStr(b.status, 80) : me.status;
        let avatar = me.avatar;
        if (b.avatar !== undefined) {
          const a = cleanStr(b.avatar, 500);
          if (a && !/^(https:\/\/[^\s]+|[A-Za-z0-9_-]{1,40})$/.test(a))
            return err(request, "Invalid avatar");
          avatar = a || null;
        }
        if (!displayName) return err(request, "Display name cannot be empty");
        await db.prepare(
          "UPDATE users SET display_name = ?, bio = ?, status = ?, avatar = ?, updated_at = ? WHERE id = ?"
        ).bind(displayName, bio, status, avatar, nowIso(), me.id).run();
        return json(request, { user: privateUser(await getUserById(db, me.id)) });
      }

      if (path === "/api/search" && method === "GET") {
        const q = cleanStr(url.searchParams.get("username") || "", 20).replace(/^@/, "");
        if (!q) return err(request, "username query is required");
        const rows = await db.prepare(
          "SELECT * FROM users WHERE username LIKE ? COLLATE NOCASE ORDER BY rating DESC LIMIT 20"
        ).bind(q.replace(/[%_]/g, "") + "%").all();
        const results = [];
        for (const r of rows.results || []) {
          results.push({ ...publicUser(r), relation: await relationOf(db, me.id, r.id) });
        }
        return json(request, { results });
      }

      if (path === "/api/friends" && method === "GET") {
        const [friends, incoming, outgoing] = await Promise.all([
          db.prepare(
            `SELECT u.* FROM friendships f JOIN users u ON u.id = f.friend_id
             WHERE f.user_id = ? ORDER BY u.rating DESC`
          ).bind(me.id).all(),
          db.prepare(
            `SELECT r.id AS request_id, r.created_at AS requested_at, u.*
             FROM friend_requests r JOIN users u ON u.id = r.from_user_id
             WHERE r.to_user_id = ? AND r.status = 'pending' ORDER BY r.created_at DESC`
          ).bind(me.id).all(),
          db.prepare(
            `SELECT r.id AS request_id, r.created_at AS requested_at, u.*
             FROM friend_requests r JOIN users u ON u.id = r.to_user_id
             WHERE r.from_user_id = ? AND r.status = 'pending' ORDER BY r.created_at DESC`
          ).bind(me.id).all(),
        ]);
        const withReq = (rows) => (rows.results || []).map((r) => ({
          ...publicUser(r), requestId: r.request_id, requestedAt: r.requested_at,
        }));
        return json(request, {
          friends: (friends.results || []).map(publicUser),
          incoming: withReq(incoming),
          outgoing: withReq(outgoing),
        });
      }

      if (path === "/api/friends/request" && method === "POST") {
        const b = await readBody(request);
        const username = cleanStr(b.username, 20).replace(/^@/, "");
        const other = await db.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE")
          .bind(username).first();
        if (!other) return err(request, "Player not found", 404);
        if (other.id === me.id) return err(request, "You cannot add yourself");
        const relation = await relationOf(db, me.id, other.id);
        if (relation === "friend") return err(request, "Already friends", 409);
        if (relation === "requested") return err(request, "Request already sent", 409);
        if (relation === "incoming")
          return err(request, "This player already sent you a request — accept it instead", 409);
        const id = uid();
        await db.prepare(
          `INSERT INTO friend_requests (id, from_user_id, to_user_id, status, created_at)
           VALUES (?,?,?,'pending',?)`
        ).bind(id, me.id, other.id, nowIso()).run();
        await notify(db, other.id, "friend_request",
          "@" + me.username + " sent you a friend request",
          "Open Friends to accept or decline.", me.username, "friends");
        return json(request, { ok: true, requestId: id }, 201);
      }

      if (path === "/api/friends/respond" && method === "POST") {
        const b = await readBody(request);
        const reqRow = await db.prepare(
          "SELECT * FROM friend_requests WHERE id = ? AND to_user_id = ? AND status = 'pending'"
        ).bind(String(b.id || ""), me.id).first();
        if (!reqRow) return err(request, "Request not found", 404);
        if (b.accept) {
          await db.batch([
            db.prepare(
              "INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?,?,?)"
            ).bind(me.id, reqRow.from_user_id, nowIso()),
            db.prepare(
              "INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?,?,?)"
            ).bind(reqRow.from_user_id, me.id, nowIso()),
            db.prepare("UPDATE friend_requests SET status = 'accepted' WHERE id = ?").bind(reqRow.id),
          ]);
          await notify(db, reqRow.from_user_id, "friend_accepted",
            "@" + me.username + " accepted your friend request",
            "You are now allies. Challenge them from Friends.", me.username, "friends");
        } else {
          await db.prepare("UPDATE friend_requests SET status = 'declined' WHERE id = ?")
            .bind(reqRow.id).run();
        }
        return json(request, { ok: true });
      }

      if (path === "/api/friends/remove" && method === "POST") {
        const b = await readBody(request);
        const username = cleanStr(b.username, 20).replace(/^@/, "");
        const other = await db.prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE")
          .bind(username).first();
        if (!other) return err(request, "Player not found", 404);
        await db.batch([
          db.prepare("DELETE FROM friendships WHERE user_id = ? AND friend_id = ?")
            .bind(me.id, other.id),
          db.prepare("DELETE FROM friendships WHERE user_id = ? AND friend_id = ?")
            .bind(other.id, me.id),
        ]);
        return json(request, { ok: true });
      }

      if (path === "/api/missions" && method === "GET")
        return handleMissions(request, db, me);
      if (path === "/api/missions/claim" && method === "POST")
        return handleMissionClaim(request, db, me);
      if (path === "/api/puzzles/result" && method === "POST")
        return handlePuzzleResult(request, db, me);
      if (path === "/api/puzzles/tower" && method === "GET")
        return handleTowerGet(request, db, me);
      if (path === "/api/puzzles/tower/complete" && method === "POST")
        return handleTowerComplete(request, db, me);
      if (path === "/api/puzzles/tower/milestone/claim" && method === "POST")
        return handleTowerMilestoneClaim(request, db, me);
      if (path === "/api/inbox" && method === "GET")
        return handleInboxGet(request, db, me);
      if (path === "/api/inbox/gifts/send" && method === "POST")
        return handleGiftSend(request, db, me);
      const giftClaimMatch = path.match(/^\/api\/inbox\/gifts\/([^/]+)\/claim$/);
      if (giftClaimMatch && method === "POST")
        return handleGiftClaim(request, db, me, decodeURIComponent(giftClaimMatch[1]));
      if (path === "/api/inbox/notifications/read" && method === "POST")
        return handleNotifRead(request, db, me);
      if (path === "/api/inbox/challenge-notify" && method === "POST")
        return handleChallengeNotify(request, db, me);
      if (path === "/api/report" && method === "POST")
        return handleReport(request, db, me);
      if (path === "/api/shop" && method === "GET")
        return json(request, { shop: shopPayload(me), user: privateUser(me) });
      if (path === "/api/shop/buy" && method === "POST")
        return handleShopBuy(request, db, me);
      if (path === "/api/profile/frame" && method === "POST")
        return handleProfileFrame(request, db, me);

      if (path === "/api/games" && method === "POST") {
        const b = await readBody(request);
        const opponent = cleanStr(b.opponent, 60) || "Unknown";
        const opponentRating = Number.isFinite(b.opponentRating)
          ? Math.max(0, Math.min(4000, Math.round(b.opponentRating))) : null;
        const result = ["win", "loss", "draw"].includes(b.result) ? b.result : null;
        const mode = cleanStr(b.mode, 20) || "bot";
        if (!result) return err(request, "result must be win, loss or draw");
        const score = result === "win" ? 1 : result === "draw" ? 0.5 : 0;
        const rated = (mode === "bot" || mode === "ai") && opponentRating !== null;
        const change = rated ? eloChange(me.rating, opponentRating, score) : 0;
        const newRating = Math.max(100, me.rating + change);
        const counts = mode !== "local" && mode !== "dual";
        const wins = me.wins + (counts && result === "win" ? 1 : 0);
        const losses = me.losses + (counts && result === "loss" ? 1 : 0);
        const draws = me.draws + (counts && result === "draw" ? 1 : 0);
        const streak = !counts ? me.streak
          : result === "win" ? Math.max(0, me.streak) + 1
          : result === "loss" ? Math.min(0, me.streak) - 1 : 0;
        const bestStreak = Math.max(me.best_streak, streak);
        const peak = Math.max(me.peak, newRating);
        // Server-awarded XP/coins for bot/online games (local/dual: none).
        // Pre-migration rows have no xp/coins columns: keep the old update
        // so recording a game never breaks before the migration is applied.
        const rewards = counts && parityReady(me)
          ? { ...GAME_REWARDS[result] } : { xp: 0, coins: 0 };
        const userUpdate = parityReady(me)
          ? db.prepare(
              `UPDATE users SET rating = ?, peak = ?, wins = ?, losses = ?, draws = ?,
                 streak = ?, best_streak = ?, xp = xp + ?, coins = coins + ?,
                 updated_at = ? WHERE id = ?`
            ).bind(newRating, peak, wins, losses, draws, streak, bestStreak,
              rewards.xp, rewards.coins, nowIso(), me.id)
          : db.prepare(
              `UPDATE users SET rating = ?, peak = ?, wins = ?, losses = ?, draws = ?,
                 streak = ?, best_streak = ?, updated_at = ? WHERE id = ?`
            ).bind(newRating, peak, wins, losses, draws, streak, bestStreak, nowIso(), me.id);
        await db.batch([
          db.prepare(
            `INSERT INTO games (id, user_id, opponent, opponent_rating, result, mode,
               opening, moves, pgn, rating_change, rating_after, created_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
          ).bind(uid(), me.id, opponent, opponentRating, result, mode,
            cleanStr(b.opening, 80) || null,
            Number.isFinite(b.moves) ? Math.max(0, Math.round(b.moves)) : null,
            typeof b.pgn === "string" ? b.pgn.slice(0, 20000) : null,
            change, newRating, nowIso()),
          userUpdate,
        ]);
        return json(request, {
          ok: true,
          ratingChange: change,
          rewards,
          user: privateUser(await getUserById(db, me.id)),
        }, 201);
      }

      return err(request, "Not found", 404);
    } catch (e) {
      console.error(e);
      return err(request, "Server error", 500);
    }
  },
};
