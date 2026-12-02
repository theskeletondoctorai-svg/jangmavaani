# Jangamavani — Phase 0 Full Audit & Security Scan

**Branch:** `upgrade/v2-secure-3d-mobile-geo` (branched from `upgrade/v2-3d-ui` at `f46e591`)  
**Local Repo:** `/Users/apple/Downloads/jangamavani`  
**Reference HTML:** `/Users/apple/Downloads/index (6).html`  
**Live URL:** `https://jangamavaani.theskeletondoctorai.workers.dev/`

---

## 1. Diff Summary (`jangamavani` vs. `index (6).html`)

- `main:index.html` (`d60e8c7`) vs. `/Users/apple/Downloads/index (6).html`: **0 diff lines** (byte-for-byte identical v1 baseline).
- Current `index.html` on `upgrade/v2-secure-3d-mobile-geo` vs. `index (6).html`: **3,112 diff lines** (modular Vite + TypeScript + Cloudflare Worker + Three.js v2 codebase).

---

## 2. Exposed Secrets, Credentials & Unsafe Patterns Found

| Severity | Location | Finding | Phase 1 Remediation |
| :--- | :--- | :--- | :--- |
| **High** | `src/net/rtc.ts:5-10` (and `index (6).html` baseline) | Hardcoded TURN credentials (`username: 'openrelayproject'`, `credential: 'openrelayproject'`) & external `turn:openrelay.metered.ca:443` / `stun:stun.l.google.com:19302` URLs directly in client bundle. | Remove hardcoded credentials/endpoints from `src/net/rtc.ts`. Fetch ICE servers from Worker `GET /api/ice`, reading secrets (`env.TURN_URL`, `env.TURN_USERNAME`, `env.TURN_CREDENTIAL`, or `env.METERED_API_KEY`) strictly from Worker environment / `wrangler secret put`. |
| **Medium** | `worker/index.ts` | No strict CORS origin enforcement, no JSON payload byte-size cap, and no response security headers (`CSP`, `HSTS`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`). | Add Worker security middleware enforcing strict CORS (`https://jangamavaani.theskeletondoctorai.workers.dev` + `localhost` dev), payload size limits, and full security headers on all `/api/*` and asset responses. |
| **Low** | `src/ui/lobby.ts:392`, `src/ui/room.ts:424`, `src/three/engine.ts:334` | Uses `.innerHTML` for chip/button/callout DOM construction. | Replace every `.innerHTML` call with safe DOM construction (`document.createElement`, `createElementNS`, `textContent`). |
| **Config** | `.gitignore` | `.dev.vars` is not explicitly listed in `.gitignore`. | Add `.dev.vars` and `.dev.vars.*` to `.gitignore` and provide exact `wrangler secret put` commands. |

---

## 3. Pink / Rose / Berry / Magenta Colour Occurrences Found

| File | Line(s) | Occurrence |
| :--- | :--- | :--- |
| `index.html` | `425–428` | `data-palette="berry"`, `#1B1122`, `#F2A7CC`, `"Plum velvet & rose"` |
| `src/main.ts` | `78` | `berry: '#1B1122'` |
| `src/three/engine.ts` | `425` | `berry: { chassis: '#2e1f36', dial: '#c4b1c7', bevel: '#f2a7cc', pip: '#f2a7cc', core: '#d47ca6', line: '#f2a7cc' }` |
| `src/styles/main.css` | `66–81` | `:root[data-theme="berry"]` (`#120B17`, `#1B1122`, `#271830`, `#342140`, `#FDF0F7`, `#CEB3CA`, `#9E829C`, `#F2A7CC`, `#EA7A8E`) |
| `src/styles/main.css` | `24, 43, 62, 100, 138` | Rose-tinted `--danger` tokens (`#DF717A`, `#E0707C`, `#E67787`, `#DF7B7E`, `#E27A84`) |

**Phase 3 Action:** Purge 100% of pink/rose/berry/magenta/fuchsia colours and standardize on **Dark Studio Obsidian & Brushed Gold** (`#090A0D` base, `rgba(18, 21, 28, 0.72)` glass with `backdrop-filter: blur(12px)`, `rgba(255,255,255,0.09)` hairline, `#F1F3F5` text, `#8E95A2` muted, `#D4A359` warm gold, `#38BDF8` cyan wireframe, `#10B981` live green, `#EF4444` danger).

---

## 4. Existing Worker Routes, Bindings & Features Inventory

- **Config (`wrangler.jsonc`):** `name: "jangamavaani"`, `main: "worker/index.ts"`, `compatibility_date: "2025-03-01"`, static assets `./dist` (`run_worker_first: ["/api/*"]`), SQLite-backed Durable Objects: `ROOM_REGISTRY` (`RoomRegistryDO`), `ROOM_SESSION` (`RoomSessionDO`), `RATE_LIMITER` (`RateLimiterDO`).
- **Routes (`worker/index.ts`):**
  - `GET /api/health`
  - `POST /api/rooms` (collision-safe 4-digit codes `1000–9999`, 15-min idle TTL)
  - `POST /api/rooms/join` (per-IP 5-failure/min HTTP 429 rate limiter)
  - `GET /api/rooms/:code/ws` (Hibernatable WebSocket signaling for up to 6 peers)
  - Static assets fallback (`env.ASSETS.fetch`)
- **Existing Frontend Features:** 4-box numeric OTP input, `?code=XXXX` deep link, SVG QR modal, Web Share API, recent rooms (`localStorage`), WebRTC mesh call (mic/cam/screen/flip/PTT/autoQuality/audioOnly/relayOnly), chat with replies/reactions/acks/photos/10s voice memos, Polls/Riddles/Truth&Dare, lazy-loaded Chess (`chess.js`), procedural Three.js Acoustic Transceiver + PMREM studio + 5-beat scroll cues + Blueprint toggle + Hold-to-Connect verb + Web Audio synth + PWA shell.

---

## 5. Mobile, PWA, Performance & SEO/GEO Issues Found

1. **Viewport & Safe Areas:**
   - `src/styles/main.css:695`: `.showcase-track` uses `min-height: 340vh` instead of `340dvh`.
   - `env(safe-area-inset-top)` is missing from `.topbar`, `dialog`, and `.sticky-hud-stage`.
2. **Touch Ergonomics & Input Zoom:**
   - Primary & dock tap targets are under `48x48px` (`.btn-glass` is `36px`, `.icon-btn` is `36x36px`, `.recent-chip` is `28px`, `.pin` is `32x32px`, `.phone-dock button` has no `min-height: 48px`).
   - `.dark-input` (`14px`) and `.chat-compose textarea` (`13px`) are below `16px`, triggering iOS Safari auto-zoom on focus.
   - `.hold-verb-btn` lacks `-webkit-touch-callout: none`.
   - Missing keyboard shortcuts (e.g., `M` mute, `V` video, `B` blueprint, `?` help) on desktop.
3. **Mobile GPU & Thermal:**
   - `src/three/engine.ts` does not pause the `requestAnimationFrame` loop on `document.visibilitychange` (`document.hidden`).
   - No `navigator.deviceMemory <= 2` low-power static fallback.
   - QR & Post-processing (`EffectComposer`/`UnrealBloomPass`/`OutputPass`/`ShaderPass`) are bundled eagerly in main JS rather than dynamically imported.
4. **PWA & SEO/GEO:**
   - Missing `<link rel="apple-touch-icon">` and theme color `#090A0D` in `index.html` and `public/manifest.json`.
   - Missing `<link rel="canonical">`, Open Graph & Twitter Card tags, semantic `<main>`/`<footer>` crawlable "How It Works" & FAQ sections, `WebApplication` + `FAQPage` JSON-LD (`inLanguage: "en-IN"`), `public/robots.txt`, `public/sitemap.xml`, and `public/llms.txt`.

---

## 6. Target File Plan (Phases 1–5)

- `.gitignore` — add `.dev.vars` and `.dev.vars.*`
- `worker/security.ts` — CORS middleware, payload cap, security headers (`CSP`, `HSTS`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`)
- `worker/index.ts` — wire security middleware + `GET /api/ice` server-side proxy + `/llms.txt`, `/robots.txt`, `/sitemap.xml` handling
- `src/net/api.ts`, `src/net/rtc.ts` — fetch ICE config from `/api/ice` (zero hardcoded credentials), keep exponential backoff & stats
- `src/styles/main.css` — purge all pink/rose/berry tokens; apply Dark Studio Obsidian (`#090A0D`) & Brushed Gold (`#D4A359`) + Cyan (`#38BDF8`), `dvh` sizing, `safe-area-inset-*`, `>=48px` tap targets, `>=16px` mobile inputs, `-webkit-touch-callout: none`
- `src/three/materials.ts`, `src/three/engine.ts` — purge pink palette, sync `#090A0D` / `#D4A359` / `#38BDF8`, add `visibilitychange` pause, `deviceMemory <= 2` low-power fallback, dynamic post-processing import, XSS-safe callout DOM
- `src/ui/lobby.ts`, `src/ui/room.ts`, `src/main.ts` — replace remaining `.innerHTML`, lazy-load QR (`src/ui/qr.ts`), add keyboard shortcuts, update PWA theme `#090A0D`
- `index.html` — update palette UI (no pink), add SEO meta/OG/Twitter/canonical tags, `apple-touch-icon`, `WebApplication` + `FAQPage` JSON-LD (`en-IN`), crawlable "How It Works" & FAQ sections
- `public/manifest.json`, `public/robots.txt`, `public/sitemap.xml`, `public/llms.txt`, `public/icons/apple-touch-icon.svg`

---

**Phase 0 Complete.** Awaiting your confirmation before starting **Phase 1 — Hide API Key & Security Hardening**.
