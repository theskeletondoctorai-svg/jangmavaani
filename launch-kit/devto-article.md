---
title: How I Built a 3D WebRTC Hangout Studio, Soundboard & Chess App on Cloudflare's ₹0 Free Tier
published: true
description: Zero-signup 4-digit rooms, real-time Voice FX, 14 meme pads, 3D Hardware Chess, Blueprint Board, Watch Party, and Thermal Snap-Strip — built on Cloudflare Workers, Durable Objects, D1, and Three.js at ₹0/month.
tags: cloudflare, webdev, webrtc, threejs
canonical_url: https://jangamavaani.theskeletondoctorai.workers.dev/
cover_image: https://jangamavaani.theskeletondoctorai.workers.dev/og-card.png
---

Most hangout apps force friends through sign-up walls, bloated installs, or paid hosting tiers just to hop on a quick call and mess around.

I'm **Aadil SH (ASH)** — software developer & creator of **[Jangamavaani](https://jangamavaani.theskeletondoctorai.workers.dev/)** — a **₹0 real-time 4-digit voice, meme, and 3D game studio** built on **Cloudflare Workers**, **Durable Objects**, **D1**, **Three.js**, and **WebRTC**.

Here is the quick launch short showing it live:
**[Watch the Jangamavaani Launch Short on YouTube](https://www.youtube.com/watch?v=bVhKBcwuqLs)**

---

## What It Does (Zero Login Required)

1. **4-Digit Ephemeral Rooms (`1000`–`9999`)** — Enter a callsign and four digits (or open a `?code=XXXX` link or QR Sync Pass). Rooms expire automatically after 15 minutes of inactivity.
2. **Real-Time Voice FX & Studio Mixer** — Peer-to-peer WebRTC voice/video paired with per-peer volume sliders (`0%`–`150%`) and live Web Audio Voice FX presets (*Studio Clean*, *Walkie-Talkie*, *Deep Radio*, *Echo Hall*, *Pitch Vibe*).
3. **14+ Viral Meme Soundboard** — Trigger bundled MP3 meme pads (`Faaah`, `Vine Boom`, `Anime Wow`, `Are Baap Re`, and more) with keyboard shortcuts, anti-spam cooldowns, custom clip uploads, and floating stage banners.
4. **3D Precision Hardware Chess & 5 Party Games** — Procedural Three.js Staunton pieces with full FIDE rules (solo vs ASH AI or live 1v1 with spectators and Blitz clocks), plus *Draw & Guess*, *Impostor*, *Speed Trivia*, *Spin the Wheel*, and *Polls*.
5. **Collaborative Vector Blueprint Board** — Shared canvas with Bezier pen, lines, arrows, rectangles, circles, text boxes, sticky notes, undo/redo, and thermal-strip export.
6. **Watch Party, Shared DJ Queue & Lo-Fi Focus Radio** — Synced YouTube and local video playback with Vote-to-Skip queueing and auto-ducking focus streams during soundboard drops.
7. **Thermal Snap-Strip Booth** — Dithered B&W / halftone / cyan-thermal receipt photo booth with printable/downloadable strips.
8. **Optional Squads & Goethe A1/A2 German Lab** — Optional `@username` D1 accounts for persistent Squad group chats, voice notes, 1-tap room invites, Web Push pings, and a toggleable Goethe German AI examiner powered by Workers AI.

---

## Architecture: How It Stays ₹0/Month

| Layer | Technology | Role |
| --- | --- | --- |
| Edge API & Static Assets | Cloudflare Workers | Serves Vite bundle with strict CSP, security headers, dynamic OG previews |
| Room Signaling & State | Durable Objects (`RoomRegistryDO`, `RoomSessionDO`, `RateLimiterDO`, `UserHubDO`) | Collision-safe 4-digit codes, WebSocket signaling, party game state, rate limiting |
| Optional Persistence | Cloudflare D1 (SQLite) | `@username` accounts, Squads, DMs, chess/German progress |
| Optional Grading | Cloudflare Workers AI | Goethe A1/A2 *Sprechen* / *Schreiben* practice |
| Media & Audio | WebRTC P2P + Web Audio API | Direct voice/video mesh, live FX chains, soundboard mixing |
| 3D Rendering | Three.js `r174` (WebGL2) | Machined TX–04 Acoustic Transceiver hero & 3D Staunton chess |

No R2 bucket, no separate Node WebSocket server, and no external database subscriptions.

---

## Try It Free & Follow Along

- **Live App:** [jangamavaani.theskeletondoctorai.workers.dev](https://jangamavaani.theskeletondoctorai.workers.dev/)
- **Creator Home:** [Aadil SH (ASH) — /ash](https://jangamavaani.theskeletondoctorai.workers.dev/ash)
- **Launch Short:** [Watch on YouTube](https://www.youtube.com/watch?v=bVhKBcwuqLs)
- **YouTube:** [@dr.skeletonai7](https://www.youtube.com/@dr.skeletonai7)
- **Instagram:** [@dr_skeletonai](https://www.instagram.com/dr_skeletonai/)
- **Source Code:** [GitHub — jangmavaani](https://github.com/theskeletondoctorai-svg/jangmavaani)

If you test it with friends, drop a comment with which Voice FX preset or meme pad broke your call first.
