# Nord Chess Pro API

Cloudflare Worker + D1 backend for the static frontend at
https://nordchess.github.io/nord-chess-pro/ — accounts, Google login,
friends, public profiles, rating and leaderboard. Free tier only.

Base URL after deploy: `https://nord-chess-api.<account-subdomain>.workers.dev`

All responses are JSON. Errors are `{ "error": "message" }`.
Authenticated routes need `Authorization: Bearer <token>` (token from
signup/login/google). CORS allows only `https://nordchess.github.io`
plus localhost dev origins.

## Endpoints

| Method | Path | Auth | Body / notes |
|---|---|---|---|
| GET | `/api/health` | – | `{ok:true}` |
| POST | `/api/signup` | – | `{firstName,lastName,username,email,phone,birthday,password}` → `{token,user}`. Unique username/email/phone; phone normalized (`+880…` = `017…`). |
| POST | `/api/login` | – | `{identifier,password}` identifier = email **or** phone. Generic error; rate-limited 10 tries / 15 min per identifier+IP. |
| POST | `/api/google` | – | `{idToken}` verified RS256 vs Google JWKS, aud/iss/exp/email_verified checked. Existing/linked user → `{token,user,needsUsername:false}`. New user → `{needsUsername:true,pendingToken,profile}`. Google photo becomes avatar unless a demo avatar was chosen. |
| POST | `/api/google/complete` | – | `{pendingToken,username,phone?,birthday?}` → `{token,user}`. Pending token valid 15 min. |
| GET | `/api/me` | yes | `{user}` private profile. |
| POST | `/api/logout` | yes | Invalidates the session token. |
| POST | `/api/change-password` | yes | `{currentPassword,newPassword}`; other sessions invalidated. Google-only accounts may set a first password. |
| GET | `/api/profile/:username` | – | Public profile only: displayName, username, avatar, rating, peak, wins/losses/draws, games, winRate, streak, friendsCount, bio, status, joined, recentGames. Never email/phone/birthday. |
| POST | `/api/profile/update` | yes | `{displayName?,bio?,status?,avatar?}` avatar = demo id (e.g. `"owl"`) or `https://` photo URL. |
| GET | `/api/search?username=` | yes | Prefix search, each result has `relation`: self/friend/requested/incoming/none. |
| GET | `/api/friends` | yes | `{friends,incoming,outgoing}` with avatar, rating, online flag. |
| POST | `/api/friends/request` | yes | `{username}` |
| POST | `/api/friends/respond` | yes | `{id,accept}` id from incoming list. |
| POST | `/api/friends/remove` | yes | `{username}` |
| POST | `/api/games` | yes | `{opponent,opponentRating,result:"win"\|"loss"\|"draw",mode,opening,moves,pgn}`. Bot games update Elo (K=32, floor 100), W/L/D, streak, peak. Returns `{ratingChange,user}`. |
| GET | `/api/leaderboard?limit=50` | – | Top players by rating (max 100). |

Sessions: random 32-byte token, stored SHA-256-hashed in D1, 30-day expiry.
Passwords: PBKDF2-SHA256, 100k iterations, per-user salt (WebCrypto).
All queries parameterized. No secrets in code (Google Client ID is public).

## Deploy (Cloudflare API, no wrangler needed)

1. Create D1 database `nord-chess-db`:
   `POST /accounts/{account_id}/d1/database {"name":"nord-chess-db"}`
   → note `result.uuid`.
2. Apply schema: `POST /accounts/{account_id}/d1/database/{uuid}/query`
   with `{"sql": "<contents of schema.sql>"}` (split per statement if needed).
3. Upload Worker `nord-chess-api`:
   `PUT /accounts/{account_id}/workers/scripts/nord-chess-api`
   multipart: `metadata` part
   `{"main_module":"index.js","compatibility_date":"2026-01-01","bindings":[{"type":"d1","name":"DB","id":"<uuid>"}]}`
   plus `index.js` part = `src/index.js` (type `application/javascript+module`).
4. Enable workers.dev subdomain for the script:
   `POST /accounts/{account_id}/workers/scripts/nord-chess-api/subdomain {"enabled":true}`
   (account subdomain must exist: `PUT /accounts/{account_id}/workers/subdomain`).
5. Verify `GET https://nord-chess-api.<subdomain>.workers.dev/api/health`.
6. Google login: add `https://nordchess.github.io` to Authorized JavaScript
   origins of the existing OAuth client, then wire the frontend to this API.

Alternatively with wrangler: fill `database_id` in `wrangler.toml`,
`wrangler d1 execute nord-chess-db --file schema.sql --remote`,
`wrangler deploy`.

## Tests

`node --check src/index.js` and `node test/helpers.test.js`
(phone normalization, Elo, username rules).
