// Nord Chess Pro API — Cloudflare Worker + D1 (free tier)
// Accounts, Google login, friends, public profiles, rating, leaderboard.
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
    twoFactorEnabled: !!row.totp_enabled,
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
    await db.prepare(
      "UPDATE users SET google_sub = ?, avatar = ?, updated_at = ? WHERE id = ?"
    ).bind(payload.sub, keepAvatar ? user.avatar : (payload.picture || user.avatar),
      nowIso(), user.id).run();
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
  await db.prepare(
    `INSERT INTO users (id, first_name, last_name, display_name, username, email, phone,
       birthday, google_sub, avatar, created_at, updated_at, last_seen_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(id, firstName, lastName, pending.name || username, username, pending.email,
    phone, birthday, pending.google_sub, pending.picture, nowIso(), nowIso(), nowIso()).run();
  await db.prepare("DELETE FROM pending_google WHERE token_hash = ?")
    .bind(pending.token_hash).run();
  const user = await getUserById(db, id);
  return json(request, { token: await createSession(db, id, request), user: privateUser(user) }, 201);
}

async function handlePublicProfile(request, db, username) {
  const user = await db.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE")
    .bind(username).first();
  if (!user) return err(request, "Player not found", 404);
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

      if (path === "/api/me" && method === "GET")
        return json(request, { user: privateUser(me) });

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
          db.prepare(
            `UPDATE users SET rating = ?, peak = ?, wins = ?, losses = ?, draws = ?,
               streak = ?, best_streak = ?, updated_at = ? WHERE id = ?`
          ).bind(newRating, peak, wins, losses, draws, streak, bestStreak, nowIso(), me.id),
        ]);
        return json(request, {
          ok: true,
          ratingChange: change,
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
