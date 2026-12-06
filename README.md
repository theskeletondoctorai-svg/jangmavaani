# Jangamavaani Signal Studio

Signal Studio is a private four-digit voice, video, chat, and German study workspace, created by **ASH**. The frontend uses Vite, TypeScript, Three.js, and Web Audio. Cloudflare Workers and Durable Objects allocate room codes and coordinate WebRTC connections.

## Run the complete app

Use Node.js 24 and run these commands from the extracted project directory.

```sh
npm ci
npm run build
npm run dev:worker
```

Open the URL Wrangler prints. The Worker serves the compiled frontend in `dist/`, room allocation, invite lookup, and WebSocket signaling. Run `npm run build` after editing the frontend. Type-check the frontend and Worker together with `npm run typecheck`.

For a physical phone, use the HTTPS preview or a secure deployment to exercise microphone access and native file sharing. For a local network layout check, run `npx wrangler dev --ip 0.0.0.0`.

When running Wrangler behind an HTTPS preview or reverse proxy, set `PUBLIC_ORIGIN` to the browser-facing origin in `.dev.vars`. For a hosted Worker, set the same variable in its environment. The Worker uses that exact origin for room requests and WebSocket signaling.

## Studio controls

| Control | Behavior |
| --- | --- |
| Rotary bezel | Focus a code slot, then drag the outer ring. Each 36° detent advances one digit. Arrow keys turn a focused dial. A fast flick allocates one code through the Worker. |
| Generate new code | Click for a shareable code. Hold with a callsign entered to create and enter a room. |
| Optical core | Tap for a CAD sonar wave. Successful room entry sends a green wave. |
| Loupe | Hold Shift and move over the instrument, or enable Loupe and drag. The lens shows model edges and a radial coordinate in millimetres with the nominal design tolerance. |
| Finishes | Titanium, Carbon, and Gold use physical materials. The selection is saved on the device. |
| Audio | The upper-right strip samples 24 frequency bands from interface sounds, the optional eight-second mic test, and active session audio. Expand the transceiver monitor in a room to see its response. |
| Assembly inspector | Open Hardware or the inspection link in the field guide. Scroll or move the slider through the five camera cues. |
| Sync Pass | Open QR after generating a code, or Invite inside a room. Download / Share Pass creates a 1080 × 1350 PNG with the room invite QR and UTC timestamp. A supported native file share sheet opens on demand. |
| Overclock | Enter 2026 or tap the wordmark five times quickly. Escape or the diagnostics badge exits. |
| Tap-to-Ping | With a peer connected, tap a call-stage surface or the ping button. A WebRTC data packet carries normalized coordinates to the other screen. |
| Rhythm relay | Open Signal Lab from the lobby or room. Tap eight pads to select notes or rests, set the tempo and stereo width, and play the score. The device remembers your pattern. Send to room delivers the score to connected peers. Each recipient can select Load & play. |
| Echo scope | Select Echo scope in Signal Lab. Sweep peers measures a round trip from this browser to each connected peer over WebRTC. The readout shows unanswered pulses after three seconds. Preview pulse lets you audition the instrument alone. |

## Renderer and network configuration

The production renderer is WebGL2 on Three.js r174. Its programmable materials mask the solid and edge passes in the same projected lens. A standalone WebGPU renderer entry measured 169 KB gzipped before the instrument code. Keeping WebGL2 also preserves the existing GLSL clipping path. Reduced-motion, low-memory, and graphics-unavailable clients use transparent renders of the same model. Pings and room-code generation continue to work in that mode.

The production Worker accepts `STUN_URL` and either `TURN_URL`, `TURN_USERNAME`, and `TURN_CREDENTIAL`, or a Metered configuration through `METERED_API_KEY` and `METERED_APP_DOMAIN`. Configure your own relay through Worker secrets for peers on restrictive networks. Local integration testing used an isolated TCP TURN relay.

## Verification

The production build and both TypeScript configurations passed. Browser checks covered a 1440 × 900 desktop, 390 × 844 touch input, retained finishes, both Overclock triggers, QR export, sonar, the X-ray lens, reduced motion, and low-memory rendering. The PNG was decoded back to its invite URL. Two isolated browser clients joined the same Worker-issued room and exchanged pings in both directions. Test microphone audio received by a peer drove its spectrum.

Desktop and touch-emulated clients also exchanged an edited eight-step score with matching notes, tempo, and stereo width. Echo scope measured a reply in both directions, including while the receiving instrument was closed. Opening and playing the lab in the lobby produced zero room API requests. A reverse-proxy check using the HTTPS preview origin confirmed room creation and two joins returned HTTP 200 and both signaling sockets upgraded successfully.

The visible WebGL2 studio loads approximately 170.7 KB of gzipped JavaScript and CSS, including Three.js. The uploaded site's equivalent bundles measured approximately 220.1 KB. The initial static path uses approximately 44.0 KB of gzipped JavaScript and CSS. The Signal Lab interface adds about 5.9 KB of gzipped JavaScript and CSS on first open. These figures exclude HTML, fonts, and images.

Physical Android vibration, native mobile share-sheet delivery, and handset frame rate require an on-device check.
