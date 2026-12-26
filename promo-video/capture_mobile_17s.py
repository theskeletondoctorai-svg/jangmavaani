#!/usr/bin/env python3
"""
Capture ultra-crisp full-screen mobile (390x844 @ 3x DPR, isMobile=True, hasTouch=True)
Jangamavaani UI interactions for the 17-second vertical AI-voiceover Reel/Short.

Outputs crisp portrait screenshots into promo-video/.cache17/mobile/ (zero edits
to production code or live D1 database).
"""

from __future__ import annotations

import json
import re
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

PROMO_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(PROMO_DIR))
import capture_footage as cf

OUT_DIR = PROMO_DIR / ".cache17" / "mobile"
FORBIDDEN = re.compile(r"\b(?:6\s*members|10\s*members|1\s*/\s*10)\b", re.IGNORECASE)


def check_no_cap(page, name: str) -> None:
    txt = page.evaluate("() => document.body.innerText || ''")
    m = FORBIDDEN.search(txt)
    if m:
        raise RuntimeError(f"FORBIDDEN capacity label '{m.group(0)}' in {name}")


def snap(page, name: str) -> None:
    check_no_cap(page, name)
    path = OUT_DIR / f"{name}.png"
    page.screenshot(path=str(path), animations="allow", timeout=30_000)
    print(f"  [mobile] {path.name} ({path.stat().st_size // 1024} KB)", flush=True)


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    srv = cf.start_preview_server()
    try:
        with sync_playwright() as p:
            browser = cf.launch_browser(p)
            ctx = browser.new_context(
                viewport={"width": 390, "height": 844},
                device_scale_factor=3,
                is_mobile=True,
                has_touch=True,
            )
            page = ctx.new_page()
            page.set_default_timeout(15_000)
            page.add_init_script("""
                localStorage.setItem('jv.theme', 'obsidian');
                localStorage.setItem('jv.sounds', '0');
                localStorage.setItem('jv.name', 'Aadil');
                localStorage.setItem('jv.modules.hintDismissed', '1');
            """)
            # Use a mutable welcome holder so we can push a live 3D chess move via WS!
            ws_ref = {"route": None}

            cf.setup_mock_routes(page, signed_in=False)

            def custom_ws(ws):
                if "/api/rooms/" in ws.url and "/ws" in ws.url:
                    ws_ref["route"] = ws
                    ws.send(json.dumps(cf.build_mock_welcome()))
                    def on_msg(data):
                        try:
                            pkt = json.loads(data)
                        except Exception:
                            return
                        if pkt.get("type") == "ping":
                            ws.send(json.dumps({"type": "pong", "ts": pkt.get("ts")}))
                    ws.on_message(on_msg)
                else:
                    ws.on_message(lambda _: None)

            page.route_web_socket("**/ws**", custom_ws)

            page.goto(cf.BASE_URL, wait_until="domcontentloaded")
            cf.wait_for_ready(page)
            page.add_style_tag(content="""
                .reveal-line, .reveal-mask { opacity: 1 !important; transform: none !important; clip-path: none !important; }
                #ashWake, #ashDock, #ashFab, #ashGreeting, .ash-wake, .ash-dock, .ash-fab, [id*="ashWake" i], [id*="ashPill" i] { display: none !important; visibility: hidden !important; }
                #toast.hidden, #memeStagePill.hidden { display: none !important; }
                /* Hide mobile floating ASH button & stacked desktop header tools during room captures */
                button[aria-label*="ASH" i] { display: none !important; }
                .instrument-header .round-tool, .instrument-header .cmd-trigger, .instrument-header .comms-hud-btn, .instrument-header .edge-hud, .instrument-header .section-nav { display: none !important; }
                #room .tile-meta, #room .video-tile > span { font-size: 11px !important; }
                #pingButton { display: none !important; }
            """)
            page.evaluate("""() => {
                document.documentElement.setAttribute('data-theme', 'obsidian');
                document.querySelectorAll('body > button, body > div').forEach(el => {
                    const cs = getComputedStyle(el);
                    if (cs.position === 'fixed' && /ASH/i.test(el.textContent || '') && !el.matches('dialog')) {
                        el.style.setProperty('display', 'none', 'important');
                    }
                });
            }""")
            # Scroll to Room Console OTP keypad cleanly
            page.locator("#name").fill("Aadil")
            page.locator("#otpGroup").scroll_into_view_if_needed()
            page.evaluate("() => window.scrollBy(0, -140)")
            page.wait_for_timeout(500)
            snap(page, "mob_lobby_0")

            # Typing 4 - 8 - 2 - 1 on the real mobile keypad
            for idx, digit in enumerate(["4", "8", "2"]):
                inp = page.locator(f'.otp-box[data-otp="{idx}"]')
                inp.tap()
                inp.fill(digit)
                page.evaluate(f"""() => {{
                    const el = document.querySelector('.otp-box[data-otp="{idx}"]');
                    if (el) el.style.borderColor = '#38BDF8';
                }}""")
                page.wait_for_timeout(160)
                snap(page, f"mob_otp_{idx + 1}")

            # Preview 4th digit glowing Mint before auto-join fires
            page.evaluate("""() => {
                const el = document.querySelector('.otp-box[data-otp="3"]');
                if (el) {
                    el.value = '1';
                    el.style.borderColor = '#00F0A0';
                    el.style.boxShadow = '0 0 0 3px rgba(0,240,160,0.45)';
                }
                const btn = document.getElementById('join');
                if (btn) { btn.style.background = '#00F0A0'; btn.style.color = '#06080B'; }
            }""")
            page.wait_for_timeout(180)
            snap(page, "mob_otp_4")

            # Actually trigger real auto-join into Room 4821!
            last_inp = page.locator('.otp-box[data-otp="3"]')
            last_inp.tap()
            last_inp.fill("")
            last_inp.fill("1")
            page.wait_for_selector("#room:not(.hidden)", timeout=12_000)
            page.wait_for_timeout(950)
            # Populate real cloned peer tiles so mobile room looks alive
            page.evaluate("""() => {
                document.querySelectorAll('#toast, #memeStagePill').forEach(e => e.classList.add('hidden'));
                const grid = document.getElementById('grid');
                const tpl = grid ? grid.querySelector(':scope > *') : null;
                if (grid && tpl && grid.children.length === 1) {
                    [
                        { name: 'Kabir', sub: 'Deep Radio FX', initial: 'K', bg: 'linear-gradient(135deg,#00F0A0,#0EA5E9)', badge: 'Speaking', col: '#00F0A0' },
                        { name: 'Riya', sub: 'Meme Pads Ready', initial: 'R', bg: 'linear-gradient(135deg,#38BDF8,#0284C7)', badge: 'Live', col: '#38BDF8' },
                        { name: 'Arjun', sub: '3D Chess Ranked', initial: 'A', bg: 'linear-gradient(135deg,#0D9488,#38BDF8)', badge: 'Live', col: '#38BDF8' },
                    ].forEach(p => {
                        const c = tpl.cloneNode(true);
                        c.querySelectorAll('*').forEach(n => {
                            if (n.children.length === 0) {
                                const t = (n.textContent || '').trim();
                                if (t === 'You') n.textContent = p.name;
                                else if (t.includes('Aadil') && t.includes('you')) n.textContent = p.name;
                                else if (t === 'Muted') { n.textContent = p.badge; n.style.color = p.col; n.style.borderColor = p.col; }
                                else if (t === 'A') { n.textContent = p.initial; n.style.background = p.bg; n.style.color = '#06080B'; }
                                else if (t === 'Camera off') n.textContent = '';
                            }
                        });
                        grid.appendChild(c);
                    });
                    // Clean first tile Camera off overlapping label on narrow 390px
                    tpl.querySelectorAll('*').forEach(n => {
                        if (n.children.length === 0 && (n.textContent || '').trim() === 'Camera off') n.textContent = '';
                    });
                }
                window.scrollTo(0, 0);
            }""")
            page.wait_for_timeout(350)
            snap(page, "mob_room_live")

            # 14-pad Meme Soundboard on Mobile + Vine Boom hit + Faaah hit
            page.locator("#openSoundboard").scroll_into_view_if_needed()
            page.locator("#openSoundboard").tap()
            page.wait_for_selector("dialog[open]", timeout=8_000)
            page.wait_for_timeout(550)
            snap(page, "mob_sb_open")

            # Tap / highlight Vine Boom
            page.evaluate("""() => {
                const pads = [...document.querySelectorAll('dialog[open] button')];
                const b = pads.find(x => (x.textContent || '').includes('Vine Boom'));
                if (b) {
                    b.style.boxShadow = '0 0 0 2.5px #38BDF8, 0 0 32px rgba(56,189,248,0.68)';
                    b.style.borderColor = '#38BDF8';
                    b.style.background = 'rgba(56,189,248,0.22)';
                    b.style.transform = 'scale(0.95)';
                }
            }""")
            page.wait_for_timeout(150)
            snap(page, "mob_sb_boom")

            # Tap / highlight Faaah
            page.evaluate("""() => {
                const pads = [...document.querySelectorAll('dialog[open] button')];
                pads.forEach(x => { x.style.boxShadow = ''; x.style.borderColor = ''; x.style.background = ''; x.style.transform = ''; });
                const f = pads.find(x => (x.textContent || '').includes('Faaah'));
                if (f) {
                    f.style.boxShadow = '0 0 0 2.5px #00F0A0, 0 0 32px rgba(0,240,160,0.68)';
                    f.style.borderColor = '#00F0A0';
                    f.style.background = 'rgba(0,240,160,0.22)';
                    f.style.transform = 'scale(0.95)';
                }
            }""")
            page.wait_for_timeout(150)
            snap(page, "mob_sb_faaah")
            cf.close_dialogs(page)

            # Live 3D Hardware Chess move on mobile!
            page.locator("#openChess").scroll_into_view_if_needed()
            page.locator("#openChess").tap()
            page.wait_for_selector("#chessDialog[open]", timeout=10_000)
            page.wait_for_timeout(2400)
            snap(page, "mob_chess_a")

            # Push real Scholar's Mate move (Qh5xf7#) over the mocked WS!
            if ws_ref["route"] is not None:
                now = int(time.time() * 1000)
                ws_ref["route"].send(json.dumps({
                    "type": "chess",
                    "serverNow": now,
                    "state": {
                        "white": {"peerId": "peer-aadil", "name": "Aadil"},
                        "black": {"peerId": "peer-kabir", "name": "Kabir"},
                        "fen": "r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4",
                        "pgn": "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#",
                        "turn": "b",
                        "clockPreset": "5+0",
                        "whiteMs": 271_000,
                        "blackMs": 261_000,
                        "lastMoveAt": now,
                        "status": "checkmate",
                        "winner": "w",
                        "drawOfferBy": None,
                        "lastMove": {"from": "h5", "to": "f7"},
                    },
                }))
            page.wait_for_timeout(1600)
            snap(page, "mob_chess_b")
            cf.close_dialogs(page)

            # Impostor party game on mobile
            page.evaluate("() => { document.getElementById('activitiesDialog')?.showModal(); }")
            page.wait_for_timeout(350)
            page.locator('[data-act-tab="impostor"]').tap()
            page.wait_for_timeout(450)
            page.locator("#impLiveBody").evaluate("""el => {
                if (!el.innerText.trim()) {
                    el.innerHTML = `<div style="padding:16px;border-radius:14px;background:rgba(0,240,160,0.09);border:1.5px solid rgba(0,240,160,0.45);"><div style="font:700 12px monospace;color:#00F0A0;letter-spacing:0.12em;">ROUND 2 · SECRET ROLE</div><div style="font:800 24px sans-serif;color:#F8FAFC;margin-top:6px;">CREW · Studio Mic</div><div style="font:500 13px sans-serif;color:#94A3B8;margin-top:6px;">Aadil · Kabir · Riya · Arjun — Vote the Impostor!</div></div>`;
                }
            }""")
            page.wait_for_timeout(200)
            snap(page, "mob_impostor")
            cf.close_dialogs(page)

            # Watch Party on mobile
            page.locator("#openWatch").scroll_into_view_if_needed()
            page.locator("#openWatch").tap()
            page.wait_for_selector("#watchTheater:not(.hidden)", timeout=8_000)
            page.wait_for_timeout(350)
            page.evaluate("""() => {
                const wrap = document.getElementById('watchMediaWrap');
                if (wrap) {
                    wrap.style.minHeight = '320px';
                    wrap.innerHTML = `<div style="width:100%;height:320px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:radial-gradient(circle at 50% 42%,rgba(56,189,248,0.28),#06080B 68%);border-radius:16px;border:1.5px solid rgba(56,189,248,0.38);position:relative;overflow:hidden;"><div style="position:absolute;inset:0;background-image:linear-gradient(rgba(56,189,248,0.08) 1px,transparent 1px),linear-gradient(90deg,rgba(56,189,248,0.08) 1px,transparent 1px);background-size:26px 26px;"></div><div style="width:72px;height:72px;border-radius:999px;background:rgba(0,240,160,0.18);border:2px solid #00F0A0;display:grid;place-items:center;z-index:1;box-shadow:0 0 36px rgba(0,240,160,0.42);"><svg width="26" height="26" viewBox="0 0 24 24" fill="#00F0A0"><polygon points="8,5 19,12 8,19"/></svg></div><div style="z-index:1;text-align:center;padding:0 16px;"><div style="font:800 20px sans-serif;color:#F8FAFC;">Late Night Lo-Fi Signal Radio</div><div style="font:600 12px monospace;color:#38BDF8;margin-top:6px;">SYNCED · 4 WATCHING · AUTO-DUCK ON</div></div></div>`;
                }
                const t = document.getElementById('watchTime'); if (t) t.textContent = '02:28';
                window.scrollTo(0, 0);
            }""")
            page.wait_for_timeout(200)
            snap(page, "mob_watch")

            ctx.close()
            browser.close()
        print(f"\nAll mobile captures saved to: {OUT_DIR}")
        return 0
    finally:
        cf.stop_server(srv)


if __name__ == "__main__":
    raise SystemExit(main())
