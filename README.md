# Jangamavaani Signal Studio

**Jangamavaani** is a private, zero-signup 4-digit audio, video, watch-party, meme soundboard, and 3D game studio built on Cloudflare's ₹0 free tier (**Workers**, **Durable Objects**, **D1**, and **Workers AI**), **Three.js**, **Web Audio**, and **WebRTC**.

Created and engineered by **[Aadil SH (ASH)](https://jangamavaani.theskeletondoctorai.workers.dev/ash)** — *Software developer & creator of Jangamavaani — a ₹0 real-time 4-digit voice, meme, and 3D game studio built on Cloudflare Workers, Three.js, and WebRTC.*

- **Live App:** https://jangamavaani.theskeletondoctorai.workers.dev/
- **Creator Entity Home:** https://jangamavaani.theskeletondoctorai.workers.dev/ash
- **Launch Short (YouTube):** https://www.youtube.com/watch?v=bVhKBcwuqLs
- **YouTube:** https://www.youtube.com/@dr.skeletonai7 (`@dr.skeletonai7`)
- **Instagram:** https://www.instagram.com/dr_skeletonai/ (`@dr_skeletonai`)
- **GitHub:** https://github.com/theskeletondoctorai-svg/jangmavaani
- **LinkedIn:** https://www.linkedin.com/in/aadil-s-79a7a6457/
- **Dev.to:** https://dev.to/theskeletondoctoraisvg ([Technical Write-Up](https://dev.to/theskeletondoctoraisvg/how-i-built-a-3d-webrtc-hangout-studio-soundboard-chess-app-on-cloudflares-0-free-tier-5f91))
- **Product Hunt:** https://www.producthunt.com/@dr_skeleton ([Launch Page](https://www.producthunt.com/products/jangamavaani-signal-studio?launch=jangamavaani-signal-studio))

## Key Capabilities

- **4-Digit Ephemeral Guest Rooms (No Login):** Collision-safe numeric codes (`1000`–`9999`) coordinated by Cloudflare Durable Objects, adaptive peer-to-peer WebRTC voice/video, QR/Sync Pass sharing, dynamic link previews, per-IP brute-force rate limiting, and 15-minute automatic idle expiry.
- **Studio Mixer & Real-Time Voice FX:** Per-peer local volume sliders, individual mute toggles, and Web Audio Voice FX presets (*Studio Clean*, *Walkie-Talkie*, *Deep Radio*, *Echo Hall*, *Pitch Vibe*).
- **14+ Viral Meme Soundboard:** Bundled MP3 meme pads with keyboard shortcuts, custom clip uploads broadcast peer-to-peer, cooldown guardrails, and live stage banners showing who dropped each clip.
- **Watch Party, Shared DJ Queue & Lo-Fi Focus Radio:** Synced YouTube and local video playback with Vote-to-Skip queueing and auto-ducking ambient/lo-fi streams.
- **Collaborative Vector Blueprint Board & 5 Party Games:** Smoothed Bezier pen, shapes, text boxes, sticky notes, undo/redo, Draw & Guess, Impostor, Speed Trivia, Spin the Wheel, Polls/Hot Takes, and a Game Night Scoreboard with shareable recap cards.
- **3D Precision Hardware Chess:** Procedural Three.js Staunton pieces with full FIDE rules, solo sparring vs ASH AI, and live 1v1 room matches with spectators, Blitz clocks, and PGN copy.
- **Thermal Snap-Strip Booth:** Camera or gallery photo booth with monochrome, halftone, cyan-thermal, and edge-wireframe receipt rendering, tear/export PNG, and ephemeral room photo wall.
- **Squads & `@username` Messenger (Optional):** D1-backed accounts with DMs, Squad group chats, voice notes, photo sharing, avatars, reactions, pinning, 1-tap room invites, and Web Push pings.
- **Optional Goethe A1/A2 German Lab & AI Examiner:** Toggleable module for `de-DE` drills and *Sprechen* / *Schreiben* practice powered by Workers AI.

## ASH co-host and room games

Open ASH with **J** to switch themes, set a timer, create a room, open studio tools, or play a built-in sound. Personal ASH uses the existing AI providers. The client displays a cyan pill for each completed action.

In room chat, use `/ash` followed by a question of up to 150 characters. Everyone sees the answer. One request per room is allowed every ten seconds. Workers AI receives the prompt, participant count, up to eight recent chat messages with display names, active game names, and the Watch Party title. Private role assignments and game answers are excluded from the snapshot.

- `/ash impostor space travel` deals roles for a themed round with at least two players.
- `/ash trivia ocean life` starts five questions with the requester as host.
- In Impostor, Trivia, or Draw & Guess, enter **Custom Topic (AI)** and choose **Generate & play**. Impostor uses one custom pair. Draw offers two sets of three choices, then returns to the built-in bank. Failed generation uses built-in content.

The arena calls `POST /api/ash/game-pack` with `X-Room-Ticket` and a JSON body containing `mode` and `topic` (60 characters maximum). Success returns `{mode, pack, fallback: false}`. For hidden words the arena adds `X-Ash-Private: 1` and receives a single-use room handle instead of the pack. ASH chat and packs share the 1,500-request UTC daily limit. The two HTTP endpoints also share an 18-request per-IP budget.

## Stack (100% Free Tier)

- **Edge & Signaling:** Cloudflare Workers + Durable Objects (`RoomRegistryDO`, `RoomSessionDO`, `RateLimiterDO`, `UserHubDO`)
- **Database:** Cloudflare D1 (SQLite)
- **AI:** Cloudflare Workers AI for ASH, game packs and the optional examiner
- **Frontend:** Vite, TypeScript, Tailwind CSS, Three.js (`r174` WebGL2), WebRTC, Web Audio API, GSAP
- **Zero R2 · Zero paid SaaS required**

## Run Locally

Use Node.js 24 (or 22.15+ for the Node test hooks) from the repository root.

```sh
npm ci
npm run build
npm run dev:worker
```

The Worker serves the built app. For a split setup, keep Wrangler running and start `npm run dev` or `npm run preview` in another terminal. Vite forwards HTTP and WebSocket traffic under `/api` to `http://127.0.0.1:8787`. Set `JV_WORKER_ORIGIN` in the Vite process environment for another local port.

Keep TURN credentials in Worker secrets. Set `TURNIX_API_TOKEN` for the primary provider and `METERED_APP_NAME` plus `METERED_API_KEY` for failover. Only temporary relay credentials belong in browser responses.

Android release signing reads `JV_KS_PATH` (absolute path outside the project), `JV_KS_PASS`, `JV_KEY_ALIAS` and optionally `JV_KEY_PASS`. Without a path, release builds are unsigned. Exclude signing files and local credentials even when creating archives outside Git.

Type-check both frontend and Worker together:

```sh
npm run typecheck
```

Run tests:

```sh
node --experimental-strip-types --test tests/*.test.mjs
```

When running behind an HTTPS preview or reverse proxy, set `PUBLIC_ORIGIN` in `.dev.vars` (or Worker environment settings) to the exact browser-facing origin.

## Find the Fourth Digit

Use `/?hunt=122` or another three-digit prefix from `src/config/easterEggs.ts`. Keep leading zeroes. A room invite takes priority. Unknown or repeated hunt values leave the normal lobby in place.

Turn the TX–04 bezel, use the arrow keys or enter a digit in the fourth box. The first matching detent locks the dial and records the discovery locally. This works solo without a name, microphone, camera or room. Select **Back to studio** to leave the challenge.

## Eight-Signal Passport

After a discovery, open **⋯ → Signals found → Share Signal Passport**. The studio prepares a 1080 × 1350 PNG locally while the dialog opens. It uses the current callsign or **Operator**, masks long digit sequences and includes the public homepage without invite parameters. Supported browsers offer native file sharing. Otherwise the PNG downloads directly. Cancelling the share sheet leaves the file unsent.

## Studio Hardware Controls

| Control | Behavior |
| --- | --- |
| Rotary bezel | Focus a code slot and drag the outer ring (`36°` detents advance digits). Arrow keys turn a focused dial; flick to allocate a room code. |
| Generate new code | Click for a shareable code, or hold with a callsign entered to create and enter a room immediately. |
| Optical core | Tap for a CAD sonar wave. Successful room entry emits a Signal Mint confirmation wave. |
| Loupe & Blueprint | Hold `Shift` or toggle Loupe to inspect CAD edges; toggle Blueprint (`B`) for full wireframe mode. |
| Chassis finishes | Physical `Titanium`, `Carbon`, and `Ice Cyan` materials persisted locally. |
| Sync Pass | Export a `1080×1350` PNG invite card with room QR code and UTC timestamp. |
| Tap-to-Ping | Send normalized coordinate pings peer-to-peer over WebRTC data channels. |

## Author

Built by **Aadil SH (ASH)** — [jangamavaani.theskeletondoctorai.workers.dev/ash](https://jangamavaani.theskeletondoctorai.workers.dev/ash)
