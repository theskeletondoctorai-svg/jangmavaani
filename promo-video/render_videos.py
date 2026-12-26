#!/usr/bin/env python3
"""
Deterministic frame-by-frame motion-graphics renderer for Jangamavaani Launch Promo.

Uses Playwright Chromium (Metal hardware WebGL/CSS3D on macOS) to render each exact
frame `window.setFrame(frame, fps)` and pipes high-quality JPEG/PNG frames straight
into FFmpeg to produce crisp, social-ready H.264 (yuv420p) + AAC stereo MP4s:

  - promo-video/out/jangamavaani-reel-9x16.mp4     (1080x1920, 30fps, ~34s)
  - promo-video/out/jangamavaani-youtube-16x9.mp4  (1920x1080, 30fps, ~34s)
"""

from __future__ import annotations

import argparse
import functools
import http.server
import os
import socketserver
import subprocess
import sys
import threading
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

PROMO_DIR = Path(__file__).resolve().parent
OUT_DIR = PROMO_DIR / "out"
CACHE_DIR = PROMO_DIR / ".cache"
AUDIO_WAV = CACHE_DIR / "promo_mix_lufs14.wav"

FPS = 30
DURATION = 34.0
TOTAL_FRAMES = int(FPS * DURATION)


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def start_static_server(directory: Path) -> tuple[socketserver.TCPServer, int]:
    handler = functools.partial(QuietHandler, directory=str(directory))
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def render_variant(mode: str, fps: int, duration: float, crf: int = 18) -> Path:
    assert mode in ("reel", "yt")
    if not AUDIO_WAV.exists():
        raise FileNotFoundError(f"Mastered audio missing: {AUDIO_WAV} (run build_audio.py first)")

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    width, height = (1080, 1920) if mode == "reel" else (1920, 1080)
    out_name = "jangamavaani-reel-9x16.mp4" if mode == "reel" else "jangamavaani-youtube-16x9.mp4"
    out_path = OUT_DIR / out_name
    total_frames = int(round(fps * duration))

    httpd, port = start_static_server(PROMO_DIR)
    url = f"http://127.0.0.1:{port}/composer/index.html?format={mode}"

    ffmpeg_cmd = [
        "ffmpeg", "-y",
        "-f", "image2pipe",
        "-vcodec", "mjpeg",
        "-framerate", str(fps),
        "-i", "-",
        "-i", str(AUDIO_WAV),
        "-map", "0:v:0",
        "-map", "1:a:0",
        "-c:v", "libx264",
        "-preset", "medium",
        "-crf", str(crf),
        "-profile:v", "high",
        "-level", "4.2",
        "-pix_fmt", "yuv420p",
        "-r", str(fps),
        "-g", str(fps * 2),
        "-c:a", "aac",
        "-b:a", "192k",
        "-ar", "48000",
        "-ac", "2",
        "-t", f"{duration:.3f}",
        "-movflags", "+faststart",
        str(out_path),
    ]

    print(f"\nRendering {mode.upper()} -> {out_path.name} ({width}x{height} @ {fps}fps, {total_frames} frames)...", flush=True)
    t0 = time.time()
    ff = subprocess.Popen(ffmpeg_cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    assert ff.stdin is not None

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=[
                    "--disable-dev-shm-usage",
                    "--no-sandbox",
                    "--enable-webgl",
                    "--ignore-gpu-blocklist",
                    "--use-gl=angle",
                    "--use-angle=metal",
                ],
            )
            page = browser.new_page(viewport={"width": width, "height": height}, device_scale_factor=1)
            page.goto(url, wait_until="load")
            page.evaluate("() => window.preloadAssets()")
            # Warmup first frame
            page.evaluate("([f, fps]) => window.setFrame(f, fps)", [0, fps])
            page.wait_for_timeout(120)

            for frame in range(total_frames):
                page.evaluate("([f, fps]) => window.setFrame(f, fps)", [frame, fps])
                jpg = page.screenshot(type="jpeg", quality=94, animations="allow")
                ff.stdin.write(jpg)
                if frame % (fps * 4) == 0 or frame == total_frames - 1:
                    elapsed = time.time() - t0
                    pct = ((frame + 1) / total_frames) * 100
                    print(f"  [{mode}] frame {frame+1}/{total_frames} ({pct:5.1f}%) · {elapsed:5.1f}s elapsed", flush=True)

            browser.close()
        ff.stdin.close()
        stderr = ff.stderr.read().decode("utf-8", errors="ignore") if ff.stderr else ""
        rc = ff.wait()
        if rc != 0:
            raise RuntimeError(f"FFmpeg failed ({rc}):\n{stderr[-1000:]}")
    finally:
        try:
            httpd.shutdown()
        except Exception:
            pass

    size_mb = out_path.stat().st_size / (1024 * 1024)
    print(f"Done: {out_path} ({size_mb:.2f} MB in {time.time() - t0:.1f}s)", flush=True)
    return out_path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["both", "reel", "yt"], default="both")
    ap.add_argument("--fps", type=int, default=FPS)
    ap.add_argument("--duration", type=float, default=DURATION)
    ap.add_argument("--crf", type=int, default=18)
    args = ap.parse_args()

    modes = ["reel", "yt"] if args.mode == "both" else [args.mode]
    for m in modes:
        render_variant(m, args.fps, args.duration, args.crf)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
