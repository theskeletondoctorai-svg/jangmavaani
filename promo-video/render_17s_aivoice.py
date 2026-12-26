#!/usr/bin/env python3
"""
Render the 17-second full-screen mobile faceless AI-voiceover Reel/Short:
  promo-video/out/janga-17s-aivoice.mp4  (1080x1920, 30fps, H.264 yuv420p, AAC stereo)

Uses full-bleed 390x844 @ 3x DPR real mobile captures + exact word-synced 2-3 word
captions inside the Instagram Reels / YouTube Shorts safe zone + punch-in screen
shakes timed to the exact vine-boom and faaah SFX hits in timeline.json.
"""

from __future__ import annotations

import functools
import http.server
import json
import re
import socketserver
import subprocess
import threading
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

PROMO_DIR = Path(__file__).resolve().parent
CACHE = PROMO_DIR / ".cache17"
OUT_DIR = PROMO_DIR / "out"
AUDIO_MP3 = OUT_DIR / "janga-17s-voiceover.mp3"
TIMELINE_JSON = CACHE / "timeline.json"
OUT_MP4 = OUT_DIR / "janga-17s-aivoice-clean.mp4"
HTML_PATH = CACHE / "composer17.html"

FPS = 30
W, H = 1080, 1920


def build_caption_chunks(words: list[dict]) -> list[dict]:
    """Group word timestamps into punchy 2-3 word chunks for vertical retention."""
    chunks: list[dict] = []
    i = 0
    while i < len(words):
        # Break naturally after punctuation or every 2-3 words
        take = 2
        if i + 2 < len(words):
            w0 = words[i]["word"]
            w1 = words[i + 1]["word"]
            if not re.search(r"[.,!?—]$", w0) and not re.search(r"[.,!?—]$", w1):
                # Prefer 3 short words, 2 longer words
                char_len = len(w0) + len(w1) + len(words[i + 2]["word"])
                if char_len <= 16:
                    take = 3
        grp = words[i : i + take]
        if not grp:
            break
        chunks.append({
            "text": " ".join(x["word"] for x in grp),
            "start": grp[0]["start"],
            "end": grp[-1]["end"],
        })
        i += take
    return chunks


def find_word_time(words: list[dict], pattern: str, default: float) -> float:
    rx = re.compile(pattern, re.IGNORECASE)
    for w in words:
        if rx.search(w["word"]):
            return float(w["start"])
    return default


def write_composer_html(tl: dict) -> dict:
    dur = float(tl["duration"])
    t_a_end = float(tl["t_a_end"])
    t_vine = float(tl["t_vine"])
    t_faaah = float(tl["t_faaah"])
    t_b_start = float(tl["t_b_start"])
    words_a = tl["words_a"]
    words_b = tl["words_b"]

    # Lock key visual cuts to spoken words with comfortable >=0.9s read time on Checkmate!
    t_room = find_word_time(words_a, r"^4$|four|digits|room", 4.28)
    t_sb_open = find_word_time(words_a, r"^14$|fourteen|viral|meme|pads", 6.12)
    t_chess = t_b_start
    t_chess_move = t_b_start + 0.44   # Checkmate lands crisp @ ~10.67s
    t_impostor = t_b_start + 1.44     # Hold checkmate a full 1.0s!
    t_watch = t_b_start + 2.38        # Hold Impostor ~0.94s!
    t_end = max(dur - 2.35, min(dur - 2.05, find_word_time(words_b, r"jangamavaani", dur - 2.25) + 0.55))

    chunks = build_caption_chunks(words_a)
    # Pocket SFX impact captions
    chunks.append({"text": "VINE BOOM!", "start": t_vine, "end": t_faaah - 0.03, "sfx": "cyan"})
    chunks.append({"text": "FAAAH!", "start": t_faaah, "end": t_b_start - 0.04, "sfx": "mint"})
    chunks.extend(build_caption_chunks(words_b))

    cues = {
        "duration": dur,
        "t_a_end": t_a_end,
        "t_room": round(t_room, 3),
        "t_sb_open": round(t_sb_open, 3),
        "t_vine": round(t_vine, 3),
        "t_faaah": round(t_faaah, 3),
        "t_chess": round(t_chess, 3),
        "t_chess_move": round(t_chess_move, 3),
        "t_impostor": round(t_impostor, 3),
        "t_watch": round(t_watch, 3),
        "t_end": round(t_end, 3),
        "chunks": chunks,
    }

    html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  @font-face {{
    font-family: "Plus Jakarta Sans";
    font-weight: 200 800;
    src: url("../assets/fonts/plus-jakarta-sans-latin-wght-normal.woff2") format("woff2-variations"),
         url("../assets/fonts/plus-jakarta-sans-latin-wght-normal.woff2") format("woff2");
  }}
  @font-face {{
    font-family: "JetBrains Mono";
    font-weight: 100 800;
    src: url("../assets/fonts/jetbrains-mono-latin-wght-normal.woff2") format("woff2-variations"),
         url("../assets/fonts/jetbrains-mono-latin-wght-normal.woff2") format("woff2");
  }}
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  html, body {{
    width: 1080px; height: 1920px; overflow: hidden;
    background: #06080B; color: #F8FAFC;
    font-family: "Plus Jakarta Sans", sans-serif;
    -webkit-font-smoothing: antialiased;
  }}
  #viewport {{
    position: relative; width: 1080px; height: 1920px; overflow: hidden;
    background: #06080B;
  }}
  #bgImg {{
    position: absolute; inset: 0; width: 1080px; height: 1920px;
    object-fit: cover; object-position: center;
    transform-origin: center center;
    will-change: transform;
  }}
  /* Subtle top/bottom vignette ONLY so captions & Reels chrome pop cleanly */
  #edgeShade {{
    position: absolute; inset: 0; pointer-events: none;
    background:
      linear-gradient(180deg, rgba(6,8,11,0.50) 0%, transparent 16%, transparent 62%, rgba(6,8,11,0.72) 100%);
  }}
  #flash {{
    position: absolute; inset: 0; pointer-events: none; opacity: 0;
  }}
  #tapRipple {{
    position: absolute; width: 170px; height: 170px; border-radius: 999px;
    margin-left: -85px; margin-top: -85px;
    border: 5px solid #38BDF8;
    box-shadow: 0 0 42px rgba(56,189,248,0.85), inset 0 0 24px rgba(56,189,248,0.45);
    pointer-events: none; opacity: 0;
  }}
  /* Reels / Shorts safe caption zone: centered in x=[56..918], y around 1180..1460 */
  #capWrap {{
    position: absolute; left: 56px; width: 856px; top: 1180px; height: 270px;
    display: flex; align-items: center; justify-content: center; text-align: center;
    pointer-events: none; z-index: 30;
  }}
  #caption {{
    font-weight: 800; font-size: 74px; line-height: 1.06; letter-spacing: -0.03em;
    color: #F8FAFC;
    text-transform: uppercase;
    -webkit-text-stroke: 8px #06080B;
    paint-order: stroke fill;
    filter: drop-shadow(0 12px 26px rgba(0,0,0,0.85));
    max-width: 840px;
  }}
  #caption.sfx-cyan {{
    font-size: 98px; color: #38BDF8;
    -webkit-text-stroke: 9px #06080B;
    filter: drop-shadow(0 0 32px rgba(56,189,248,0.75)) drop-shadow(0 12px 24px rgba(0,0,0,0.9));
  }}
  #caption.sfx-mint {{
    font-size: 108px; color: #00F0A0;
    -webkit-text-stroke: 9px #06080B;
    filter: drop-shadow(0 0 36px rgba(0,240,160,0.78)) drop-shadow(0 12px 24px rgba(0,0,0,0.9));
  }}
  .kw-cyan {{ color: #38BDF8; }}
  .kw-mint {{ color: #00F0A0; }}

  /* Subtle top safe-zone pill badge */
  #tagBadge {{
    position: absolute; left: 58px; top: 288px; z-index: 25;
    padding: 10px 18px; border-radius: 999px;
    background: rgba(6,8,11,0.86);
    border: 1.5px solid rgba(56,189,248,0.48);
    box-shadow: 0 10px 28px rgba(0,0,0,0.65);
    font-family: "JetBrains Mono", monospace; font-size: 20px; font-weight: 700;
    letter-spacing: 0.12em; color: #38BDF8;
    text-transform: uppercase;
  }}
  #tagBadge.mint {{ border-color: rgba(0,240,160,0.55); color: #00F0A0; }}

  /* Clean End Lockup (15-17s) inside safe zone */
  #endCard {{
    position: absolute; inset: 0; display: none; flex-direction: column;
    align-items: center; justify-content: center;
    padding: 270px 162px 422px 58px;
    text-align: center; gap: 28px;
    background:
      radial-gradient(circle 540px at 45% 42%, rgba(56,189,248,0.22), transparent 68%),
      radial-gradient(circle 480px at 52% 58%, rgba(0,240,160,0.16), transparent 68%),
      #06080B;
    z-index: 40;
  }}
  #endGrid {{
    position: absolute; inset: 0; pointer-events: none;
    background-image:
      linear-gradient(rgba(56,189,248,0.06) 1px, transparent 1px),
      linear-gradient(90deg, rgba(56,189,248,0.06) 1px, transparent 1px);
    background-size: 56px 56px;
  }}
  .end-logo {{
    position: relative; z-index: 2;
    width: 138px; height: 138px; border-radius: 34px;
    background: linear-gradient(155deg, rgba(56,189,248,0.24), rgba(6,8,11,0.95));
    border: 2px solid rgba(56,189,248,0.62);
    box-shadow: 0 0 64px rgba(56,189,248,0.42);
    display: grid; place-items: center;
  }}
  .end-title {{
    position: relative; z-index: 2;
    font-size: 76px; font-weight: 800; letter-spacing: 0.03em; line-height: 1;
    color: #F8FAFC; text-shadow: 0 0 38px rgba(56,189,248,0.45);
  }}
  .end-sub {{
    position: relative; z-index: 2;
    font-family: "JetBrains Mono", monospace; font-size: 26px; font-weight: 600;
    letter-spacing: 0.12em; color: #38BDF8; text-transform: uppercase;
  }}
  .end-cta {{
    position: relative; z-index: 2;
    padding: 20px 44px; border-radius: 999px;
    background: #00F0A0; color: #06080B;
    font-size: 34px; font-weight: 800; letter-spacing: -0.01em;
    box-shadow: 0 0 46px rgba(0,240,160,0.45);
  }}
  /* Clean bottom-free layout — zero stray progress bar slicing through mobile UI */
</style>
</head>
<body>
  <div id="viewport">
    <img id="bgImg" src="./mobile/mob_lobby_0.png" alt="Jangamavaani Mobile" />
    <div id="edgeShade"></div>
    <div id="tagBadge">NO LOGIN · 4-DIGIT ROOM</div>
    <div id="tapRipple"></div>
    <div id="flash"></div>
    <div id="capWrap"><div id="caption"></div></div>

    <div id="endCard">
      <div id="endGrid"></div>
      <div class="end-logo" id="endLogo">
        <svg width="80" height="68" viewBox="0 0 42 36" fill="none">
          <path id="endWave" d="M2 15h5l5-9v24l7-28v32l7-27v21l5-13h9" stroke="#38BDF8" stroke-width="2.9" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="180" stroke-dashoffset="180" />
        </svg>
      </div>
      <div class="end-title" id="endTitle">JANGAMAVAANI</div>
      <div class="end-sub" id="endSub">Built by Aadil SH (ASH)</div>
      <div class="end-cta" id="endCta">Link in Bio</div>
    </div>
  </div>

<script>
const CUES = {json.dumps(cues)};
const MOB = "./mobile/";
const IMAGES = [
  "mob_lobby_0.png", "mob_otp_1.png", "mob_otp_2.png", "mob_otp_3.png", "mob_otp_4.png",
  "mob_room_live.png", "mob_sb_open.png", "mob_sb_boom.png", "mob_sb_faaah.png",
  "mob_chess_a.png", "mob_chess_b.png", "mob_impostor.png", "mob_watch.png"
];

window.preloadAssets = async () => {{
  await document.fonts.ready;
  await Promise.all(IMAGES.map(name => new Promise(res => {{
    const im = new Image(); im.onload = res; im.onerror = res; im.src = MOB + name;
  }})));
  return true;
}};

const clamp = (v, lo=0, hi=1) => Math.max(lo, Math.min(hi, v));
const prog = (t, a, b) => clamp((t - a) / Math.max(0.001, b - a));
const easeOut = u => 1 - Math.pow(1 - u, 3);
const spring = u => u <= 0 ? 0 : (u >= 1 ? 1 : 1 - Math.exp(-6.5 * u) * Math.cos(10.5 * u));

const CYAN_RX = /^(discord|browser|4|four|digits|voice|room|14|fourteen|viral|meme|pads|3d|chess|impostor|watch|party|jangamavaani|custom|soundboards|free)$/i;
const MINT_RX = /^(no|download|login|zero|rupee|zero-rupee|server|link|link's|bio|ruin|friend's|call|live)$/i;

function colorize(text) {{
  return text.split(/\\s+/).map(raw => {{
    const clean = raw.replace(/[^a-zA-Z0-9'-]/g, "");
    if (MINT_RX.test(clean)) return `<span class="kw-mint">${{raw}}</span>`;
    if (CYAN_RX.test(clean)) return `<span class="kw-cyan">${{raw}}</span>`;
    return raw;
  }}).join(" ");
}}

const $ = id => document.getElementById(id);
const bgImg = $("bgImg");
const caption = $("caption");
const badge = $("tagBadge");
const flash = $("flash");
const ripple = $("tapRipple");
const endCard = $("endCard");

function setBg(name) {{
  const target = MOB + name;
  if (bgImg.getAttribute("src") !== target) bgImg.setAttribute("src", target);
}}

window.setFrame = (frame, fps=30) => {{
  const t = clamp(frame / fps, 0, CUES.duration);

  flash.style.opacity = "0";
  ripple.style.opacity = "0";

  // Scene selection: full-screen mobile visual choreography
  // Keep end-card lockup crisp while still showing final spoken callout as subtle top line
  if (t >= CUES.t_end) {{
    endCard.style.display = "flex";
    badge.style.display = "none";
    $("capWrap").style.display = "none";
    const lt = t - CUES.t_end;
    const sLogo = spring(prog(lt, 0, 0.55));
    $("endLogo").style.transform = `scale(${{0.65 + 0.35 * sLogo}})`;
    $("endWave").setAttribute("stroke-dashoffset", String(Math.round(180 * (1 - easeOut(prog(lt, 0.08, 0.85))))));
    const sTitle = spring(prog(lt, 0.12, 0.65));
    $("endTitle").style.opacity = String(clamp(prog(lt, 0.12, 0.32)));
    $("endTitle").style.transform = `translateY(${{26 * (1 - sTitle)}}px)`;
    $("endSub").style.opacity = String(easeOut(prog(lt, 0.35, 0.72)));
    const sCta = spring(prog(lt, 0.5, 0.95));
    $("endCta").style.opacity = String(clamp(prog(lt, 0.5, 0.65)));
    $("endCta").style.transform = `scale(${{0.82 + 0.18 * sCta}})`;
    return;
  }}

  endCard.style.display = "none";
  badge.style.display = "block";
  $("capWrap").style.display = "flex";

  let scale = 1.0, tx = 0, ty = 0;

  if (t < CUES.t_room) {{
    // 0 -> room: typing 4-8-2-1 on mobile keypad
    const u = prog(t, 0, CUES.t_room);
    if (u < 0.22) setBg("mob_lobby_0.png");
    else if (u < 0.38) setBg("mob_otp_1.png");
    else if (u < 0.54) setBg("mob_otp_2.png");
    else if (u < 0.70) setBg("mob_otp_3.png");
    else setBg("mob_otp_4.png");
    badge.textContent = u >= 0.70 ? "CODE 4821 · LOCKED" : "ZERO LOGIN · FREE";
    badge.classList.toggle("mint", u >= 0.70);
    scale = 1.0 + u * 0.055;
    if (u >= 0.70 && u < 0.82) {{
      flash.style.background = "radial-gradient(circle, rgba(0,240,160,0.36), transparent 70%)";
      flash.style.opacity = String(1 - (u - 0.70) / 0.12);
    }}
  }} else if (t < CUES.t_sb_open) {{
    // Live voice room 4821
    setBg("mob_room_live.png");
    badge.textContent = "ROOM 4821 · LIVE CALL";
    badge.classList.add("mint");
    const u = prog(t, CUES.t_room, CUES.t_sb_open);
    scale = 1.04 - 0.03 * easeOut(u) + 0.02 * u;
  }} else if (t < CUES.t_vine) {{
    // 14-pad Soundboard opened
    setBg("mob_sb_open.png");
    badge.textContent = "14 VIRAL MEME PADS";
    badge.classList.remove("mint");
    const u = prog(t, CUES.t_sb_open, CUES.t_vine);
    scale = 1.0 + 0.04 * u;
  }} else if (t < CUES.t_faaah) {{
    // VINE BOOM hit! Exact tap ripple + punch-in + screen shake!
    setBg("mob_sb_boom.png");
    badge.textContent = "LIVE TAP · VINE BOOM";
    badge.classList.remove("mint");
    const lt = t - CUES.t_vine;
    scale = 1.08 - 0.05 * easeOut(prog(lt, 0, 0.45));
    const sh = Math.exp(-lt * 14) * 18;
    tx = Math.sin(lt * 92) * sh;
    ty = Math.cos(lt * 108) * sh * 0.7;
    if (lt < 0.35) {{
      flash.style.background = "radial-gradient(circle at 72% 28%, rgba(56,189,248,0.48), transparent 65%)";
      flash.style.opacity = String(Math.exp(-lt * 11));
    }}
    const ru = prog(lt, 0, 0.55);
    if (ru < 1) {{
      ripple.style.left = "770px"; ripple.style.top = "495px";
      ripple.style.borderColor = "#38BDF8";
      ripple.style.opacity = String((1 - ru) * 0.95);
      ripple.style.transform = `scale(${{0.35 + ru * 1.65}})`;
    }}
  }} else if (t < CUES.t_chess) {{
    // FAAAH hit! Exact tap ripple + punch-in + screen shake!
    setBg("mob_sb_faaah.png");
    badge.textContent = "LIVE TAP · FAAAH";
    badge.classList.add("mint");
    const lt = t - CUES.t_faaah;
    scale = 1.09 - 0.05 * easeOut(prog(lt, 0, 0.45));
    const sh = Math.exp(-lt * 13) * 18;
    tx = Math.sin(lt * 96) * sh;
    ty = Math.cos(lt * 114) * sh * 0.7;
    if (lt < 0.35) {{
      flash.style.background = "radial-gradient(circle at 28% 28%, rgba(0,240,160,0.46), transparent 65%)";
      flash.style.opacity = String(Math.exp(-lt * 11));
    }}
    const ru = prog(lt, 0, 0.55);
    if (ru < 1) {{
      ripple.style.left = "290px"; ripple.style.top = "495px";
      ripple.style.borderColor = "#00F0A0";
      ripple.style.opacity = String((1 - ru) * 0.95);
      ripple.style.transform = `scale(${{0.35 + ru * 1.65}})`;
    }}
  }} else if (t < CUES.t_chess_move) {{
    setBg("mob_chess_a.png");
    badge.textContent = "3D HARDWARE CHESS";
    badge.classList.remove("mint");
    scale = 1.01 + 0.04 * prog(t, CUES.t_chess, CUES.t_chess_move);
  }} else if (t < CUES.t_impostor) {{
    setBg("mob_chess_b.png");
    badge.textContent = "CHECKMATE · 1V1 LIVE";
    badge.classList.add("mint");
    const lt = t - CUES.t_chess_move;
    scale = 1.07 - 0.04 * easeOut(prog(lt, 0, 0.38));
    if (lt < 0.25) {{
      flash.style.background = "radial-gradient(circle, rgba(56,189,248,0.34), transparent 70%)";
      flash.style.opacity = String(1 - lt / 0.25);
    }}
  }} else if (t < CUES.t_watch) {{
    setBg("mob_impostor.png");
    badge.textContent = "IMPOSTOR · 5 GAMES";
    badge.classList.remove("mint");
    scale = 1.01 + 0.05 * prog(t, CUES.t_impostor, CUES.t_watch);
  }} else {{
    setBg("mob_watch.png");
    badge.textContent = "WATCH PARTY · SYNCED";
    badge.classList.add("mint");
    scale = 1.01 + 0.05 * prog(t, CUES.t_watch, CUES.t_end);
  }}

  bgImg.style.transform = `translate3d(${{tx.toFixed(1)}}px, ${{ty.toFixed(1)}}px, 0) scale(${{scale.toFixed(4)}})`;

  // Active 2-3 word caption
  let active = null;
  for (const ch of CUES.chunks) {{
    if (t >= ch.start - 0.04 && t <= ch.end + 0.10) {{
      active = ch;
    }}
  }}
  if (active) {{
    caption.className = active.sfx === "cyan" ? "sfx-cyan" : (active.sfx === "mint" ? "sfx-mint" : "");
    caption.innerHTML = active.sfx ? active.text : colorize(active.text);
    const pop = spring(prog(t, active.start - 0.04, active.start + 0.20));
    caption.style.transform = `scale(${{0.82 + 0.18 * pop}})`;
    caption.style.opacity = "1";
  }} else {{
    caption.style.opacity = "0";
  }}
}};

window.setFrame(0, 30);
</script>
</body>
</html>
"""
    HTML_PATH.write_text(html, encoding="utf-8")
    return cues


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def start_server(directory: Path):
    handler = functools.partial(QuietHandler, directory=str(directory))
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, httpd.server_address[1]


def main() -> int:
    if not AUDIO_MP3.exists() or not TIMELINE_JSON.exists():
        raise FileNotFoundError("Run build_17s_audio.py first!")

    tl = json.loads(TIMELINE_JSON.read_text(encoding="utf-8"))
    cues = write_composer_html(tl)
    dur = float(cues["duration"])
    total_frames = int(round(dur * FPS))
    print(f"Rendering janga-17s-aivoice-clean.mp4 ({W}x{H} @ {FPS}fps, {dur:.3f}s, {total_frames} frames)...", flush=True)
    print(f"Cues: room={cues['t_room']}s | sb={cues['t_sb_open']}s | vine={cues['t_vine']}s | faaah={cues['t_faaah']}s | chess={cues['t_chess']}s->{cues['t_chess_move']}s | imp={cues['t_impostor']}s | watch={cues['t_watch']}s | end={cues['t_end']}s", flush=True)

    httpd, port = start_server(PROMO_DIR)
    url = f"http://127.0.0.1:{port}/.cache17/composer17.html"
    ffmpeg_cmd = [
        "ffmpeg", "-y",
        "-f", "image2pipe", "-vcodec", "mjpeg", "-framerate", str(FPS), "-i", "-",
        "-i", str(AUDIO_MP3),
        "-map", "0:v:0", "-map", "1:a:0",
        "-c:v", "libx264", "-preset", "medium", "-crf", "18",
        "-profile:v", "high", "-level", "4.2", "-pix_fmt", "yuv420p",
        "-r", str(FPS), "-g", str(FPS * 2),
        "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
        "-t", f"{dur:.3f}", "-movflags", "+faststart",
        str(OUT_MP4),
    ]
    t0 = time.time()
    ff = subprocess.Popen(ffmpeg_cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    assert ff.stdin is not None
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(headless=True, args=["--disable-dev-shm-usage", "--no-sandbox", "--use-gl=angle", "--use-angle=metal"])
            pg = b.new_page(viewport={"width": W, "height": H}, device_scale_factor=1)
            pg.goto(url, wait_until="load")
            pg.evaluate("() => window.preloadAssets()")
            pg.evaluate("([f, fps]) => window.setFrame(f, fps)", [0, FPS])
            pg.wait_for_timeout(120)
            for f in range(total_frames):
                pg.evaluate("([f, fps]) => window.setFrame(f, fps)", [f, FPS])
                ff.stdin.write(pg.screenshot(type="jpeg", quality=94, animations="allow"))
                if f % 90 == 0 or f == total_frames - 1:
                    print(f"  [17s] frame {f+1}/{total_frames} ({(f+1)/total_frames*100:5.1f}%) · {time.time()-t0:4.1f}s", flush=True)
            b.close()
        ff.stdin.close()
        err = ff.stderr.read().decode("utf-8", errors="ignore") if ff.stderr else ""
        rc = ff.wait()
        if rc != 0:
            raise RuntimeError(f"FFmpeg failed ({rc}):\n{err[-800:]}")
    finally:
        httpd.shutdown()

    print(f"Done: {OUT_MP4} ({OUT_MP4.stat().st_size/(1024*1024):.2f} MB in {time.time()-t0:.1f}s)", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
