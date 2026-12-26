/*
 * Deterministic frame-by-frame motion-graphics engine for Jangamavaani Launch Promo.
 * Exposes window.setFrame(frame, fps) and window.PROMO_META = { duration: 34.0 }.
 * Zero randomness per frame, zero external CDNs, strict Obsidian/Cyan/Mint palette.
 */

(function () {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get("format") === "yt" ? "yt" : "reel";
  const debugSafe = params.get("safezone") === "1";

  document.body.classList.remove("mode-reel", "mode-yt");
  document.body.classList.add(mode === "yt" ? "mode-yt" : "mode-reel");
  if (debugSafe) document.body.classList.add("debug-safe");

  const DURATION = 34.0;
  window.PROMO_META = { duration: DURATION, mode };

  const CAP = "../assets/captures/";

  // ---------- Deterministic Easing Helpers ----------
  const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const prog = (t, t0, t1) => clamp((t - t0) / Math.max(0.0001, t1 - t0));

  // Fast crisp ease-out (Apple-style deceleration)
  const easeOutCubic = (u) => 1 - Math.pow(1 - u, 3);
  const easeOutExpo = (u) => (u >= 1 ? 1 : 1 - Math.pow(2, -10 * u));
  const easeInOutCubic = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);

  // Damped spring overshoot (0 -> ~1.06 -> 1)
  function spring(u, stiffness = 9.5, damping = 6.2) {
    if (u <= 0) return 0;
    if (u >= 1) return 1;
    return 1 - Math.exp(-damping * u) * Math.cos(stiffness * u);
  }

  // Beat pulse at 120 BPM (0.50s per beat)
  function beatPulse(t, decay = 7.0) {
    if (t < 3.0 || t >= 30.0) return 0;
    const phase = (t % 0.5) / 0.5;
    return Math.exp(-phase * decay);
  }

  // Transition boundaries for Ice Cyan scanline sweep
  const CUTS = [3.0, 7.5, 13.0, 19.5, 25.5, 30.0];

  // Cached DOM references
  const $ = (id) => document.getElementById(id);
  const scenes = {
    s1: $("s1"),
    s2: $("s2"),
    s3: $("s3"),
    s4: $("s4"),
    s5: $("s5"),
    s6: $("s6"),
    s7: $("s7"),
  };

  // Preload helper so render_videos.py never captures a half-decoded PNG
  const IMG_LIST = [
    "hero_titanium.png",
    "hero_carbon.png",
    "hero_gold.png",
    "hero_blueprint_hw.png",
    "otp_lobby_full.png",
    "otp_console.png",
    "room_active_overview.png",
    "room_soundboard_card.png",
    "room_soundboard_boom.png",
    "room_soundboard_faaah.png",
    "room_mixer_card.png",
    "chess_3d_card.png",
    "party_impostor.png",
    "room_blueprint_card.png",
    "party_wheel.png",
    "room_watch_card.png",
    "room_thermal_card.png",
    "comms_squads_card.png",
  ];
  const imgCache = {};
  window.preloadAssets = async function () {
    await document.fonts.ready;
    await Promise.all(
      IMG_LIST.map(
        (name) =>
          new Promise((resolve) => {
            const im = new Image();
            im.onload = () => {
              imgCache[name] = im;
              resolve();
            };
            im.onerror = () => resolve();
            im.src = CAP + name;
          })
      )
    );
    return true;
  };

  // Track active image src to avoid redundant DOM mutations
  function setImgSrc(el, filename, isContain = false) {
    const target = CAP + filename;
    if (el.getAttribute("src") !== target) {
      el.setAttribute("src", target);
    }
    if (isContain) el.classList.add("contain");
    else el.classList.remove("contain");
  }

  function applyLayoutStatic() {
    // Configure responsive geometry once for Reel vs YouTube
    if (mode === "yt") {
      // Scene 1 frame — tight match to 16:10 hero
      $("s1Frame").style.width = "1020px";
      $("s1Frame").style.height = "615px";
      $("s1Frame").style.margin = "0 auto";
      // Scene 2
      $("s2Visual").style.flexDirection = "row";
      $("s2Visual").style.gap = "42px";
      $("s2Frame").style.width = "1080px";
      $("s2Frame").style.height = "610px";
      $("s2Body").style.height = "calc(100% - 34px)";
      // Scene 3 — snug frame ratio for Soundboard/Mixer vertical dialogs
      $("s3Frame").style.width = "760px";
      $("s3Frame").style.height = "625px";
      $("s3Body").style.height = "calc(100% - 34px)";
      // Scene 4
      $("s4Frame").style.width = "920px";
      $("s4Frame").style.height = "595px";
      $("s4Body").style.height = "calc(100% - 34px)";
      // Scene 5 triad cleanly spaced side-by-side (zero overlap across 1744px)
      $("s5CardWatch").style.cssText = "position:absolute;left:0;top:115px;width:575px;height:365px;";
      $("s5CardWatch").querySelector(".frame-body").style.height = "calc(100% - 34px)";
      $("s5CardThermal").style.cssText = "position:absolute;left:598px;top:40px;width:580px;height:520px;";
      $("s5CardThermal").querySelector(".frame-body").style.height = "calc(100% - 34px)";
      $("s5CardSquads").style.cssText = "position:absolute;right:0;top:40px;width:542px;height:520px;";
      $("s5CardSquads").querySelector(".frame-body").style.height = "calc(100% - 34px)";
    } else {
      // 9:16 Reels vertical stacked composition inside safe zone (852x1210)
      $("s1Frame").style.height = "585px";
      $("s2Frame").style.height = "510px";
      $("s2Body").style.height = "calc(100% - 34px)";
      $("s3Frame").style.width = "735px";
      $("s3Frame").style.height = "780px";
      $("s3Body").style.height = "calc(100% - 34px)";
      $("s4Frame").style.width = "830px";
      $("s4Frame").style.height = "675px";
      $("s4Body").style.height = "calc(100% - 34px)";
      // Scene 5 triad stacked cleanly inside safe area
      $("s5CardWatch").style.cssText = "position:absolute;left:0;top:12px;width:820px;height:365px;";
      $("s5CardWatch").querySelector(".frame-body").style.height = "calc(100% - 34px)";
      $("s5CardThermal").style.cssText = "position:absolute;right:0;top:245px;width:675px;height:400px;";
      $("s5CardThermal").querySelector(".frame-body").style.height = "calc(100% - 34px)";
      $("s5CardSquads").style.cssText = "position:absolute;left:0;top:465px;width:680px;height:385px;";
      $("s5CardSquads").querySelector(".frame-body").style.height = "calc(100% - 34px)";
    }
  }
  applyLayoutStatic();

  function activateScene(id) {
    for (const [k, el] of Object.entries(scenes)) {
      if (k === id) el.classList.add("active");
      else el.classList.remove("active");
    }
  }

  // ---------- Scene Renderers ----------

  function renderS1(t) {
    // 0.00 – 3.00s | THE HOOK
    const u = prog(t, 0, 3.0);
    const bp = beatPulse(t);

    // Kicker + headline reveal
    const kIn = easeOutCubic(prog(t, 0.02, 0.35));
    $("s1Kicker").style.opacity = String(kIn);
    $("s1Kicker").style.transform = `translateY(${lerp(18, 0, kIn)}px)`;

    const hIn = spring(prog(t, 0.05, 0.62), 8.2, 6.4);
    $("s1Title").style.opacity = String(clamp(prog(t, 0.05, 0.25)));
    $("s1Title").style.transform = `translateY(${lerp(36, 0, hIn)}px) scale(${lerp(0.95, 1, hIn)})`;

    // Chassis fast cuts: Titanium -> Carbon -> Gold -> Blueprint wireframe
    const img = $("s1Img");
    const lbl = $("s1ChromeLabel");
    if (t < 1.35) {
      setImgSrc(img, "hero_titanium.png", true);
      lbl.textContent = "3D HARDWARE · TITANIUM CHASSIS";
    } else if (t < 1.90) {
      setImgSrc(img, "hero_carbon.png", true);
      lbl.textContent = "CHASSIS SWITCH · CARBON EDITION";
    } else if (t < 2.40) {
      setImgSrc(img, "hero_gold.png", true);
      lbl.textContent = "CHASSIS SWITCH · GOLD EDITION";
    } else {
      setImgSrc(img, "hero_blueprint_hw.png", true);
      lbl.textContent = "BLUEPRINT MODE · CAD WIREFRAME";
    }

    const fIn = spring(prog(t, 0.06, 0.85), 9.0, 6.0);
    const zoom = lerp(1.16, 1.0, easeOutExpo(prog(t, 0.0, 1.0))) + Math.sin(u * Math.PI) * 0.02 + bp * 0.01;
    const rx = lerp(10, 1.5, easeOutCubic(prog(t, 0.0, 1.6)));
    const ry = lerp(-6, 2.5, easeInOutCubic(u));
    $("s1Frame").style.transform = `translateY(${lerp(42, 0, fIn)}px) scale(${zoom}) rotateX(${rx}deg) rotateY(${ry}deg)`;
    $("s1Frame").style.opacity = String(clamp(prog(t, 0.0, 0.16)));

    // Shake micro-kick on Vine Boom @ 0.06s
    if (t >= 0.06 && t < 0.42) {
      const sh = Math.exp(-(t - 0.06) * 14) * 12;
      const sx = Math.sin((t - 0.06) * 95) * sh;
      const sy = Math.cos((t - 0.06) * 110) * sh * 0.6;
      $("s1Visual").style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
    } else {
      $("s1Visual").style.transform = "translate(0,0)";
    }

    const bIn = spring(prog(t, 0.45, 0.95));
    $("s1Badge").style.opacity = String(clamp(bIn));
    $("s1Badge").style.transform = `scale(${lerp(0.7, 1, bIn)})`;

    const cIn = easeOutCubic(prog(t, 0.25, 0.6));
    $("s1Caption").style.opacity = String(cIn);
    $("s1Caption").style.transform = `translateY(${lerp(20, 0, cIn)}px)`;

    // Shockwave ring & impact flash on 0.06s drop
    const ringU = prog(t, 0.06, 0.78);
    if (ringU > 0 && ringU < 1) {
      $("shockRing").style.opacity = String((1 - ringU) * 0.9);
      $("shockRing").style.transform = `scale(${lerp(0.3, 6.2, easeOutExpo(ringU))})`;
    } else {
      $("shockRing").style.opacity = "0";
    }
    $("impactFlash").style.opacity = String(t >= 0.05 && t < 0.5 ? Math.exp(-(t - 0.05) * 12) * 0.62 : 0);
  }

  function renderS2(t) {
    // 3.00 – 7.50s | 4-DIGIT INSTANT ROOMS
    const lt = t - 3.0;
    const hIn = easeOutCubic(prog(lt, 0.0, 0.42));
    $("s2Kicker").style.opacity = String(hIn);
    $("s2Title").style.opacity = String(hIn);
    $("s2Title").style.transform = `translateY(${lerp(24, 0, hIn)}px)`;

    const enteredRoom = t >= 5.75;
    const s2Img = $("s2Img");
    const s2Lbl = $("s2ChromeLabel");
    if (!enteredRoom) {
      setImgSrc(s2Img, mode === "yt" ? "otp_lobby_full.png" : "otp_console.png", true);
      s2Lbl.textContent = "ROOM CONSOLE · ZERO LOGIN";
    } else {
      setImgSrc(s2Img, "room_active_overview.png", true);
      s2Lbl.textContent = "ROOM 4821 · CONNECTED LIVE";
    }

    const fIn = spring(prog(lt, 0.05, 0.68));
    const zoomPop = enteredRoom ? lerp(1.06, 1.0, easeOutCubic(prog(t, 5.75, 6.35))) : 1.0;
    const rx = enteredRoom ? lerp(5, 0, easeOutCubic(prog(t, 5.75, 6.3))) : lerp(8, 2, easeOutCubic(prog(lt, 0, 1.0)));
    const ry = Math.sin(lt * 0.7) * 2.5;
    $("s2Frame").style.transform = `translateY(${lerp(40, 0, fIn)}px) scale(${lerp(0.92, 1, fIn) * zoomPop}) rotateX(${rx}deg) rotateY(${ry}deg)`;
    $("s2Frame").classList.toggle("mint-rim", t >= 5.45);

    // Animated OTP typing synced with audio clicks @ 3.85, 4.25, 4.65, 5.05 + lock @ 5.45
    const digits = ["4", "8", "2", "1"];
    const times = [3.85, 4.25, 4.65, 5.05];
    const locked = t >= 5.45;
    for (let i = 0; i < 4; i++) {
      const tile = $("d" + i);
      if (t >= times[i]) {
        tile.textContent = digits[i];
        tile.classList.toggle("filled", !locked);
        tile.classList.toggle("locked", locked);
        const pop = spring(prog(t, times[i], times[i] + 0.32), 11, 6.5);
        tile.style.transform = `scale(${lerp(0.76, 1.0, pop)})`;
      } else {
        tile.textContent = "–";
        tile.classList.remove("filled", "locked");
        tile.style.transform = "scale(1)";
      }
    }

    const otpCard = $("s2OtpCard");
    if (enteredRoom) {
      if (mode === "yt") {
        otpCard.style.opacity = "1";
        otpCard.style.transform = "scale(1)";
        otpCard.style.borderColor = "rgba(0, 240, 160, 0.55)";
        otpCard.style.boxShadow = "inset 0 1px 0 rgba(255,255,255,0.18), 0 0 42px rgba(0,240,160,0.22)";
      } else {
        const out = prog(t, 5.75, 6.12);
        otpCard.style.opacity = String(1 - out * 0.15);
        otpCard.style.transform = `scale(${lerp(1, 0.96, out)})`;
        otpCard.style.borderColor = "rgba(0, 240, 160, 0.55)";
      }
    } else {
      const cardIn = spring(prog(lt, 0.2, 0.7));
      otpCard.style.opacity = String(clamp(cardIn));
      otpCard.style.transform = `scale(${lerp(0.88, 1, cardIn)})`;
      otpCard.style.borderColor = "rgba(56, 189, 248, 0.35)";
    }
    $("s2OtpLabel").textContent = locked ? "✓ SIGNAL LOCKED · JOINING 4821" : "SYNC CODE // ZERO LOGIN";
    $("s2OtpLabel").style.color = locked ? "#00F0A0" : "#94A3B8";

    const lockB = $("s2LockBadge");
    if (locked) {
      const lb = spring(prog(t, 5.45, 5.9));
      lockB.style.opacity = String(clamp(lb));
      lockB.style.transform = `scale(${lerp(0.65, 1, lb)})`;
    } else {
      lockB.style.opacity = "0";
    }

    $("s2Caption").style.opacity = String(easeOutCubic(prog(lt, 0.2, 0.6)));
    $("s2Caption").style.transform = `translateY(${lerp(20, 0, easeOutCubic(prog(lt, 0.2, 0.6)))}px)`;
    $("shockRing").style.opacity = t >= 5.45 && t < 6.0 ? String((1 - prog(t, 5.45, 6.0)) * 0.75) : "0";
    $("shockRing").style.borderColor = "#00F0A0";
    $("shockRing").style.transform = `scale(${lerp(0.35, 5.2, prog(t, 5.45, 6.0))})`;
  }

  function renderS3(t) {
    // 7.50 – 13.00s | VIRAL MEME SOUNDBOARD + VOICE FX
    const lt = t - 7.5;
    const hIn = easeOutCubic(prog(lt, 0.0, 0.35));
    $("s3Kicker").style.opacity = String(hIn);
    $("s3Title").style.opacity = String(hIn);
    $("s3Title").style.transform = `translateY(${lerp(20, 0, hIn)}px)`;

    const img = $("s3Img");
    const lbl = $("s3ChromeLabel");
    const pill = $("s3HitPill");
    const frame = $("s3Frame");

    let hitTime = -1;
    let punch = 1.0;
    let rx = 2.0, ry = 0;

    if (t < 8.15) {
      setImgSrc(img, "room_soundboard_card.png", true);
      lbl.textContent = "VIRAL MEME SOUNDBOARD · 14 PADS";
      pill.style.opacity = "0";
      frame.classList.remove("mint-rim");
      ry = lerp(-8, -2, prog(t, 7.5, 8.15));
    } else if (t < 9.55) {
      hitTime = 8.15;
      setImgSrc(img, "room_soundboard_boom.png", true);
      lbl.textContent = "PAD 02 · VINE BOOM TRIGGERED";
      pill.textContent = "💣 VINE BOOM";
      pill.classList.remove("is-mint");
      pill.style.opacity = "1";
      frame.classList.remove("mint-rim");
      punch = lerp(1.09, 1.01, easeOutExpo(prog(t, 8.15, 8.75)));
      ry = lerp(5, -2, easeOutCubic(prog(t, 8.15, 9.55)));
    } else if (t < 11.15) {
      hitTime = 9.55;
      setImgSrc(img, "room_soundboard_faaah.png", true);
      lbl.textContent = "PAD 01 · FAAAH TRIGGERED";
      pill.textContent = "😤 FAAAH";
      pill.classList.add("is-mint");
      pill.style.opacity = "1";
      frame.classList.add("mint-rim");
      punch = lerp(1.08, 1.01, easeOutExpo(prog(t, 9.55, 10.1)));
      ry = lerp(-6, 3, easeOutCubic(prog(t, 9.55, 11.15)));
    } else {
      hitTime = 11.15;
      setImgSrc(img, "room_mixer_card.png", true);
      lbl.textContent = "STUDIO MIXER · LIVE VOICE FX";
      pill.textContent = "✨ ANIME WOW · FX";
      pill.classList.remove("is-mint");
      pill.style.opacity = "1";
      frame.classList.remove("mint-rim");
      punch = lerp(1.07, 1.0, easeOutExpo(prog(t, 11.15, 11.8)));
      ry = lerp(7, 0, easeOutCubic(prog(t, 11.15, 13.0)));
    }

    let sx = 0, sy = 0;
    if (hitTime > 0 && t - hitTime < 0.34) {
      const sh = Math.exp(-(t - hitTime) * 14) * 10;
      sx = Math.sin((t - hitTime) * 90) * sh;
      sy = Math.cos((t - hitTime) * 105) * sh * 0.65;
    }
    const fIn = spring(prog(lt, 0.0, 0.45));
    frame.style.transform = `translate(${sx.toFixed(1)}px, ${(sy + lerp(36, 0, fIn)).toFixed(1)}px) scale(${punch * lerp(0.92, 1, fIn)}) rotateX(${rx}deg) rotateY(${ry}deg)`;

    if (hitTime > 0) {
      const ps = spring(prog(t, hitTime, hitTime + 0.32), 11, 6);
      pill.style.transform = `scale(${lerp(0.65, 1.0, ps)}) rotate(${lerp(-4, 0, ps)}deg)`;
    }

    $("s3Caption").style.opacity = String(easeOutCubic(prog(lt, 0.15, 0.55)));
    $("impactFlash").style.opacity = hitTime > 0 && t - hitTime < 0.25 ? String(Math.exp(-(t - hitTime) * 18) * 0.32) : "0";
  }

  function renderS4(t) {
    // 13.00 – 19.50s | PLAY TOGETHER (3D CHESS + 5 PARTY GAMES)
    const lt = t - 13.0;
    const hIn = easeOutCubic(prog(lt, 0.0, 0.38));
    $("s4Kicker").style.opacity = String(hIn);
    $("s4Title").style.opacity = String(hIn);
    $("s4Title").style.transform = `translateY(${lerp(22, 0, hIn)}px)`;

    const img = $("s4Img");
    const lbl = $("s4ChromeLabel");
    const frame = $("s4Frame");
    let activeChip = "chipChess";
    let localU = 0;

    if (t < 15.10) {
      setImgSrc(img, "chess_3d_card.png", true);
      lbl.textContent = "3D HARDWARE CHESS · SOLO VS ASH & 1V1";
      activeChip = "chipChess";
      localU = prog(t, 13.0, 15.10);
      frame.classList.remove("mint-rim");
    } else if (t < 16.65) {
      setImgSrc(img, "party_impostor.png", true);
      lbl.textContent = "IMPOSTOR · SECRET WORD DEDUCTION";
      activeChip = "chipImp";
      localU = prog(t, 15.10, 16.65);
      frame.classList.add("mint-rim");
    } else if (t < 18.10) {
      setImgSrc(img, "room_blueprint_card.png", true);
      lbl.textContent = "BLUEPRINT BOARD · DRAW & GUESS";
      activeChip = "chipBp";
      localU = prog(t, 16.65, 18.10);
      frame.classList.remove("mint-rim");
    } else {
      setImgSrc(img, "party_wheel.png", true);
      lbl.textContent = "SPIN THE WHEEL · 5 PARTY GAMES";
      activeChip = "chipWheel";
      localU = prog(t, 18.10, 19.50);
      frame.classList.add("mint-rim");
    }

    const enter = spring(clamp(localU * 3.8));
    const dolly = lerp(1.04, 1.0, easeOutCubic(localU));
    const ry = lerp(activeChip === "chipImp" || activeChip === "chipWheel" ? -7 : 7, 0, easeOutCubic(localU));
    frame.style.transform = `translateY(${lerp(28, 0, enter)}px) scale(${dolly * lerp(0.95, 1, enter)}) rotateX(${lerp(5, 1, enter)}deg) rotateY(${ry}deg)`;

    ["chipChess", "chipImp", "chipDraw", "chipWheel", "chipBp"].forEach((id) => {
      const isAct = id === activeChip || (activeChip === "chipBp" && id === "chipDraw");
      $(id).classList.toggle("mint", isAct);
      $(id).style.transform = isAct ? "scale(1.06)" : "scale(1)";
    });

    $("s4Caption").style.opacity = String(easeOutCubic(prog(lt, 0.15, 0.55)));
  }

  function renderS5(t) {
    // 19.50 – 25.50s | WATCH, VIBE & PRINT MEMORIES
    const lt = t - 19.5;
    const hIn = easeOutCubic(prog(lt, 0.0, 0.38));
    $("s5Kicker").style.opacity = String(hIn);
    $("s5Title").style.opacity = String(hIn);
    $("s5Title").style.transform = `translateY(${lerp(22, 0, hIn)}px)`;

    // 1) Watch Party / Lo-Fi Radio
    const wIn = spring(prog(t, 19.55, 20.35));
    $("s5CardWatch").style.opacity = String(clamp(wIn));
    $("s5CardWatch").style.transform = `translateY(${lerp(-40, 0, wIn)}px) rotate(${mode === "yt" ? lerp(-3.2, -1.0, wIn) : lerp(-2.5, -0.8, wIn)}deg) scale(${lerp(0.92, 1, wIn)})`;

    // 2) Thermal Snap-Strip receipt slides down like printing
    const thIn = spring(prog(t, 21.55, 22.30), 9.0, 6.2);
    $("s5CardThermal").style.opacity = String(clamp(prog(t, 21.55, 21.82)));
    $("s5CardThermal").style.transform = `translateY(${lerp(-75, 0, thIn)}px) rotate(${lerp(3.5, 1.0, thIn)}deg) scale(${lerp(0.88, 1.0, thIn)})`;
    $("s5CardThermal").style.zIndex = t >= 21.55 ? "12" : "5";

    // 3) Squads drawer with 1-tap call 4821
    const sqIn = spring(prog(t, 23.05, 23.80), 9.5, 6.4);
    $("s5CardSquads").style.opacity = String(clamp(prog(t, 23.05, 23.32)));
    $("s5CardSquads").style.transform = `translateY(${lerp(60, 0, sqIn)}px) rotate(${lerp(-2.5, -0.4, sqIn)}deg) scale(${lerp(0.9, 1.01, sqIn)})`;
    $("s5CardSquads").style.zIndex = t >= 23.05 ? "18" : "4";

    $("s5Caption").style.opacity = String(easeOutCubic(prog(lt, 0.15, 0.55)));
  }

  function renderS6(t) {
    // 25.50 – 30.00s | TECH FLEX
    const lt = t - 25.5;
    const hIn = easeOutCubic(prog(lt, 0.0, 0.38));
    $("s6Kicker").style.opacity = String(hIn);
    $("s6Title").style.opacity = String(hIn);
    $("s6Title").style.transform = `translateY(${lerp(22, 0, hIn)}px)`;

    for (let i = 0; i < 6; i++) {
      const start = 25.68 + i * 0.24;
      const u = spring(prog(t, start, start + 0.55), 10.0, 6.8);
      const card = $("st" + i);
      card.style.opacity = String(clamp(prog(t, start, start + 0.22)));
      card.style.transform = `translateX(${lerp(i % 2 === 0 ? -42 : 42, 0, u)}px) scale(${lerp(0.94, 1, u)})`;
    }

    $("s6Caption").style.opacity = String(easeOutCubic(prog(lt, 0.25, 0.7)));
  }

  function renderS7(t) {
    // 30.00 – 34.00s | END CARD & CREATOR SIGNATURE
    const lt = t - 30.0;
    const logoIn = spring(prog(lt, 0.0, 0.65), 8.5, 5.8);
    $("s7Logo").style.opacity = String(clamp(prog(lt, 0.0, 0.22)));
    $("s7Logo").style.transform = `scale(${lerp(0.65, 1, logoIn)})`;

    // Animate waveform logo stroke draw
    const waveU = easeOutCubic(prog(lt, 0.12, 1.15));
    $("s7Wave").setAttribute("stroke-dashoffset", String(Math.round(lerp(180, 0, waveU))));

    const titleIn = spring(prog(lt, 0.18, 0.85), 8.2, 6.5);
    $("s7Title").style.opacity = String(clamp(prog(lt, 0.18, 0.45)));
    $("s7Title").style.transform = `translateY(${lerp(30, 0, titleIn)}px) scale(${lerp(0.94, 1, titleIn)})`;

    const subIn = easeOutCubic(prog(lt, 0.45, 0.95));
    $("s7Sub").style.opacity = String(subIn);
    $("s7Sub").style.transform = `translateY(${lerp(18, 0, subIn)}px)`;

    const urlIn = spring(prog(lt, 0.70, 1.25));
    $("s7Url").style.opacity = String(clamp(urlIn));
    $("s7Url").style.transform = `scale(${lerp(0.88, 1, urlIn)})`;

    const ctaIn = easeOutCubic(prog(lt, 1.05, 1.55));
    $("s7Cta").style.opacity = String(ctaIn);
    $("s7Cta").style.transform = `translateY(${lerp(12, 0, ctaIn)}px)`;

    // Clean resolving cyan/mint burst at 30.0s
    const ringU = prog(t, 30.0, 30.9);
    if (ringU > 0 && ringU < 1) {
      $("shockRing").style.opacity = String((1 - ringU) * 0.75);
      $("shockRing").style.borderColor = "#38BDF8";
      $("shockRing").style.transform = `scale(${lerp(0.4, 5.5, easeOutExpo(ringU))})`;
    } else {
      $("shockRing").style.opacity = "0";
    }
    $("impactFlash").style.opacity = String(lt < 0.45 ? Math.exp(-lt * 11) * 0.42 : 0);
  }

  // ---------- Master Frame Function ----------
  window.setFrame = function (frame, fps = 30) {
    const t = clamp(frame / fps, 0, DURATION);

    // Subtle ambient grid drift + beat-reactive glows
    const bp = beatPulse(t, 6.0);
    $("bgGrid").style.transform = `translate3d(${(Math.sin(t * 0.35) * 18).toFixed(1)}px, ${(t * 14 % 64).toFixed(1)}px, 0)`;
    $("bgGlowCyan").style.opacity = String(0.72 + bp * 0.38);
    $("bgGlowMint").style.opacity = String(0.68 + bp * 0.32);

    // Timeline rail
    $("timelineFill").style.width = `${((t / DURATION) * 100).toFixed(2)}%`;

    // Ice Cyan scanline sweep on scene cuts
    let sweep = 0;
    for (const c of CUTS) {
      const d = Math.abs(t - c);
      if (d < 0.24) {
        sweep = Math.max(sweep, 1 - d / 0.24);
      }
    }
    $("scanlineSweep").style.opacity = String(sweep * 0.85);
    $("scanlineSweep").style.transform = `translateY(${lerp(-18, 18, (t * 4) % 1)}%)`;

    // Reset ring/flash defaults before scene writes
    $("shockRing").style.opacity = "0";
    $("impactFlash").style.opacity = "0";

    if (t < 3.0) {
      activateScene("s1");
      renderS1(t);
    } else if (t < 7.5) {
      activateScene("s2");
      renderS2(t);
    } else if (t < 13.0) {
      activateScene("s3");
      renderS3(t);
    } else if (t < 19.5) {
      activateScene("s4");
      renderS4(t);
    } else if (t < 25.5) {
      activateScene("s5");
      renderS5(t);
    } else if (t < 30.0) {
      activateScene("s6");
      renderS6(t);
    } else {
      activateScene("s7");
      renderS7(t);
    }
  };

  // Default preview frame for manual browser inspection
  const previewT = Number(params.get("t"));
  window.setFrame(Number.isFinite(previewT) ? Math.round(previewT * 30) : 45, 30);
})();
