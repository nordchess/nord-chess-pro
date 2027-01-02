# Nord Chess Pro API

Cloudflare Worker + D1 backend for the static frontend at
https://nordchess.github.io/nord-chess-pro/ — accounts, Google login,
friends, public profiles, rating, leaderboard, and server-verified
XP/coins, daily missions, puzzles and shop. Free tier only.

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
| POST | `/api/login` | – | `{identifier,password}` identifier = email **or** phone. Generic error; rate-limited 10 tries / 15 min per identifier+IP. If 2FA is on: `{needs2fa:true,pendingToken}` instead of a session. |
| POST | `/api/login/2fa` | – | `{pendingToken,code}` code = 6-digit TOTP or a recovery code (single-use). Pending token valid 10 min, max 5 attempts. → `{token,user}`. |
| POST | `/api/google` | – | `{idToken}` verified RS256 vs Google JWKS, aud/iss/exp/email_verified checked. Existing/linked user → `{token,user,needsUsername:false}`. New user → `{needsUsername:true,pendingToken,profile}`. Google photo is stored in `google_picture` (see `migrations-google-photo.sql`) and becomes avatar unless a demo/character avatar was manually chosen; manual choice is never overwritten. |
| POST | `/api/google/complete` | – | `{pendingToken,username,phone?,birthday?}` → `{token,user}`. Pending token valid 15 min. |
| GET | `/api/me` | yes | `{user}` private profile, incl. `googlePicture,googleLinked` and progression: `xp,coins,level` (`floor(xp/300)+1`), `levelXp,xpForNextLevel,puzzleRating,dailyStreak,ownedItems,avatarFrame,lastDaily`. |
| POST | `/api/logout` | yes | Invalidates the session token. |
| POST | `/api/change-password` | yes | `{currentPassword,newPassword}`; other sessions invalidated. Google-only accounts may set a first password. |
| POST | `/api/account/contact` | yes | `{email,phone,currentPassword}` edit email/phone; current password required when one is set; uniqueness checked. → `{user}`. |
| POST | `/api/account/birthday` | yes | `{birthday}` `YYYY-MM-DD` or `""` to clear. Private, never public. → `{user}`. |
| POST | `/api/account/2fa/setup` | yes | Starts TOTP setup → `{secret,otpauthUrl}` (manual key + authenticator link). |
| POST | `/api/account/2fa/enable` | yes | `{code}` verifies setup code, turns 2FA on → `{ok,recoveryCodes[8],user}`. Recovery codes shown once, stored SHA-256-hashed. |
| POST | `/api/account/2fa/disable` | yes | `{currentPassword,code}` password (when set) + TOTP/recovery code required. |
| GET | `/api/sessions` | yes | Active sessions: `{sessions:[{id,device,createdAt,lastActiveAt,current}]}` device from User-Agent. |
| POST | `/api/sessions/revoke` | yes | `{id}` revoke one other session, or `{allOthers:true}`. Current session cannot be revoked here. |
| GET | `/api/profile/:username` | – | Public profile only: displayName, username, avatar, rating, peak, wins/losses/draws, games, winRate, streak, xp, coins, level, puzzleRating, dailyStreak, ownedItems, avatarFrame, friendsCount, likes, likedByMe, bio, status, joined, recentGames. Never email/phone/birthday. |
| POST | `/api/profile/:username/like` | yes | Toggle a profile like (one per player, own profile rejected) → `{ok,liked,likes}`. Needs `migrations-profile-likes.sql`; pre-migration returns 503 and counts read as 0. |
| POST | `/api/account/google-photo` | yes | `{idToken}` verified Google token matching the account (same `google_sub` or email) → stores `google_picture`, sets it as avatar, returns `{user}`. |
| POST | `/api/profile/update` | yes | `{displayName?,bio?,status?,avatar?}` avatar = demo id (e.g. `"owl"`) or `https://` photo URL. |
| GET | `/api/search?username=` | yes | Prefix search, each result has `relation`: self/friend/requested/incoming/none. |
| GET | `/api/friends` | yes | `{friends,incoming,outgoing}` with avatar, rating, online flag. |
| POST | `/api/friends/request` | yes | `{username}` |
| POST | `/api/friends/respond` | yes | `{id,accept}` id from incoming list. |
| POST | `/api/friends/remove` | yes | `{username}` |
| POST | `/api/games` | yes | `{opponent,opponentRating,result:"win"\|"loss"\|"draw",mode,opening,moves,pgn}`. Bot games update Elo (K=32, floor 100), W/L/D, streak, peak. Server awards XP/coins for bot/online games (win 30/20, draw 15/10, loss 10/5; local/dual none, no daily cap). Returns `{ratingChange,rewards:{xp,coins},user}`. |
| GET | `/api/missions` | yes | `{day,missions,user}`. Today's (UTC) missions with server-computed progress: `play1` Play 1 Game +20XP, `winbot` Win vs a Bot +30XP/+20 coins, `play3` Play 3 Games +40XP, `puzzle` Solve Daily Quest +40XP. Each: `{id,title,description,xp,coins,reward,progress,target,completed,claimed,claimable}`. Progress from today's `games` (local/dual excluded) and `puzzle_results`. |
| POST | `/api/missions/claim` | yes | `{missionId}` (`play1`/`winbot`/`play3`/`puzzle`; `play_3`-style aliases accepted). Progress re-verified server-side: incomplete → 400, already claimed today → 409. Awards XP/coins with the claim row in one batch. → `{ok,missionId,rewards,day,missions,user}`. |
| POST | `/api/puzzles/result` | yes | `{puzzleId,solved,daily}`. Puzzle rating +12 solved / −8 failed (clamped 100–3000). Daily solve: streak +1 if yesterday was the last daily, else reset to 1, +40XP/+15 coins once per day (repeat same-day daily solves earn 0). → `{ok,rewards,puzzleRating,puzzleRatingChange,dailyStreak,user}`. |
| GET | `/api/puzzles/tower` | yes | Puzzle Tower progress + rewards → `{levels:[{level,puzzleId,stars}],unlockedLevel,totalStars,totalLevels,levelsCleared,milestones:[{milestone,coins,xp,title,claimed,claimable}]}`. Needs `migrations-puzzle-tower.sql` + `migrations-puzzle-tower-rewards.sql`; pre-migration reads empty/unclaimed with `migrationRequired:true`. |
| POST | `/api/puzzles/tower/complete` | yes | `{level,puzzleId,stars}` level 1–50 (5 floors), stars 1–3. Sequential: previous level must be cleared (409 otherwise). Best stars kept. Rewards (atomic with progress, claim-row guarded): first clear only: coins = 8 + floor×4 + stars×3 (Floor 1: 15/18/21, Floor 5: 31/34/37), XP 15+(floor−1)×5+(stars−1)×10; replays pay 0. Chests every 10 auto-claim once: 10 +150/+100, 20 +200/+150, 30 +250/+200, 40 +300/+250, 50 Crown +500/+400. Levels 1–38 keep their puzzles, so old progress carries over; an old 38-crown claim never re-pays. → `{ok,level,stars,previousStars,bestStars,firstClear,reward,milestoneRewards,totalReward,user,levels,unlockedLevel,totalStars,totalLevels,levelsCleared,milestones}`. Pre-rewards-migration saves progress with zero reward + `migrationRequired:true`; pre-tower-migration returns 503. Coins spend in the Store. |
| POST | `/api/puzzles/tower/milestone/claim` | yes | `{milestone}` one of 10/20/30/40/50. Claims a reached-but-unclaimed chest once (e.g. progress from before rewards existed). Unknown → 404, not reached → 400, already claimed → 409, pre-migration → 503. → `{ok,milestone,reward:{coins,xp,title},user,...tower}`. |
| GET | `/api/shop` | yes | `{shop,user}` catalog with `price`/`coins` and per-user `owned` flags. |
| POST | `/api/shop/buy` | yes | `{itemId}` server-side catalog (below). Unknown → 404, already owned → 409, insufficient coins → 400. Deducts coins, adds to `ownedItems`. → `{ok,item,shop,user}`. |
| POST | `/api/profile/frame` | yes | `{frame}` equip an owned avatar frame, or `null`/`""` to clear. Unknown/non-frame → 404, not owned → 403. → `{ok,user}`. |
| GET | `/api/leaderboard?limit=50` | – | Top players by rating (max 100), each incl. `xp` and `level`. |

Shop catalog (coins): board themes `platinum-ice` 150, `marble-palace` 250,
`neon-night` 300, `emerald-pro` 200, `walnut-wood` 200, `royal-amethyst` 350;
piece styles `cobalt` 120, `neon` 220, `outline` 180, `silver-frost` 300;
avatar frames `platinum-frame` 200, `cobalt-frame` 150, `diamond-frame` 400.
New accounts start with 0 XP, 100 coins, puzzle rating 800.

Sessions: random 32-byte token, stored SHA-256-hashed in D1, 30-day expiry,
with device label + last-active time for "Where You're Logged In".
Two-factor: TOTP (HMAC-SHA1, 30s step, ±1 window) enforced on password
**and** Google login via a pending-2FA token; 8 single-use recovery codes
stored hashed. The TOTP secret itself is stored in D1 (no server encryption
key is configured), so database access would expose it — same trust level
as the rest of the account data.
Existing databases: apply `migrations-2fa.sql` and `migrations-parity.sql`
**before** deploying the updated Worker (fresh installs get everything from
`schema.sql`). The Worker also tolerates a pre-parity-migration database:
user payloads fall back to progression defaults, games still record (with
zero rewards), `GET /api/missions` still answers, and the new write
endpoints return 503 until the migration is applied — login never breaks.
Mission/puzzle "today" is the UTC day. Note the puzzle mission counts any
puzzle solved today (`puzzle_results` has no daily flag column).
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

`node --check src/index.js`, `node test/helpers.test.js`
(phone normalization, Elo, username rules, RFC 4226 TOTP vectors, recovery
codes), `node test/account.test.js` (full signup → contact/birthday edit
→ 2FA enable → login challenge → recovery code → sessions revoke → disable
simulation against the real fetch handler with a fake D1) and
`node test/parity.test.js` (game XP/coin rewards, mission verify +
double-claim reject, puzzle daily streak/reward-once, shop
insufficient/owned/success, avatar frame, leaderboard xp/level,
pre-migration tolerance — same fake-D1 style).

## Message box (migrations-inbox.sql)

Apply `migrations-inbox.sql` before deploying a Worker with these routes.
Pre-migration: `GET /api/inbox` returns empty lists with
`migrationRequired:true`; claim/read/report return 503. Notification
creation (friend request/accept, profile like, challenge, tower
milestone) silently no-ops pre-migration so those flows never break.

- `GET /api/inbox` (auth) → `{gifts, notifications, reports:[{username,reason,status,createdAt}], unread,
  unclaimedGifts, user}`. Seeds once per account: Welcome Gift
  (+100 coins/+50 XP) + welcome notification; Daily Gift per UTC day
  (+25/+10); Puzzle Tower milestone bonus gifts every 10 cleared
  (+50/+25) and 50 (+250/+100).
- `POST /api/inbox/gifts/:id/claim` (auth) → atomically flips
  `claimed_at` then pays coins/XP once; already claimed → 409,
  unknown → 404. Returns `{gift, reward, user}`.
- `POST /api/inbox/gifts/send` (auth) `{username, coins}` 1–10000 → deducts sender (balance-guarded), creates an unclaimed gift + notification for the friend. Self → 400, unknown → 404, insufficient → 400.
- `POST /api/inbox/notifications/read` (auth) `{id}` or `{all:true}`
  → `{ok, unread}`.
- `POST /api/inbox/challenge-notify` (auth) `{username, roomCode}` →
  creates a challenge notification for that player with
  `action:"room:<code>"`.
- `POST /api/report` (auth) `{username, reason, details}` with reason
  `cheating|abuse|spam|other` → 201; self → 400, unknown player →
  404, same reporter/target/reason within 24h → 409. Stored in
  `player_reports` with `status:'open'`; reported player is not notified.

Notification types: `system`, `gift`, `friend_request`,
`friend_accepted`, `profile_like`, `challenge`, `tower_milestone`.
Actions: `gifts`, `friends`, `puzzles`, `profile:<username>`,
`room:<code>`.
