#!/usr/bin/env python3
"""
Deterministic 2x-DPR real-UI capture pipeline for Jangamavaani Launch Promo.

Serves the built dist/ via `vite preview` (or connects to a running server),
intercepts /api/* and signaling WebSocket calls strictly inside Playwright
(zero changes to production code or live D1 state), and captures ultra-crisp
2x DPR screenshots of every real Jangamavaani view.
"""

from __future__ import annotations

import base64
import io
import json
import os
import re
import signal
import socket
import struct
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright, Page, WebSocketRoute

ROOT = Path(__file__).resolve().parent.parent
PROMO_DIR = Path(__file__).resolve().parent
SHOTS_DIR = PROMO_DIR / "assets" / "captures"
CACHE_DIR = PROMO_DIR / ".cache"

PORT = int(os.environ.get("JV_CAPTURE_PORT", "4179"))
BASE_URL = f"http://127.0.0.1:{PORT}"
REMOTE_URL = os.environ.get("JV_REMOTE_URL", "")
USE_REMOTE = bool(REMOTE_URL)

# Capacity guardrail regex — never let any capacity label slip into captures
FORBIDDEN_LABELS = re.compile(r"\b(?:6\s*members|10\s*members|1\s*/\s*10)\b", re.IGNORECASE)


def wait_for_server(url: str, timeout: float = 20.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status < 500:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError(f"Server did not respond at {url} within {timeout}s")


def start_preview_server() -> subprocess.Popen[bytes]:
    env = os.environ.copy()
    proc = subprocess.Popen(
        ["npx", "vite", "preview", "--host", "127.0.0.1", "--port", str(PORT), "--strictPort"],
        cwd=str(ROOT),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=env,
        start_new_session=True,
    )
    wait_for_server(BASE_URL)
    return proc


def stop_server(proc: subprocess.Popen[bytes] | None) -> None:
    if not proc:
        return
    try:
        os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
        proc.wait(timeout=4)
    except Exception:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except Exception:
            pass


def make_sample_photo_png() -> Path:
    """Create a crisp high-contrast cyber-hardware portrait/badge image for Thermal Snap-Strip."""
    out = CACHE_DIR / "thermal_input.png"
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    # Generate via Python + Pillow if available, else minimal numpy PNG via ffmpeg
    try:
        from PIL import Image, ImageDraw, ImageFont
        w, h = 640, 480
        img = Image.new("RGB", (w, h), (10, 14, 20))
        d = ImageDraw.Draw(img)
        # Studio grid
        for x in range(0, w, 40):
            d.line([(x, 0), (x, h)], fill=(20, 42, 58), width=1)
        for y in range(0, h, 40):
            d.line([(0, y), (w, y)], fill=(20, 42, 58), width=1)
        # Radial glow rings
        cx, cy = w // 2, h // 2
        for r, col in [(175, (28, 72, 98)), (135, (56, 189, 248)), (96, (210, 242, 255)), (58, (0, 240, 160))]:
            d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=col, width=4)
        # Stylized waveform transceiver glyph
        pts = [
            (90, cy), (165, cy), (195, cy - 68), (225, cy + 88),
            (265, cy - 118), (305, cy + 128), (345, cy - 102),
            (385, cy + 72), (425, cy - 42), (465, cy + 18), (550, cy),
        ]
        d.line(pts, fill=(248, 250, 252), width=10)
        d.line([(p[0], p[1] + 2) for p in pts], fill=(56, 189, 248), width=4)
        # Corner markers
        for (x0, y0, dx, dy) in [(28, 28, 1, 1), (w - 28, 28, -1, 1), (28, h - 28, 1, -1), (w - 28, h - 28, -1, -1)]:
            d.line([(x0, y0), (x0 + 36 * dx, y0)], fill=(0, 240, 160), width=4)
            d.line([(x0, y0), (x0, y0 + 36 * dy)], fill=(0, 240, 160), width=4)
        img.save(out)
        return out
    except ImportError:
        pass

    # Fallback: use ffmpeg lavfi test pattern in cyan/obsidian
    subprocess.run(
        [
            "ffmpeg", "-y", "-f", "lavfi",
            "-i", "color=c=#081420:s=640x480:d=1",
            "-vf", "drawgrid=w=40:h=40:t=1:c=#1d4e68,drawbox=x=120:y=90:w=400:h=300:color=#38BDF8:t=4,drawbox=x=210:y=150:w=220:h=180:color=#00F0A0:t=6,drawbox=x=260:y=200:w=120:h=80:color=#F8FAFC:t=fill",
            "-frames:v", "1", str(out),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return out


def make_blueprint_shapes() -> tuple[list[dict], list[dict]]:
    """Return realistic Ice Cyan / Signal Mint architecture diagram shapes & strokes (0..1024 coords)."""
    shapes = [
        {"id": "s1", "owner": "peer-aadil", "kind": "rect", "pen": "cyan", "x1": 78, "y1": 150, "x2": 318, "y2": 300, "seq": 1},
        {"id": "s2", "owner": "peer-aadil", "kind": "text", "pen": "chalk", "x1": 106, "y1": 236, "x2": 290, "y2": 265, "text": "WEBRTC P2P", "seq": 2},
        {"id": "s3", "owner": "peer-kabir", "kind": "rect", "pen": "mint", "x1": 392, "y1": 150, "x2": 632, "y2": 300, "seq": 3},
        {"id": "s4", "owner": "peer-kabir", "kind": "text", "pen": "chalk", "x1": 420, "y1": 236, "x2": 610, "y2": 265, "text": "DURABLE HUB", "seq": 4},
        {"id": "s5", "owner": "peer-riya", "kind": "rect", "pen": "cyan", "x1": 706, "y1": 150, "x2": 946, "y2": 300, "seq": 5},
        {"id": "s6", "owner": "peer-riya", "kind": "text", "pen": "chalk", "x1": 740, "y1": 236, "x2": 910, "y2": 265, "text": "D1 + FX BUS", "seq": 6},
        {"id": "s7", "owner": "peer-aadil", "kind": "arrow", "pen": "mint", "x1": 322, "y1": 225, "x2": 388, "y2": 225, "seq": 7},
        {"id": "s8", "owner": "peer-kabir", "kind": "arrow", "pen": "cyan", "x1": 636, "y1": 225, "x2": 702, "y2": 225, "seq": 8},
        {"id": "s9", "owner": "peer-riya", "kind": "circle", "pen": "mint", "x1": 385, "y1": 430, "x2": 640, "y2": 685, "seq": 9},
        {"id": "s10", "owner": "peer-riya", "kind": "sticky", "pen": "cyan", "x1": 100, "y1": 520, "x2": 330, "y2": 700, "text": "0 ms sign-up\n4-digit code!", "seq": 10},
        {"id": "s11", "owner": "peer-arjun", "kind": "sticky", "pen": "mint", "x1": 695, "y1": 520, "x2": 925, "y2": 700, "text": "Ship Meme Pads\n+ 3D Chess Live", "seq": 11},
        {"id": "s12", "owner": "peer-aadil", "kind": "arrow", "pen": "chalk", "x1": 512, "y1": 308, "x2": 512, "y2": 420, "seq": 12},
    ]
    # Crisp freehand cyan waveform curve across the bottom
    wave_pts: list[int] = []
    import math
    for i in range(44):
        x = int(120 + i * 18)
        y = int(835 + math.sin(i * 0.55) * 44 + math.cos(i * 1.1) * 18)
        wave_pts.extend([x, y])
    segments = [
        {"id": "seg1", "owner": "peer-aadil", "pen": "cyan", "points": wave_pts, "seq": 13},
        {"id": "seg2", "owner": "peer-kabir", "pen": "mint", "points": [445, 560, 480, 520, 525, 585, 565, 540, 585, 555], "seq": 14},
    ]
    return shapes, segments


def build_mock_welcome() -> dict:
    now = int(time.time() * 1000)
    shapes, segments = make_blueprint_shapes()
    return {
        "type": "welcome",
        "peerId": "peer-aadil",
        "slot": 1,
        "serverNow": now,
        "peers": [
            {"peerId": "peer-kabir", "slot": 2, "name": "Kabir"},
            {"peerId": "peer-riya", "slot": 3, "name": "Riya"},
            {"peerId": "peer-arjun", "slot": 4, "name": "Arjun"},
        ],
        "stage": {
            "segments": segments,
            "shapes": shapes,
            "template": "grid",
            "sprint": {"minutes": 25, "startedAt": now - 420_000},
        },
        "chatHistory": [
            {"id": "c1", "peerId": "peer-kabir", "name": "Kabir", "text": "Wait 4821 connected in 0.2s?! No login at all!", "createdAt": now - 140_000},
            {"id": "c2", "peerId": "peer-riya", "name": "Riya", "text": "Bro hit Vine Boom one more time 😭", "createdAt": now - 95_000},
            {"id": "c3", "peerId": "peer-arjun", "name": "Arjun", "text": "3D Chess rematch after this Impostor round?", "createdAt": now - 48_000},
            {"id": "c4", "peerId": "peer-aadil", "name": "Aadil", "text": "Queueing Lo-Fi Focus Radio + blueprint sketch ⚡", "createdAt": now - 14_000},
        ],
        "watchState": {
            "kind": "youtube",
            "videoId": "jfKfPfyJRdk",
            "title": "Late Night Lo-Fi Signal Radio",
            "playing": True,
            "positionSec": 148,
            "updatedAt": now,
            "updatedBy": "peer-aadil",
            "updatedByName": "Aadil",
        },
        "djState": {
            "queue": [
                {"id": "q1", "videoId": "jfKfPfyJRdk", "title": "lofi hip hop radio · beats to study/code", "addedBy": "Aadil", "skipVotes": []},
                {"id": "q2", "videoId": "4xDzrJKXOOY", "title": "synthwave radio · midnight coding mix", "addedBy": "Kabir", "skipVotes": []},
                {"id": "q3", "videoId": "5qap5aO4i9A", "title": "obsidian ambient · deep focus session", "addedBy": "Riya", "skipVotes": []},
            ],
            "currentIndex": 0,
            "playing": True,
        },
        "djSkipThreshold": 2,
        "chessState": {
            "white": {"peerId": "peer-aadil", "name": "Aadil"},
            "black": {"peerId": "peer-kabir", "name": "Kabir"},
            "fen": "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
            "pgn": "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6",
            "turn": "w",
            "clockPreset": "5+0",
            "whiteMs": 274_000,
            "blackMs": 261_000,
            "lastMoveAt": now - 2_000,
            "status": "active",
            "winner": None,
            "drawOfferBy": None,
            "lastMove": {"from": "g8", "to": "f6"},
        },
        "impostorView": {
            "roundId": "imp-demo-1",
            "category": "Tech & Objects",
            "status": "clue",
            "hostPeerId": "peer-aadil",
            "roundNumber": 2,
            "players": [
                {"peerId": "peer-aadil", "name": "Aadil", "voted": False, "clue": "Zero latency glass"},
                {"peerId": "peer-kabir", "name": "Kabir", "voted": False, "clue": "Runs in your pocket"},
                {"peerId": "peer-riya", "name": "Riya", "voted": False, "clue": "Always muted first"},
                {"peerId": "peer-arjun", "name": "Arjun", "voted": False, "clue": "Blue glow at 2 AM"},
            ],
            "role": "crew",
            "secretWord": "Studio Mic",
            "hints": ["Broadcast", "Condenser"],
            "myVote": None,
            "votes": {},
        },
        "scoreboard": {
            "players": [
                {"peerId": "peer-aadil", "name": "Aadil", "wins": 4, "points": 420},
                {"peerId": "peer-kabir", "name": "Kabir", "wins": 3, "points": 340},
                {"peerId": "peer-riya", "name": "Riya", "wins": 2, "points": 290},
                {"peerId": "peer-arjun", "name": "Arjun", "wins": 1, "points": 180},
            ],
        },
        "scoreboardRanked": True,
        "thermalWall": [],
    }


def setup_mock_routes(page: Page, *, signed_in: bool = False) -> None:
    """Intercept backend APIs & signaling WS strictly inside Playwright."""
    now = int(time.time() * 1000)

    me_user = (
        {
            "id": "u-aadil",
            "username": "aadil",
            "displayName": "Aadil SH (ASH)",
            "online": True,
            "status": "in_room",
            "roomCode": "4821",
        }
        if signed_in
        else None
    )

    def handle_route(route):
        url = route.request.url
        if "/api/health" in url:
            route.fulfill(status=200, content_type="application/json", body=json.dumps({"ok": True, "edge": "BLR · 11ms"}))
        elif "/api/ice" in url:
            route.fulfill(status=200, content_type="application/json", body=json.dumps({"iceServers": []}))
        elif "/api/rooms/join" in url:
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"ok": True, "code": "4821", "token": "demo-tok-4821", "expiresAt": now + 900_000, "peerCount": 4}),
            )
        elif re.search(r"/api/rooms$", url) and route.request.method == "POST":
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"code": "4821", "token": "demo-tok-4821", "expiresAt": now + 900_000, "ttlSeconds": 900}),
            )
        elif "/api/me" in url and "/memory" not in url and "/profile" not in url:
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({
                    "user": me_user,
                    "memory": {"german": {}, "chess": {}, "preferences": {}} if me_user else None,
                }),
            )
        elif "/api/friends" in url:
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({
                    "friends": [
                        {"id": "u-kabir", "username": "kabir", "displayName": "Kabir", "online": True, "status": "in_room", "roomCode": "4821", "friendStatus": "accepted"},
                        {"id": "u-riya", "username": "riya", "displayName": "Riya", "online": True, "status": "chess_match", "roomCode": "4821", "friendStatus": "accepted"},
                        {"id": "u-arjun", "username": "arjun", "displayName": "Arjun", "online": True, "status": "watch_party", "roomCode": None, "friendStatus": "accepted"},
                    ],
                    "incoming": [],
                    "outgoing": [],
                }),
            )
        elif "/api/groups/" in url and "/messages" in url:
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({
                    "messages": [
                        {
                            "id": "gm1", "groupId": "grp-signal", "groupName": "Night Shift Squad", "groupEmoji": "⚡",
                            "senderId": "u-kabir", "senderUsername": "kabir", "senderDisplayName": "Kabir",
                            "mine": False, "kind": "text", "body": "Anyone up for 3D chess + meme war?", "mediaKey": None, "roomCode": None,
                            "reactions": [{"emoji": "🔥", "count": 3, "mine": True}], "createdAt": now - 120_000,
                        },
                        {
                            "id": "gm2", "groupId": "grp-signal", "groupName": "Night Shift Squad", "groupEmoji": "⚡",
                            "senderId": "u-riya", "senderUsername": "riya", "senderDisplayName": "Riya",
                            "mine": False, "kind": "text", "body": "Drop the 4-digit code! Ready with Vine Boom", "mediaKey": None, "roomCode": None,
                            "reactions": [{"emoji": "⚡", "count": 2, "mine": False}], "createdAt": now - 65_000,
                        },
                        {
                            "id": "gm3", "groupId": "grp-signal", "groupName": "Night Shift Squad", "groupEmoji": "⚡",
                            "senderId": "u-aadil", "senderUsername": "aadil", "senderDisplayName": "Aadil SH (ASH)",
                            "mine": True, "kind": "room_invite", "body": "Jump into Room 4821 — Voice FX + Lo-Fi Radio live", "mediaKey": None, "roomCode": "4821",
                            "reactions": [{"emoji": "💯", "count": 3, "mine": True}], "createdAt": now - 18_000,
                        },
                    ],
                }),
            )
        elif re.search(r"/api/groups$", url):
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({
                    "groups": [
                        {
                            "id": "grp-signal", "name": "Night Shift Squad", "emoji": "⚡", "role": "owner",
                            "memberCount": 4, "pinnedMessageId": "gm3",
                            "pinnedMessage": {"id": "gm3", "senderUsername": "aadil", "kind": "room_invite", "body": "Room 4821 live!"},
                            "lastKind": "room_invite", "lastPreview": "Room 4821 · 1-tap call", "lastMessageAt": now - 18_000, "unreadCount": 2,
                        },
                        {
                            "id": "grp-build", "name": "Builders & Devs", "emoji": "🛰️", "role": "member",
                            "memberCount": 5, "pinnedMessageId": None,
                            "lastKind": "text", "lastPreview": "Durable Objects latency is insane", "lastMessageAt": now - 540_000, "unreadCount": 0,
                        },
                    ],
                }),
            )
        elif "/api/messages/threads" in url:
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({
                    "threads": [
                        {
                            "conversationId": "dm-kabir", "lastMessageAt": now - 40_000,
                            "peer": {"id": "u-kabir", "username": "kabir", "displayName": "Kabir", "online": True, "status": "in_room", "roomCode": "4821"},
                            "lastKind": "text", "lastPreview": "Checkmate in 3 moves bro", "unreadCount": 1,
                        },
                    ],
                }),
            )
        elif "/api/push/" in url:
            route.fulfill(status=200, content_type="application/json", body=json.dumps({"ok": True, "enabled": False, "publicKey": ""}))
        elif "/api/comms/ws" in url:
            route.abort()
        else:
            route.fulfill(status=200, content_type="application/json", body=json.dumps({"ok": True}))

    page.route("**/api/**", handle_route)

    def handle_ws(ws: WebSocketRoute):
        url = ws.url
        if "/api/rooms/" in url and "/ws" in url:
            welcome = build_mock_welcome()
            ws.send(json.dumps(welcome))
            def on_msg(data):
                try:
                    pkt = json.loads(data)
                except Exception:
                    return
                if pkt.get("type") == "ping":
                    ws.send(json.dumps({"type": "pong", "ts": pkt.get("ts")}))
            ws.on_message(on_msg)
        else:
            # Keep hub/comms WS quietly open so client doesn't spam reconnects
            def on_hub(data):
                try:
                    pkt = json.loads(data)
                except Exception:
                    return
                if pkt.get("type") == "ping":
                    ws.send(json.dumps({"type": "pong"}))
            ws.on_message(on_hub)

    page.route_web_socket("**/ws**", handle_ws)


def assert_no_capacity_labels(page: Page, shot_name: str) -> None:
    text = page.evaluate("() => document.body.innerText || ''")
    m = FORBIDDEN_LABELS.search(text)
    if m:
        raise RuntimeError(f"FORBIDDEN capacity label '{m.group(0)}' detected in {shot_name}!")


def wait_for_ready(page: Page) -> None:
    page.wait_for_selector("#lobby", state="visible", timeout=15_000)
    # Wait for loader curtain to vanish if present
    page.evaluate("""() => new Promise(resolve => {
        const check = () => {
            const c = document.getElementById('loaderCurtain');
            if (!c || c.classList.contains('hidden') || getComputedStyle(c).opacity === '0' || getComputedStyle(c).display === 'none') {
                resolve();
            } else {
                setTimeout(check, 120);
            }
        };
        check();
        setTimeout(resolve, 4500);
    })""")
    page.wait_for_timeout(1400)


def close_dialogs(page: Page) -> None:
    page.evaluate("""() => {
        document.querySelectorAll('dialog[open]').forEach(d => {
            const btn = d.querySelector('.close-dialog, button[aria-label*="Close" i]');
            if (btn) btn.click();
            if (d.open && typeof d.close === 'function') d.close();
        });
    }""")
    page.wait_for_timeout(260)


def snap(page: Page, name: str, clip: dict | None = None) -> None:
    assert_no_capacity_labels(page, name)
    path = SHOTS_DIR / f"{name}.png"
    page.screenshot(path=str(path), clip=clip, animations="allow", timeout=30_000)
    size_kb = path.stat().st_size // 1024
    print(f"  [captured] {path.name} ({size_kb} KB)", flush=True)


def launch_browser(p):
    args = [
        "--disable-dev-shm-usage",
        "--no-sandbox",
        "--enable-webgl",
        "--ignore-gpu-blocklist",
        "--use-gl=angle",
        "--use-angle=metal",
        "--autoplay-policy=no-user-gesture-required",
    ]
    return p.chromium.launch(headless=True, args=args)


def capture_lobby_and_room(p, target_url: str, sample_photo: Path) -> None:
    print(f"Capturing real Jangamavaani UI from {target_url} at 2x DPR...")
    browser = launch_browser(p)
    try:
        # ------------------------------------------------------------------
        # 1. DESKTOP 1280x720 @ 2x DPR (2560x1440 crisp captures)
        # ------------------------------------------------------------------
        ctx = browser.new_context(
            viewport={"width": 1280, "height": 820},
            device_scale_factor=2,
            reduced_motion="no-preference",
        )
        page = ctx.new_page()
        page.set_default_timeout(15_000)
        # Force clean localStorage state with Obsidian theme & sound off
        page.add_init_script("""
            localStorage.setItem('jv.theme', 'obsidian');
            localStorage.setItem('jv.sounds', '0');
            localStorage.setItem('jv.name', 'Aadil');
            localStorage.setItem('jv.modules.hintDismissed', '1');
        """)
        setup_mock_routes(page, signed_in=False)
        page.goto(target_url, wait_until="domcontentloaded")
        wait_for_ready(page)

        # Re-snap cleanly with scrollTo(0,0) and console logging
        page.on("pageerror", lambda e: print(f"  [pageerror] {e}", flush=True))
        page.on("console", lambda m: print(f"  [console:{m.type}] {m.text}", flush=True) if m.type == "error" else None)
        page.add_style_tag(content="""
            .reveal-line, .reveal-mask { opacity: 1 !important; transform: none !important; clip-path: none !important; }
            #ashFab, #ashGreeting, #ashBubble, .ash-fab, .ash-greeting, .ash-whisper, .ash-proactive { display: none !important; }
            #toast.hidden { display: none !important; }
            #memeStagePill.hidden { display: none !important; }
        """)
        page.evaluate("""() => {
            document.documentElement.setAttribute('data-theme', 'obsidian');
            document.querySelectorAll('body > button, body > div').forEach(el => {
                const cs = getComputedStyle(el);
                if (cs.position === 'fixed' && /ASH/i.test(el.textContent || '') && !el.matches('dialog')) {
                    el.style.display = 'none';
                }
            });
            window.scrollTo(0, 0);
        }""")
        page.wait_for_timeout(800)

        # Hero — Titanium (default)
        snap(page, "hero_titanium")

        # Hardware Viewport tight crop for chassis switch cuts
        hw_box = page.locator("#hardware").bounding_box()
        hw_clip = {
            "x": max(0, hw_box["x"] - 12),
            "y": max(0, hw_box["y"] - 12),
            "width": min(1280 - max(0, hw_box["x"] - 12), hw_box["width"] + 24),
            "height": min(820 - max(0, hw_box["y"] - 12), hw_box["height"] + 24),
        } if hw_box else None

        # Chassis Switch: Carbon
        page.locator('button[data-finish="carbon"]').click()
        page.wait_for_timeout(700)
        snap(page, "hero_carbon", clip=hw_clip)

        # Chassis Switch: Gold
        page.locator('button[data-finish="gold"]').click()
        page.wait_for_timeout(700)
        snap(page, "hero_gold", clip=hw_clip)

        # Back to Titanium + Blueprint wireframe toggle
        page.locator('button[data-finish="titanium"]').click()
        page.wait_for_timeout(500)
        page.locator("#blueprintToggle").click()
        page.evaluate("() => window.scrollTo(0, 0)")
        page.wait_for_timeout(900)
        snap(page, "hero_blueprint")
        page.locator("#hardware").screenshot(path=str(SHOTS_DIR / "hero_blueprint_hw.png"), timeout=30_000)
        print("  [captured] hero_blueprint_hw.png", flush=True)
        page.locator("#blueprintToggle").click()
        page.wait_for_timeout(400)

        # Room Console OTP typing close-up (4 - 8 - 2 - 1)
        page.locator("#name").fill("Aadil")
        sess_box = page.locator(".session-panel").bounding_box()
        sess_clip = {
            "x": max(0, sess_box["x"] - 14),
            "y": max(0, sess_box["y"] - 14),
            "width": min(1280 - max(0, sess_box["x"] - 14), sess_box["width"] + 28),
            "height": min(820 - max(0, sess_box["y"] - 14), sess_box["height"] + 28),
        } if sess_box else None
        # Enter first 3 digits normally, visually preview 4th digit BEFORE auto-join fires
        for i, d in enumerate(["4", "8", "2"]):
            inp = page.locator(f'.otp-box[data-otp="{i}"]')
            inp.click()
            inp.fill(d)
            page.wait_for_timeout(180)
        page.evaluate("""() => {
            const box4 = document.querySelector('.otp-box[data-otp="3"]');
            if (box4) {
                box4.value = '1';
                box4.style.borderColor = '#00F0A0';
                box4.style.boxShadow = '0 0 0 2px rgba(0,240,160,0.45)';
            }
            document.querySelectorAll('.otp-box[data-otp="0"], .otp-box[data-otp="1"], .otp-box[data-otp="2"]').forEach(el => {
                el.style.borderColor = '#38BDF8';
            });
        }""")
        page.wait_for_timeout(250)
        snap(page, "otp_console", clip=sess_clip)
        snap(page, "otp_lobby_full")

        # Now actually fill 4th digit to trigger real auto-join into room 4821!
        last_inp = page.locator('.otp-box[data-otp="3"]')
        last_inp.click()
        last_inp.fill("")
        last_inp.fill("1")
        page.wait_for_timeout(450)
        if not page.locator("#room:not(.hidden)").is_visible():
            join_btn = page.locator("#join")
            if join_btn.is_visible():
                join_btn.click()
        page.wait_for_selector("#room:not(.hidden)", timeout=12_000)
        page.wait_for_timeout(1200)
        # Clone real local peer tile for Kabir, Riya, Arjun so the 2x2 hangout grid reads vividly!
        page.evaluate("""() => {
            document.querySelectorAll('#toast, #memeStagePill').forEach(e => e.classList.add('hidden'));
            // Hide any stray fixed ASH pill inside room capture
            document.querySelectorAll('body > button, body > div').forEach(el => {
                if (getComputedStyle(el).position === 'fixed' && /ASH/i.test(el.textContent || '') && !el.matches('dialog')) {
                    el.style.display = 'none';
                }
            });
            const grid = document.getElementById('grid');
            const template = grid ? grid.querySelector(':scope > *') : null;
            if (grid && template && grid.children.length === 1) {
                const extras = [
                    { name: 'Kabir', sub: 'Deep Radio FX', initial: 'K', bg: 'linear-gradient(135deg,#00F0A0,#0EA5E9)', badge: 'Speaking', badgeCol: '#00F0A0' },
                    { name: 'Riya', sub: 'Soundboard Ready', initial: 'R', bg: 'linear-gradient(135deg,#38BDF8,#0284C7)', badge: 'Live', badgeCol: '#38BDF8' },
                    { name: 'Arjun', sub: '3D Chess Ranked', initial: 'A', bg: 'linear-gradient(135deg,#0D9488,#38BDF8)', badge: 'Live', badgeCol: '#38BDF8' },
                ];
                extras.forEach(p => {
                    const clone = template.cloneNode(true);
                    const nodes = [...clone.querySelectorAll('*')];
                    nodes.forEach(n => {
                        if (n.children.length === 0) {
                            const txt = (n.textContent || '').trim();
                            if (txt === 'You') n.textContent = p.name;
                            else if (txt.includes('Aadil') && txt.includes('you')) n.textContent = `${p.name} · ${p.sub}`;
                            else if (txt === 'Muted') { n.textContent = p.badge; n.style.color = p.badgeCol; n.style.borderColor = p.badgeCol; }
                            else if (txt === 'A') { n.textContent = p.initial; n.style.background = p.bg; n.style.color = '#06080B'; }
                            else if (txt === 'Camera off') n.textContent = p.badge === 'Speaking' ? 'Audio active' : 'Voice connected';
                        }
                    });
                    grid.appendChild(clone);
                });
            }
        }""")
        page.wait_for_timeout(300)
        snap(page, "room_active_overview")

        # 1) Studio Mixer & Voice FX
        page.locator("#openMixer").click()
        page.wait_for_selector("dialog.mixer-panel[open]", timeout=8_000)
        page.wait_for_timeout(450)
        # Highlight Walkie-Talkie visually (without requiring mic permission)
        page.evaluate("""() => {
            const btns = [...document.querySelectorAll('.mixer-fx-btn')];
            btns.forEach(b => b.setAttribute('aria-pressed', b.textContent.includes('Deep Radio') ? 'true' : 'false'));
            const hint = document.querySelector('.mixer-hint');
            if (hint) hint.textContent = 'Active on mic: Deep Radio · Warm bass broadcast';
            const sliders = [...document.querySelectorAll('.mixer-peer-row input[type=range]')];
            const vals = [115, 95, 130];
            sliders.forEach((s, i) => {
                if (vals[i] !== undefined) {
                    s.value = String(vals[i]);
                    s.dispatchEvent(new Event('input', { bubbles: true }));
                }
            });
        }""")
        page.wait_for_timeout(300)
        mixer_box = page.locator("dialog.mixer-panel").bounding_box()
        snap(page, "room_mixer_full")
        if mixer_box:
            snap(page, "room_mixer_card", clip={
                "x": max(0, mixer_box["x"] - 16),
                "y": max(0, mixer_box["y"] - 16),
                "width": min(1280 - max(0, mixer_box["x"] - 16), mixer_box["width"] + 32),
                "height": min(820 - max(0, mixer_box["y"] - 16), mixer_box["height"] + 32),
            })
        close_dialogs(page)

        # 2) Viral Meme Soundboard (neutral + active Vine Boom / Faaah trigger!)
        page.locator("#openSoundboard").click()
        page.wait_for_selector("dialog.soundboard-panel[open], dialog[open]", timeout=8_000)
        page.wait_for_timeout(550)
        sb_dialog = page.locator("dialog[open]").last
        sb_box = sb_dialog.bounding_box()
        snap(page, "room_soundboard_full")
        if sb_box:
            snap(page, "room_soundboard_card", clip={
                "x": max(0, sb_box["x"] - 16),
                "y": max(0, sb_box["y"] - 16),
                "width": min(1280 - max(0, sb_box["x"] - 16), sb_box["width"] + 32),
                "height": min(820 - max(0, sb_box["y"] - 16), sb_box["height"] + 32),
            })
        # Light up Vine Boom pad with glowing cyan pulse
        page.evaluate("""() => {
            const pads = [...document.querySelectorAll('dialog[open] button')];
            const boom = pads.find(b => b.textContent && b.textContent.includes('Vine Boom'));
            if (boom) {
                boom.classList.add('is-playing', 'is-active');
                boom.style.boxShadow = '0 0 0 2px #38BDF8, 0 0 28px rgba(56,189,248,0.55)';
                boom.style.borderColor = '#38BDF8';
                boom.style.background = 'rgba(56,189,248,0.18)';
            }
            const pill = document.getElementById('memeStagePill');
            if (pill) {
                pill.classList.remove('hidden');
                pill.textContent = '💣 Aadil dropped Vine Boom';
            }
        }""")
        page.wait_for_timeout(200)
        if sb_box:
            snap(page, "room_soundboard_boom", clip={
                "x": max(0, sb_box["x"] - 16),
                "y": max(0, sb_box["y"] - 16),
                "width": min(1280 - max(0, sb_box["x"] - 16), sb_box["width"] + 32),
                "height": min(820 - max(0, sb_box["y"] - 16), sb_box["height"] + 32),
            })
        page.evaluate("""() => {
            const pads = [...document.querySelectorAll('dialog[open] button')];
            pads.forEach(b => {
                b.classList.remove('is-playing', 'is-active');
                b.style.boxShadow = ''; b.style.borderColor = ''; b.style.background = '';
            });
            const faaah = pads.find(b => b.textContent && b.textContent.includes('Faaah'));
            if (faaah) {
                faaah.style.boxShadow = '0 0 0 2px #00F0A0, 0 0 28px rgba(0,240,160,0.55)';
                faaah.style.borderColor = '#00F0A0';
                faaah.style.background = 'rgba(0,240,160,0.18)';
            }
        }""")
        page.wait_for_timeout(150)
        if sb_box:
            snap(page, "room_soundboard_faaah", clip={
                "x": max(0, sb_box["x"] - 16),
                "y": max(0, sb_box["y"] - 16),
                "width": min(1280 - max(0, sb_box["x"] - 16), sb_box["width"] + 32),
                "height": min(820 - max(0, sb_box["y"] - 16), sb_box["height"] + 32),
            })
        close_dialogs(page)

        # 3) Blueprint Board with real vector diagram + strokes
        page.locator("#openBoard").click()
        page.wait_for_selector("dialog[open]", timeout=8_000)
        page.wait_for_timeout(600)
        bp_box = page.locator("dialog[open]").last.bounding_box()
        if bp_box:
            snap(page, "room_blueprint_card", clip={
                "x": max(0, bp_box["x"] - 16),
                "y": max(0, bp_box["y"] - 16),
                "width": min(1280 - max(0, bp_box["x"] - 16), bp_box["width"] + 32),
                "height": min(820 - max(0, bp_box["y"] - 16), bp_box["height"] + 32),
            })
        snap(page, "room_blueprint_full")
        close_dialogs(page)

        # 4) Thermal Snap-Strip Booth — load real high-contrast studio art & trigger receipt print!
        page.locator("#roomThermal").click()
        page.wait_for_selector("#thermalDialog[open]", timeout=8_000)
        page.wait_for_timeout(500)
        # Switch to Cyan Thermal paper stock if present
        page.evaluate("""() => {
            const btns = [...document.querySelectorAll('#thermalDialog button')];
            const cyan = btns.find(b => /CYAN/i.test(b.textContent || ''));
            if (cyan) cyan.click();
        }""")
        file_input = page.locator('#thermalDialog input[type="file"]')
        if file_input.count() > 0:
            file_input.first.set_input_files(str(sample_photo))
            page.wait_for_timeout(700)
        # Fill caption & trigger real Snap / print receipt
        cap = page.locator('#thermalDialog input[type="text"]').first
        if cap.count() > 0:
            cap.fill("ROOM 4821 // LIVE")
        snap_btn = page.locator('#thermalDialog button.btn-accent:has-text("Snap & Print")')
        if snap_btn.count() > 0 and snap_btn.is_enabled():
            snap_btn.click()
            try:
                page.wait_for_selector('#thermalDialog .th-strip-wrap:not(.hidden)', timeout=10_000)
                page.wait_for_timeout(1600)
            except Exception:
                page.wait_for_timeout(2000)
        th_box = page.locator("#thermalDialog").bounding_box()
        if th_box:
            snap(page, "room_thermal_card", clip={
                "x": max(0, th_box["x"] - 16),
                "y": max(0, th_box["y"] - 16),
                "width": min(1280 - max(0, th_box["x"] - 16), th_box["width"] + 32),
                "height": min(820 - max(0, th_box["y"] - 16), th_box["height"] + 32),
            })
        snap(page, "room_thermal_full")
        close_dialogs(page)

        # 5) 3D Hardware Chess (WebGL2!)
        page.locator("#openChess").click()
        page.wait_for_selector("#chessDialog[open]", timeout=10_000)
        page.wait_for_timeout(2600)  # Let Three.js board compile & render pieces
        ch_box = page.locator("#chessDialog").bounding_box()
        snap(page, "chess_3d_full")
        if ch_box:
            snap(page, "chess_3d_card", clip={
                "x": max(0, ch_box["x"] - 16),
                "y": max(0, ch_box["y"] - 16),
                "width": min(1280 - max(0, ch_box["x"] - 16), ch_box["width"] + 32),
                "height": min(820 - max(0, ch_box["y"] - 16), ch_box["height"] + 32),
            })
        close_dialogs(page)

        # 6) 5 Party Games: Impostor, Draw & Guess, Spin Wheel
        page.locator("#activitiesBtn").click()
        page.wait_for_selector("#activitiesDialog[open]", timeout=8_000)
        page.wait_for_timeout(350)
        act_box = page.locator("#activitiesDialog").bounding_box()
        act_clip = {
            "x": max(0, act_box["x"] - 16),
            "y": max(0, act_box["y"] - 16),
            "width": min(1280 - max(0, act_box["x"] - 16), act_box["width"] + 32),
            "height": min(820 - max(0, act_box["y"] - 16), act_box["height"] + 32),
        } if act_box else None

        # Draw & Guess tab
        page.locator('[data-act-tab="draw"]').click()
        page.wait_for_timeout(300)
        snap(page, "party_draw", clip=act_clip)

        # Impostor tab
        page.locator('[data-act-tab="impostor"]').click()
        page.wait_for_timeout(450)
        snap(page, "party_impostor", clip=act_clip)

        # Wheel tab
        page.locator('[data-act-tab="wheel"]').click()
        page.wait_for_timeout(450)
        snap(page, "party_wheel", clip=act_clip)
        close_dialogs(page)

        # 7) Focus Radio & Shared DJ Queue
        page.locator("#openFocus").click()
        page.wait_for_selector("dialog.focus-panel[open]", timeout=8_000)
        page.wait_for_timeout(500)
        fp_box = page.locator("dialog.focus-panel").bounding_box()
        if fp_box:
            snap(page, "room_focus_card", clip={
                "x": max(0, fp_box["x"] - 16),
                "y": max(0, fp_box["y"] - 16),
                "width": min(1280 - max(0, fp_box["x"] - 16), fp_box["width"] + 32),
                "height": min(820 - max(0, fp_box["y"] - 16), fp_box["height"] + 32),
            })
        close_dialogs(page)

        # 8) Watch Party theater (clean obsidian player mockup fallback inside real theater chrome)
        page.locator("#openWatch").click()
        page.wait_for_selector("#watchTheater:not(.hidden)", timeout=8_000)
        page.wait_for_timeout(600)
        # Ensure clean offline visual inside watchMediaWrap if YouTube iframe is unplayable in headless
        page.evaluate("""() => {
            const wrap = document.getElementById('watchMediaWrap');
            if (wrap) {
                wrap.innerHTML = `
                  <div style="width:100%;height:100%;min-height:240px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:radial-gradient(circle at 50% 42%, rgba(56,189,248,0.22), #06080B 68%);border-radius:12px;border:1px solid rgba(56,189,248,0.28);position:relative;overflow:hidden;">
                    <div style="position:absolute;inset:0;background-image:linear-gradient(rgba(56,189,248,0.06) 1px,transparent 1px),linear-gradient(90deg,rgba(56,189,248,0.06) 1px,transparent 1px);background-size:28px 28px;"></div>
                    <div style="width:62px;height:62px;border-radius:999px;background:rgba(0,240,160,0.16);border:1.5px solid #00F0A0;display:grid;place-items:center;z-index:1;box-shadow:0 0 28px rgba(0,240,160,0.35);">
                      <svg width="24" height="24" viewBox="0 0 24 24" fill="#00F0A0"><polygon points="8,5 19,12 8,19"/></svg>
                    </div>
                    <div style="z-index:1;text-align:center;">
                      <div style="font:700 18px 'Plus Jakarta Sans Variable',sans-serif;color:#F8FAFC;letter-spacing:-0.01em;">Late Night Lo-Fi Signal Radio</div>
                      <div style="font:500 12px 'JetBrains Mono Variable',monospace;color:#38BDF8;margin-top:4px;">SYNCED · 4 WATCHING · AUTO-DUCK ON</div>
                    </div>
                  </div>`;
            }
            const t = document.getElementById('watchTime');
            if (t) t.textContent = '02:28';
            const st = document.getElementById('watchStatus');
            if (st) st.textContent = 'Playing in sync across room 4821.';
        }""")
        page.wait_for_timeout(200)
        wt_box = page.locator("#watchTheater").bounding_box()
        if wt_box:
            snap(page, "room_watch_card", clip={
                "x": max(0, wt_box["x"] - 10),
                "y": max(0, wt_box["y"] - 10),
                "width": min(1280 - max(0, wt_box["x"] - 10), wt_box["width"] + 20),
                "height": min(820 - max(0, wt_box["y"] - 10), wt_box["height"] + 20),
            })
        ctx.close()

        # ------------------------------------------------------------------
        # 2. SIGNED-IN SQUADS / FRIENDS COMMS DRAWER (1-tap Squad Call 4821)
        # ------------------------------------------------------------------
        ctx2 = browser.new_context(
            viewport={"width": 1280, "height": 720},
            device_scale_factor=2,
            reduced_motion="no-preference",
        )
        page2 = ctx2.new_page()
        page2.set_default_timeout(15_000)
        page2.add_init_script("""
            localStorage.setItem('jv.theme', 'obsidian');
            localStorage.setItem('jv.sounds', '0');
            localStorage.setItem('jv.name', 'Aadil');
            localStorage.setItem('jv.modules.hintDismissed', '1');
        """)
        setup_mock_routes(page2, signed_in=True)
        page2.goto(target_url, wait_until="domcontentloaded")
        wait_for_ready(page2)
        page2.locator("#commsTrigger").click()
        page2.wait_for_selector("dialog.comms-dialog[open], dialog[open]", timeout=8_000)
        page2.wait_for_timeout(600)
        # Click Squads tab or open Night Shift Squad chat
        page2.evaluate("""() => {
            const btns = [...document.querySelectorAll('dialog[open] button')];
            const squadTab = btns.find(b => /Squad|Group|Chats/i.test(b.textContent || ''));
            if (squadTab) squadTab.click();
        }""")
        page2.wait_for_timeout(500)
        page2.evaluate("""() => {
            const items = [...document.querySelectorAll('dialog[open] button, dialog[open] div[role=button], dialog[open] .comms-thread-item')];
            const ns = items.find(b => /Night Shift/i.test(b.textContent || ''));
            if (ns) ns.click();
        }""")
        page2.wait_for_timeout(600)
        cm_box = page2.locator("dialog[open]").last.bounding_box()
        if cm_box:
            snap(page2, "comms_squads_card", clip={
                "x": max(0, cm_box["x"] - 16),
                "y": max(0, cm_box["y"] - 16),
                "width": min(1280 - max(0, cm_box["x"] - 16), cm_box["width"] + 32),
                "height": min(720 - max(0, cm_box["y"] - 16), cm_box["height"] + 32),
            })
        snap(page2, "comms_squads_full")
        ctx2.close()
    finally:
        browser.close()


def main() -> int:
    SHOTS_DIR.mkdir(parents=True, exist_ok=True)
    sample_photo = make_sample_photo_png()
    server = None
    target_url = REMOTE_URL if USE_REMOTE else BASE_URL
    try:
        if not USE_REMOTE:
            print(f"Starting local preview server on {BASE_URL}...")
            server = start_preview_server()
        with sync_playwright() as p:
            capture_lobby_and_room(p, target_url, sample_photo)
        print(f"\nAll captures saved to: {SHOTS_DIR}")
        return 0
    finally:
        stop_server(server)


if __name__ == "__main__":
    raise SystemExit(main())
