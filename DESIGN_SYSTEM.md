# Jangamavani — World-Class Redesign & Design System Plan

> **Status:** Audit complete. Awaiting your `"go"` before editing any application, styling, Three.js, or Worker files.

---

## 1. Current Codebase Audit (`/Users/apple/Downloads/jangamavani`)

### What Is Preserved Intact
- **Cloudflare Worker & Durable Objects (`worker/index.ts`, `worker/room-do.ts`, `worker/rate-limit.ts`, `worker/security.ts`):**
  - `/api/health`, `/api/ice` (server-side TURN/STUN proxy), `/api/rooms`, `/api/rooms/join` (5-attempts/min rate limit), `/api/rooms/:code/ws` (WebSocket signaling + room-synced relays), 15-minute idle TTL.
  - Strict CSP (`default-src 'self'`), CORS allowlist, HSTS, `sitemap.xml`, `robots.txt`, `llms.txt`, Google verification files, and `WebApplication` + `FAQPage` JSON-LD (`en-IN`).
- **Procedural 3D Engine (`src/three/*`) & Web Audio (`src/audio/synth.ts`):**
  - Real-millimetre SDF + CCW Lathe geometry (`0.05 mm` bevels), dual `MeshPhysicalMaterial`, PMREM studio, 5-beat `CUES` (`hero` → `closeup` 1/12× → `apart` → `around` → `rebuild`), Blueprint `EdgesGeometry` toggle, adaptive FPS watchdog, `visibilitychange` pause, and `deviceMemory <= 2` / `prefers-reduced-motion` fallback.
  - Zero-asset `AudioSynth` (`tick`, `tap`, `lockIn`, `holdPulse`, `pop`, `error`) + `navigator.vibrate`.
- **Pink/Rose Check:** Already purged from `src/styles/main.css`, `index.html`, and `src/three/engine.ts`.

### Gaps Identified for the Redesign
1. **Typography & CSP:** `main.css` falls back to `Inter` / `Georgia` / `ui-monospace`. Because `worker/security.ts` enforces `default-src 'self'` (no external font origins), we will install **`@fontsource-variable/plus-jakarta-sans`** and **`@fontsource-variable/jetbrains-mono`** so fonts bundle locally with zero external network latency and full CSP/PWA offline compliance.
2. **Physical Light & Specular Glass:** `.studio-surface` currently uses flat `backdrop-filter: blur(12px)` and `1px solid var(--hairline)` without top-edge specular rim (`inset 0 1px 0 rgba(255,255,255,0.12)`), deep elevation shadow, cursor-reactive spotlight border glow, or a fixed SVG film-grain overlay (`opacity: 0.025`).
3. **Header & Above-the-Fold Hierarchy:** `.topbar` currently packs 5 controls in a full-width sticky bar and lacks a **live status pill** and a **direct Sound mute/unmute toggle** (currently hidden inside `settingsDialog`). On `#lobby`, the right-column preview card crowds the 3D centerpiece.
4. **GSAP + ScrollTrigger:** `gsap` is not yet installed. Headline reveals, OTP digit spring bounce, Idle/Connecting/Live dock transitions, and scroll-synced copy choreography currently rely on basic CSS class toggles.
5. **Preloader Readout:** `#loaderCurtain` lacks a `0–100%` studio shader-compilation progress indicator.

---

## 2. Art Direction & Design Tokens (Obsidian & Brushed Gold)

| Token | Value | Usage |
| :--- | :--- | :--- |
| `--bg-deep` / `--bg` | `#08090C` | Primary canvas & PWA theme-color |
| `--surface` | `rgba(18, 21, 28, 0.68)` | Elevated glass (`backdrop-filter: blur(18px) saturate(140%)`) |
| `--specular-rim` | `inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 20px 50px rgba(0, 0, 0, 0.45)` | Top specular highlight & ambient depth |
| `--hairline` | `rgba(255, 255, 255, 0.08)` | Subtle physical edges |
| `--ink` | `#F2F1ED` | Primary warm-alabaster ink (WCAG AA+ on `#08090C` and glass) |
| `--ink-muted` | `#8A909E` | Secondary telemetry & metadata (≥4.5:1 contrast verified) |
| `--accent` | `#D4A359` | Brushed gold primary CTA, active dial rim, focus glow |
| `--accent-hover` | `#E6BC75` | Hover glow & magnetic CTA highlight |
| `--cyan` | `#38BDF8` | Blueprint wireframe & callout leader lines |
| `--good` | `#10B981` | Live room & connection emerald |
| `--danger` | `#EF4444` | Alert crimson & invalid-code state |

- **Tactile Film Grain:** Fixed full-viewport inline SVG `feTurbulence` noise overlay (`opacity: 0.025`, `pointer-events: none`, `z-index: 40`) disabled when `prefers-reduced-motion: reduce`.
- **Typography Scale:**
  - **Display (`Plus Jakarta Sans`):** Hero `clamp(2.25rem, 4.6vw, 3.75rem)`, `letter-spacing: -0.03em`, `line-height: 1.05`, weight `700`.
  - **UI Body (`Plus Jakarta Sans`):** `16px` base (`>=16px` on all inputs to prevent iOS zoom).
  - **Precision Telemetry (`JetBrains Mono`):** `font-variant-numeric: tabular-nums` on 4-digit OTP boxes, live status pill, call duration, signal chip, and 3D callout specs.

---

## 3. Spatial Layout & Composition

- **Minimal Floating Glass Header:**
  - Centered/inset floating glass pill (`top: max(12px, env(safe-area-inset-top))`) containing:
    1. Crisp **Jangamavani** wordmark (`j` machined gold badge + wordmark).
    2. **Live Status Pill** (Idle `Ready · 4-digit E2EE` / Connecting gold pulse / Live emerald indicator).
    3. Compact **Sound** toggle (`#soundToggle`, syncs with `#sounds` & `localStorage['jv.sounds']`), **Blueprint** toggle (`B`), **Devices** icon button, and **Help** (`?`).
- **100dvh Hero Composition (`overflow-x: clip`):**
  - **Center Stage:** Fixed Three.js canvas (`fixed inset-0 z-0`) with the machined dial/transceiver framed asymmetrically right-of-center on desktop and upper-center on mobile so the object breathes without occlusion.
  - **Primary Interaction Dock:**
    - Desktop: Left editorial column with masked headline + concise subtitle + glass action dock (Name input, 4-box precision OTP dial with active gold glow & spring bounce, **Join Room** magnetic CTA, and **Hold-to-Connect** circular progress ring).
    - Mobile: Headline + open 3D centerpiece above, primary 4-digit dock + Hold-to-Connect ring anchored cleanly in the thumb zone (`48×48px` minimum targets, `env(safe-area-inset-bottom)` padding).
    - Pre-call mic/cam check collapsed into a compact inline capsule inside/below the dock (`Preview` drawer/card) so the first screen stays uncluttered.
- **Below the Fold:**
  - **5-Beat Scroll Storytelling (`#showcaseTrack`, `340dvh`):** Sticky glass beat rail + GSAP/scroll-driven copy panels synced cleanly with `cues.ts` and the two-column SVG leader-line exploded-view callouts.
  - **Editorial Feature Beats & FAQ Accordion (`#guide`):** Clean glass cards with cursor-reactive spotlight border glow, preserving all SEO/GEO copy and `<details>` FAQ markup.

---

## 4. Procedural 3D, GSAP Motion & Tactile Feedback

- **3D & Loader Curtain:**
  - Keep `JangamavaniThreeEngine` as the single dedicated Three.js controller, updating palette defaults to `#08090C` / `#D4A359` / `#E6BC75`.
  - Upgrade `#loaderCurtain` to display live `0% → 100%` boot stages (studio PMREM bake → geometry/materials → `compileAsync` shader precompile) before fading out smoothly with GSAP.
- **GSAP + ScrollTrigger (`gsap`):**
  - Masked line-by-line hero headline entrance (`yPercent: 100 → 0`, `power3.out`), skipped immediately under `prefers-reduced-motion`.
  - Per-digit spring physics on `.otp-box` entry/clear (`scale: 0.92 → 1.04 → 1`) + error shake on invalid code.
  - Smooth state choreography between **Idle**, **Connecting**, and **Live** (`#lobby` ↔ `#room`) without layout shifts.
  - Scroll-driven beat copy transitions synced with `ScrollTrigger` / scroll progress.
- **Micro-Interactions & Sound:**
  - Desktop cursor-reactive radial spotlight border (`--mx`, `--my`) on `.studio-surface` cards.
  - Magnetic hover response on `.btn-accent` desktop CTAs; crisp `transform: scale(0.97)` on active press across all buttons.
  - Web Audio mechanical clicks on each OTP digit, rising harmonic pulse on Hold-to-Connect, warm lock-in chord on room entry, header mute toggle, and `navigator.vibrate(10)` haptics.

---

## 5. Planned File Changes (Once Approved)

1. `package.json` — add `gsap`, `@fontsource-variable/plus-jakarta-sans`, `@fontsource-variable/jetbrains-mono`.
2. `index.html` — update `<meta name="theme-color" content="#08090C">`, add SVG film-grain overlay, 0–100% loader readout, floating glass header (with status pill + Sound toggle), uncluttered hero dock, and editorial below-the-fold layout (preserving all IDs/SEO/JSON-LD).
3. `src/styles/main.css` — import local `@fontsource-variable` fonts, update Obsidian & Brushed Gold tokens, specular rim glass, cursor spotlight glow, `48×48px` touch ergonomics, `100dvh` safe-area layout, and active-room glass polish.
4. `src/main.ts` — drive 0–100% loader progress, wire header Sound toggle, initialize GSAP motion & spotlight/magnetic micro-interactions, sync `#08090C` theme meta.
5. `src/ui/motion.ts` *(new)* — centralized GSAP + ScrollTrigger choreography, masked headline reveal, cursor spotlight tracker, magnetic CTA controller, and `prefers-reduced-motion` guard.
6. `src/ui/otp-input.ts` — trigger GSAP spring physics per digit and refined error shake.
7. `src/three/engine.ts` & `src/three/materials.ts` — align Obsidian/Gold/Hover tokens, expose boot stage progress callbacks for the 0–100% preloader, and keep all performance guardrails (`DPR <= 1.75`, FPS watchdog, `visibilitychange`, `deviceMemory <= 2`).
8. `public/manifest.json` — update `background_color` and `theme_color` to `#08090C`.

---

## 6. Verification Plan
- `npm run typecheck` and `npm run build` (zero TypeScript/Vite errors; inspect bundle chunks).
- Verify all `/api/*`, WebSocket signaling, 4-digit OTP, `sitemap.xml`, `robots.txt`, and strict CSP headers remain intact.
- Visual & interaction QA across desktop + mobile viewports (checking WCAG AA contrast, `48×48px` touch targets, `0` console errors, `prefers-reduced-motion`, and all 5 scroll beats).
