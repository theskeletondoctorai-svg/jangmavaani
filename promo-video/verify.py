#!/usr/bin/env python3
"""
Verification suite for rendered Jangamavaani Launch Promo videos.

1. Inspects both MP4 files with ffprobe (resolution, fps, duration, H.264 yuv420p, stereo AAC).
2. Measures loudness of the muxed MP4 audio (EBU R128 / LUFS).
3. Extracts 6 key preview thumbnails (2s, 6s, 11s, 16s, 23s, 32s) per video + contact sheet.
4. Audits thumbnails for forbidden pink/magenta pixels (hue ~290°-345° high saturation).
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path
import numpy as np

PROMO_DIR = Path(__file__).resolve().parent
OUT_DIR = PROMO_DIR / "out"
VERIFY_DIR = OUT_DIR / "verify"

TIMESTAMPS = [2, 6, 11, 16, 23, 32]
VIDEOS = [
    ("reel-9x16", OUT_DIR / "jangamavaani-reel-9x16.mp4", 1080, 1920),
    ("youtube-16x9", OUT_DIR / "jangamavaani-youtube-16x9.mp4", 1920, 1080),
]


def ffprobe_json(path: Path) -> dict:
    res = subprocess.run(
        ["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
        capture_output=True, text=True, check=True,
    )
    return json.loads(res.stdout)


def check_lufs(path: Path) -> dict:
    res = subprocess.run(
        ["ffmpeg", "-i", str(path), "-af", "loudnorm=I=-14:TP=-1.0:LRA=9:print_format=json", "-f", "null", "-"],
        capture_output=True, text=True, check=True,
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", res.stderr, re.DOTALL)
    return json.loads(m.group(0)) if m else {}


def audit_pink_magenta(img_path: Path) -> float:
    """Return % of saturated pink/magenta pixels in frame using ffmpeg raw RGB decode."""
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(img_path), "-vf", "scale=320:-1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        capture_output=True, check=True,
    ).stdout
    arr = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3).astype(np.float32) / 255.0
    r, g, b = arr[:, 0], arr[:, 1], arr[:, 2]
    cmax = np.maximum(np.maximum(r, g), b)
    cmin = np.minimum(np.minimum(r, g), b)
    delta = cmax - cmin
    sat = np.where(cmax > 0.05, delta / np.maximum(cmax, 1e-6), 0.0)
    # Pink/magenta signature: high R, low G, medium-high B
    magenta = (cmax > 0.25) & (sat > 0.38) & (r > 0.45) & (b > 0.32) & (g < np.minimum(r, b) * 0.65)
    return float(np.mean(magenta) * 100.0)


def extract_thumbnails(tag: str, mp4: Path) -> list[Path]:
    VERIFY_DIR.mkdir(parents=True, exist_ok=True)
    paths: list[Path] = []
    for ts in TIMESTAMPS:
        out = VERIFY_DIR / f"{tag}_{ts:02d}s.png"
        subprocess.run(
            ["ffmpeg", "-y", "-ss", str(ts), "-i", str(mp4), "-frames:v", "1", "-q:v", "2", str(out)],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        pink_pct = audit_pink_magenta(out)
        print(f"    [thumb] {out.name} · pink/magenta={pink_pct:.3f}%")
        if pink_pct > 0.5:
            print(f"    [WARN] elevated magenta/pink pixels in {out.name}: {pink_pct:.2f}%")
        paths.append(out)

    # Also build a 3x2 labeled contact sheet for rapid visual inspection
    sheet = VERIFY_DIR / f"{tag}_sheet.jpg"
    tile_w, tile_h = (360, 640) if "reel" in tag else (640, 360)
    inputs: list[str] = []
    for p in paths:
        inputs += ["-i", str(p)]
    filters = []
    for i, ts in enumerate(TIMESTAMPS):
        filters.append(f"[{i}:v]scale={tile_w}:{tile_h}[v{i}]")
    stack = "".join(f"[v{i}]" for i in range(6)) + f"xstack=inputs=6:layout=0_0|{tile_w}_0|{tile_w*2}_0|0_{tile_h}|{tile_w}_{tile_h}|{tile_w*2}_{tile_h}[out]"
    subprocess.run(
        ["ffmpeg", "-y", *inputs, "-filter_complex", ";".join(filters + [stack]), "-map", "[out]", "-q:v", "3", str(sheet)],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    print(f"    [sheet] {sheet.name}")
    return paths


def main() -> int:
    ok = True
    for tag, mp4, exp_w, exp_h in VIDEOS:
        print(f"\n=== VERIFYING {tag}: {mp4} ===")
        if not mp4.exists():
            print("  FAIL: file missing")
            ok = False
            continue
        size_mb = mp4.stat().st_size / (1024 * 1024)
        info = ffprobe_json(mp4)
        v = next((s for s in info["streams"] if s["codec_type"] == "video"), None)
        a = next((s for s in info["streams"] if s["codec_type"] == "audio"), None)
        dur = float(info["format"]["duration"])
        print(f"  Size:     {size_mb:.2f} MB")
        print(f"  Duration: {dur:.3f} s")
        if v:
            print(f"  Video:    {v['codec_name']} | {v['pix_fmt']} | {v['width']}x{v['height']} | fps={v['r_frame_rate']}")
            if v["width"] != exp_w or v["height"] != exp_h or v["codec_name"] != "h264" or v["pix_fmt"] != "yuv420p":
                print("  FAIL: video stream mismatch!")
                ok = False
        else:
            print("  FAIL: no video stream")
            ok = False
        if a:
            print(f"  Audio:    {a['codec_name']} | {a['sample_rate']} Hz | ch={a['channels']} | {a.get('channel_layout', '?')}")
            if a["codec_name"] != "aac" or int(a["channels"]) != 2:
                print("  FAIL: audio stream mismatch!")
                ok = False
        else:
            print("  FAIL: no audio stream")
            ok = False
        lufs = check_lufs(mp4)
        print(f"  Loudness: I={lufs.get('input_i', '?')} LUFS | TP={lufs.get('input_tp', '?')} dBTP")
        extract_thumbnails(tag, mp4)

    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
