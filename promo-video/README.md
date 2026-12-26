# Jangamavaani Launch Promo Video Pipeline

Self-contained, 100% free video pipeline strictly isolated inside `promo-video/` (excluded from `dist/`, `tsconfig*.json`, `wrangler.jsonc`, and Cloudflare Worker bundles).

## Outputs
- `out/jangamavaani-reel-9x16.mp4` — `1080×1920`, `30 fps`, H.264 (`yuv420p`) + AAC stereo (`-14 LUFS`), `34.0s` (Instagram Reels & YouTube Shorts)
- `out/jangamavaani-youtube-16x9.mp4` — `1920×1080`, `30 fps`, H.264 (`yuv420p`) + AAC stereo (`-14 LUFS`), `34.0s` (YouTube)

## Prerequisites (zero paid services)
- Python 3 with `playwright` and `numpy`
- Playwright Chromium (`python3 -m playwright install chromium`)
- `ffmpeg` and `ffprobe`
- Main repo `dist/` built (`npm run build` in repo root)

## Usage
```bash
cd promo-video
npm run capture      # Capture 2× DPR real Jangamavaani UI views (non-invasive route/WS mocks)
npm run audio        # Synthesize copyright-free beat + mix public/audio/memes/* -> -14 LUFS
npm run render       # Render both 9:16 Reel and 16:9 YouTube MP4s
npm run verify       # ffprobe checks, loudness audit, 6 thumbnails + magenta pixel audit
```

Or run end-to-end:
```bash
npm run all
```
To capture from the live production URL instead of local `vite preview`:
```bash
JV_REMOTE_URL=https://jangamavaani.theskeletondoctorai.workers.dev/ npm run capture
```
To inspect Instagram Reels / YouTube Shorts safe zones in a browser:
Open `composer/index.html?format=reel&safezone=1&t=6` over a local static server.
