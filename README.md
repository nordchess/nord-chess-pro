# Nord Chess Pro

A free chess game you can play right in your browser — no install, no download.
Challenge rated bots, play a friend on the same device, or create an online room
and invite a friend with a room code.

**Play now:** https://waliedhossain576-arch.github.io/nord-chess-pro/

## Features

- **Rated bots** — five opponents from Frost Cub (400) to Nord King (2100),
  each with its own playing strength and personality
- **Online play** — create a room, share the code, and play a friend live
  with move sync, clocks, chat, draw and rematch offers
- **Friends** — claim a unique username, search players, send friend
  requests, and challenge friends directly
- **Local duel** — two players on one device
- **Your profile** — rating, win streak, league, game history with accuracy,
  opening names, and PGN/FEN export
- **Game tools** — evaluation bar, hints, live analysis against bots,
  move-by-move review, and smooth piece animations
- **Time controls** — Bullet, Blitz, Rapid, and Unlimited, with increments
- **Board themes** — eight board styles, Cobalt Sport by default
- **Mobile friendly** — designed for phones first, works great on desktop too

## How to play

1. Open the link above in any modern browser.
2. Pick a mode: **Bot**, **Online**, or **Friend** (local duel).
3. Against a bot, choose your opponent, side, and time control, then start.
4. Online, tap **Create Room** and send the room code to your friend —
   they open the same link and join with the code.
5. Set your username in your profile so friends can find and challenge you.

Your rating, history, and friends are saved in your browser on your device.

## Tech

- Single-file HTML/CSS/JavaScript — no build step, no dependencies
- Hand-written chess engine (alpha-beta search with quiescence) for the bots
- Online rooms run over MQTT-over-WebSocket public brokers
- Hosted free on GitHub Pages

## Roadmap

- Accounts with Google sign-in and a real backend, so your profile,
  rating, and friends follow you across devices
- Facebook sign-in
- Puzzles, daily challenge, leaderboard, and tournaments
- Own domain

## Privacy & Terms

- [Privacy Policy](privacy.html)
- [Terms of Service](terms.html)

Made with care in Bangladesh.
