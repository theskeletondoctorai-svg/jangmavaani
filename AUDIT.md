# Jangamavani — Phase 0 Codebase Audit & Upgrade Plan

**Branch:** `upgrade/v2-3d-ui` (branched from `main` at `d60e8c7`)  
**Local Repo:** `/Users/apple/Downloads/jangamavani`  
**Reference HTML:** `/Users/apple/Downloads/index (6).html`  
**Live Deployment:** `https://jangamavaani.theskeletondoctorai.workers.dev/`

---

## 1. Repository & Sync Findings

1. **Local Folder vs. GitHub Repo:**  
   `/Users/apple/Downloads/jangamavani` was initially empty and has been initialized by cloning `https://github.com/theskeletondoctorai-svg/jangmavaani.git` and checking out `upgrade/v2-3d-ui`.
2. **GitHub Repo vs. `index (6).html`:**  
   The GitHub repo currently contains a single file (`index.html`, 244,788 bytes, 2,499 lines) which is **100% byte-for-byte identical** to `/Users/apple/Downloads/index (6).html` (0 diff lines).
3. **GitHub Repo vs. Live Workers Deployment (`version: "1.2-web"`):**  
   The live site (`2,250,805` bytes) is a newer standalone HTML build not yet pushed to GitHub. It adds:
   - **In-room Chess (`chessDialog`):** `chess.js 1.4.0` + `ChessRules` Web Worker bot, peer challenges (`chessOffer`, `chessAccept`, `chessDecline`, `chessMove`, `chessAck`, `chessEnd`, `chessProbe`, `chessStart`), difficulty levels, move log, promotion modal, and sound toggle.
   - **Mobile Phone Dock:** `phoneMic`, `phoneCam`, `phoneHold`, `phoneLeave`, `phonePttToggle`, `phoneReact`, `phoneUnread`, plus `AndroidApp` bridge hook.
   - **Call Quality & Privacy Controls:** `autoQuality`, `audioOnly`, `relayOnly` (TURN-only `iceTransportPolicy`), `deploymentConfig` JSON block, `serviceStatus`, `relayStatus`.
   - **PWA Update/Install Hooks:** `installApp`, `updateNotice`, `applyUpdate`, `./sw.js` registration (currently `/sw.js`, `/manifest.json`, `/manifest.webmanifest` all return `404` on live).
   - **Embedded Base64 Media:** 5 base64 PNG/GIF assets inflating the HTML to ~2.25 MB.

---

## 2. Current Architecture Inventory

| Layer | Current State | Notes / Gaps |
| :--- | :--- | :--- |
| **Build & Tooling** | None (single static `index.html`) | No `package.json`, no Vite/TypeScript, no `wrangler.toml` / `wrangler.jsonc`. `node`/`npm`/`npx` exist; `wrangler` will be added as a devDependency. |
| **Backend / Worker** | None (Static Assets only) | No API routes (`/api/*`), no Durable Objects, no KV namespaces, no WebSocket/signaling server. |
| **Signaling & WebRTC** | Embedded PeerJS `1.5.5` (`0.peerjs.com`) + STUN/TURN | Slots `1..6` claimed sequentially via deterministic IDs (`jv3-<code>-<slot>`). Hardcoded Google STUN + `openrelay.metered.ca` TURN credentials. |
| **Room Codes** | Client-only string (`clean()` up to 32 chars, min 3) | `randomCode` generates 14 hex chars (7 random bytes). Uses `?room=` query param. No server collision checks, no TTL expiry, no rate limiting. |
| **Frontend Features** | Lobby + Live Room (up to 6 peers) | Pre-join mic/cam preview, device selector + 8s mic test, video grid + pin, speaking ring meter, PTT (Space / hold), screen share, front/back camera switch, encrypted-free WebRTC data-channel chat with replies, reactions, 10s voice memos, photo upload, room activities (Polls, Riddles, Truth/Dare), 6 color themes, QR code invite (`qrcode-generator`). |
| **Unused / Bugs** | Minor dead code & fragility | - `legacySendChat()` (L2426) is unused dead code.<br>- Deterministic PeerJS IDs (`jv3-XXXX-1..6`) with 4-digit codes on public `0.peerjs.com` would collide globally without a Worker room-token registry.<br>- `/manifest.json` & `/sw.js` 404 on live.<br>- No exponential-backoff reconnect for signaling/network drops on mobile.<br>- No `overflow-x: clip` 3D canvas architecture. |

---

## 3. Target File Structure Plan (Phases 1–4)

```text
jangamavani/
├── AUDIT.md
├── package.json                  # Vite + TypeScript + Tailwind + three + wrangler (devDep)
├── tsconfig.json
├── vite.config.ts
├── wrangler.jsonc                # Cloudflare Workers Static Assets + Durable Objects + KV/RateLimit
├── index.html                    # Lean shell (overflow-x: clip, loader curtain, HUD root)
├── public/
│   ├── manifest.json             # PWA manifest (icons, standalone display, theme #0A0B0E)
│   ├── sw.js                     # Offline shell caching & update lifecycle
│   └── icons/                    # Optimized SVG/PNG app icons (no 2MB inline base64)
├── worker/
│   ├── index.ts                  # Worker router: /api/rooms (POST/GET), /api/rooms/:code/ws, rate-limiter, static assets fallback
│   ├── room-do.ts                # RoomRegistry & RoomSession Durable Objects (4-digit code collision check, 15-min idle TTL, WebSocket signaling / peer slot coordination)
│   └── rate-limit.ts             # Per-IP sliding window (max 5 failed join attempts/min -> HTTP 429 + Retry-After)
└── src/
    ├── main.ts                   # App bootstrap, shader precompile curtain, PWA registration
    ├── styles/
    │   └── main.css              # Dark-studio obsidian HUD (#0A0B0E), glassmorphism, OTP inputs, blueprint theme sync
    ├── audio/
    │   └── synth.ts              # Zero-file Web Audio API synthesizer (clicks, lock-in tones, pop chimes, filtered noise bursts) + Vibration API
    ├── three/
    │   ├── engine.ts             # Single Three.js controller class (fixed inset-0 z-0 canvas, single simulation clock, MSAA HDR -> Bloom -> ACES -> Grain, adaptive DPR/FPS)
    │   ├── geometry.ts           # Real-mm procedural SDF + Marching Squares + 0.05mm beveled ExtrudeGeometry & CCW LatheGeometry (Acoustic Transceiver / Precision Dial)
    │   ├── materials.ts          # Boot-generated anisotropic brushed textures, dual [satinFace, polishedEdge] MeshPhysicalMaterial, env-only glass
    │   ├── studio.ts             # Offscreen PMREM photo studio (key softbox + 2 edge strip lights, cursor/tilt environmentRotation)
    │   ├── cues.ts               # 5-beat physical-mm camera script (hero -> closeup [1/12 slow-mo] -> apart -> around -> rebuild) + staggered exploded callouts + Blueprint wireframe toggle
    │   └── hold-verb.ts          # Hold-to-Power-Up / Connect circular progress ring (unlocks Web Audio + DeviceOrientation tilt)
    ├── net/
    │   ├── api.ts                # 4-digit room creation/validation client, ?code=XXXX (and legacy ?room=) deep-link parser
    │   └── rtc.ts                # WebRTC mesh + resilient Worker WebSocket/PeerJS signaling with exponential backoff, RTT stats, auto-quality & relay-only support
    ├── ui/
    │   ├── otp-input.ts          # 4-box numeric OTP input (auto-advance, backspace jump, 4-digit paste, auto-submit)
    │   ├── qr.ts                 # Inline SVG QR code generator + Web Share API + Copy Code/Link
    │   ├── lobby.ts              # Dark-studio HUD lobby, recent rooms history (localStorage), pre-call device preview
    │   ├── room.ts               # In-room HUD, thumb-zone mobile controls, status pill, chat/replies/reactions/voice memos/photos, activities
    │   └── chess.ts              # Modularized Chess game dialog + Web Worker AI (preserved from live v1.2-web)
    └── types.ts                  # Shared state & packet types
```

---

## 4. Phase Execution Gate

- **Phase 0 Complete:** Safety branch `upgrade/v2-3d-ui` created and `AUDIT.md` written.
- **Awaiting User Approval** before starting **Phase 1 (4-Digit Code System & Backend Hardening)**.
