import type { Instrument, Finish } from '../three/instrument';
import type { LobbyUI } from './lobby';
import type { RoomRtcEngine } from '../net/rtc';
import { synth } from '../audio/synth';
import { lightMode, motionQuery } from './preferences';
import { setPortalState } from './motion';
import { wireHoldVerb } from '../three/hold-verb';
import { wireDial } from './dial';
import { sonar } from './sonar';
import { createLiquidWake, type LiquidWakeController } from './liquid-wake';

const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
export function setupStudio(
  lobby: LobbyUI,
  rtc: RoomRtcEngine,
  toast: (s: string) => void
) {
  const canvas = el<HTMLCanvasElement>('bg-canvas'),
    viewport = el('viewport'),
    art = el('hardwareArt'),
    hardware = el('hardware');
  const hit = el('dialHit'),
    lens = el('lens');
  const liquidCanvas = document.getElementById('liquid-wire') as HTMLCanvasElement | null;
  const liquidWake: LiquidWakeController | null = liquidCanvas
    ? createLiquidWake(liquidCanvas)
    : null;
  const modal = el<HTMLDialogElement>('engineering');
  const dock = el('engineeringDock'),
    home = el('hardwareHome'),
    liveDock = el('liveHardware');
  let engine: Instrument | null = null,
    finish: Finish = 'titanium',
    angle = 0,
    blue = false,
    turbo = false,
    loupe = false,
    shift = false,
    visible = true,
    paused = document.hidden || motionQuery.matches,
    started = false;
  let local: { x: number; y: number } | null = null,
    edgeRtt: number | null = null,
    fps = 0;
  let inspect = false,
    live = false,
    cue = 0;
  let spectrumHook: ((low: number, high: number) => void) | null = null;
  try {
    const saved = localStorage.getItem('jv.finish');
    if (saved === 'gold' || saved === 'carbon' || saved === 'stealth-chrome') finish = saved;
  } catch {}
  const setBackground = () => {
    // Keep the legacy saved ID. Static mode has two neutral chassis posters.
    const poster = finish === 'stealth-chrome' ? 'carbon' : finish === 'gold' ? 'titanium' : finish;
    art.style.backgroundImage = engine
      ? 'none'
      : "url('/hardware/" + (blue ? 'blueprint' : poster) + ".webp')";
    art.dataset.backend = engine?.backend ?? 'Static';
    art.dataset.finish = finish;
  };
  const setFinish = (id: Finish) => {
    finish = id;
    document
      .querySelectorAll<HTMLButtonElement>('[data-finish]')
      .forEach((b) =>
        b.setAttribute('aria-pressed', String(b.dataset.finish === id))
      );
    el('finishName').textContent =
      id === 'stealth-chrome' ? 'Stealth Chrome' : id === 'gold' ? 'Ice Cyan' : id[0].toUpperCase() + id.slice(1);
    engine?.setFinish(id);
    setBackground();
    try {
      localStorage.setItem('jv.finish', id);
    } catch {}
  };
  document.querySelectorAll<HTMLButtonElement>('[data-finish]').forEach(
    (b) =>
      (b.onclick = () => {
        setFinish(b.dataset.finish as Finish);
        synth.tick();
      })
  );
  setFinish(finish);
  document.querySelectorAll<HTMLElement>('[data-choice]').forEach(
    (b) =>
      (b.onclick = () => {
        setFinish(b.dataset.choice as Finish);
        el<HTMLDialogElement>('paletteDialog').close();
      })
  );
  for (const id of ['roomPaletteBtn', 'settingsPaletteBtn']) {
    el(id).onclick = () => {
      el<HTMLDialogElement>('settingsDialog').close();
      el<HTMLDialogElement>('paletteDialog').showModal();
    };
  }
  let held = false;
  const generateButton = el<HTMLButtonElement>('createRoomBtn');
  generateButton.addEventListener(
    'click',
    (e) => {
      if (held) {
        e.stopImmediatePropagation();
        held = false;
      }
    },
    { capture: true }
  );
  generateButton.addEventListener('pointerdown', () => {
    held = false;
  });
  wireHoldVerb(generateButton, null, null, {
    onProgress: (p) => {
      generateButton.style.setProperty('--charge', String(p * 100) + '%');
    },
    onComplete: () => {
      held = true;
      generateButton.classList.remove('is-holding');
      generateButton.style.setProperty('--charge', '0%');
      void lobby.createAndEnterRoom();
    },
    onTiltData: (x, y) => engine?.setTilt(x, y),
  });
  // The hold completes on a later animation frame, outside Safari's activation window.
  generateButton.addEventListener('pointerdown', () => rtc.resumeAudioContext(), { passive: true });
  generateButton.addEventListener('keyup', (e) => {
    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault();
      generateButton.click();
    }
  });
  const syncLens = () => {
    const on = !!(local && (loupe || shift) && !blue);
    lens.hidden = !on;
    hit.style.cursor = on ? 'crosshair' : 'grab';
    engine?.setLens(on ? local : null);
    const wire = el('posterWire');
    wire.style.display = on && !engine ? 'block' : 'none';
    if (!on || !local) {
      liquidWake?.clear();
      return;
    }
    const { x, y } = local;
    if (!paused) liquidWake?.push(x, y);
    lens.style.left = x + 'px';
    lens.style.top = y + 'px';
    wire.style.clipPath = 'circle(49px at ' + x + 'px ' + y + 'px)';
    const r = viewport.getBoundingClientRect();
    const scale = Math.min(r.height / 33, r.width / 52);
    const radius =
      engine?.radiusAt(x, y) ??
      Math.hypot(
        (x - r.width / 2) / scale,
        (y - r.height / 2) / (0.695 * scale)
      );
    el('lensData').textContent = 'R ' + radius.toFixed(2) + ' mm · ±0.05';
  };
  const setLensFromPointer = (e: PointerEvent) => {
    shift = e.shiftKey;
    if (!loupe && !shift && lens.hidden) {
      if (e.pointerType === 'mouse' && engine) {
        const r = viewport.getBoundingClientRect();
        engine.setTilt(
          ((e.clientX - r.left) / r.width) * 2 - 1,
          ((e.clientY - r.top) / r.height) * 2 - 1
        );
      }
      return;
    }
    const b = viewport.getBoundingClientRect();
    local = { x: e.clientX - b.left, y: e.clientY - b.top };
    syncLens();
  };
  viewport.addEventListener('pointermove', setLensFromPointer);
  viewport.addEventListener('pointerdown', setLensFromPointer);
  viewport.addEventListener('pointerleave', () => {
    if (!loupe) local = null;
    syncLens();
  });
  const loupeButton = el<HTMLButtonElement>('loupeToggle');
  const toggleLoupe = () => {
    loupe = !loupe;
    loupeButton.setAttribute('aria-pressed', String(loupe));
    local = { x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 };
    syncLens();
  };
  let handledRelease = false;
  let touchStart: { x: number; y: number } | null = null;
  loupeButton.onpointerdown = (e) => {
    handledRelease = false;
    touchStart =
      e.pointerType === 'touch' ? { x: e.clientX, y: e.clientY } : null;
  };
  loupeButton.onpointercancel = () => {
    touchStart = null;
  };
  loupeButton.onpointerup = (e) => {
    if (
      touchStart &&
      Math.hypot(e.clientX - touchStart.x, e.clientY - touchStart.y) < 8
    ) {
      handledRelease = true;
      toggleLoupe();
    }
    touchStart = null;
  };
  loupeButton.onclick = (e) => {
    if (!handledRelease || e.detail === 0) toggleLoupe();
    handledRelease = false;
  };
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Shift') {
      shift = false;
      syncLens();
    }
  });
  window.addEventListener('blur', () => {
    shift = false;
    syncLens();
  });
  const toggleBlueprint = () => {
    blue = !blue;
    el('blueprintToggle').setAttribute('aria-pressed', String(blue));
    engine?.setBlueprint(blue);
    setBackground();
    syncLens();
  };
  el('blueprintToggle').onclick = toggleBlueprint;
  wireDial(
    (i, n) => lobby.tuneDigit(i, n),
    () => lobby.generateCode(),
    (a) => {
      angle = a;
      engine?.setAngle(a);
    },
    () => loupe || shift || inspect || live,
    lobby.hunt
  );
  const sizeHit = () => {
    const w = viewport.clientWidth,
      h = viewport.clientHeight,
      scale = Math.min(h / 33, w / 52);
    art.style.backgroundSize = 60 * scale + 'px auto';
    el('posterWire').style.backgroundSize = art.style.backgroundSize;
    liquidWake?.resize(w, h, scale);
    hit.style.width = 41 * scale + 'px';
    hit.style.height = 32 * scale + 'px';
  };
  new ResizeObserver(sizeHit).observe(viewport);
  const syncEngine = async () => {
    if (lightMode()) {
      if (engine) {
        engine.dispose();
        engine = null;
      }
      canvas.hidden = true;
      setBackground();
      syncLens();
      return;
    }
    if (paused || !visible || started || engine) return;
    started = true;
    try {
      const { Instrument } = await import('../three/instrument');
      if (paused || !visible || lightMode()) return;
      canvas.hidden = false;
      const gl = canvas.getContext('webgl2', {
        alpha: true,
        antialias: true,
        premultipliedAlpha: true,
      });
      if (!gl) {
        canvas.hidden = true;
        return;
      }
      engine = new Instrument(canvas, gl);
      engine.setFinish(finish);
      engine.setAngle(angle);
      engine.setBlueprint(blue);
      engine.setOverclock(turbo);
      engine.setCue(cue, inspect);
      engine.setActive(visible && !paused);
      setBackground();
    } catch {
      canvas.hidden = true;
      engine = null;
      setBackground();
    } finally {
      started = false;
    }
  };
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    engine?.setActive(visible && !paused);
    if (visible) void syncEngine();
  }).observe(viewport);
  motionQuery.addEventListener('change', () => void syncEngine());
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    engine?.dispose();
    engine = null;
    canvas.hidden = true;
    setBackground();
  });
  const setOverclock = (on: boolean) => {
    turbo = on;
    document.documentElement.dataset.overclock = on ? 'on' : 'off';
    el('overclockBadge').hidden = !on;
    engine?.setOverclock(on);
  };
  let taps: number[] = [];
  el('wordmark').onclick = () => {
    const t = performance.now();
    taps = taps.filter((x) => t - x < 1600);
    taps.push(t);
    if (taps.length >= 5) {
      taps = [];
      setOverclock(!turbo);
    }
  };
  document.addEventListener('studio:overclock', () => {
    setOverclock(!turbo);
    toast(turbo ? 'Overclock active · 3× telemetry' : 'Overclock off');
  });
  let cancelBeacon: (() => void) | null = null;
  const playBeacon73 = () => {
    cancelBeacon?.();
    void synth.unlock();
    const morse = '--... ...--';
    let shown = '';
    setPortalState('live', 'CARRIER · 73');
    toast('73 · Best regards — CW beacon transmitted');
    if (!lightMode()) navigator.vibrate?.([12, 40, 24]);
    cancelBeacon = synth.beacon73(
      (sym, idx) => {
        if (idx === 5) shown += ' ';
        shown += sym;
        setPortalState('live', 'CW 73 · ' + shown);
        if (sym === '-' && !lightMode()) {
          const r = viewport.getBoundingClientRect();
          sonar(r.left + r.width / 2, r.top + r.height / 2, true);
        }
      },
      () => {
        cancelBeacon = null;
        if (live) {
          setPortalState('live', 'Live room');
          return;
        }
        setPortalState('live', 'CW 73 · ' + morse);
        window.setTimeout(() => {
          if (!cancelBeacon && !live) setPortalState('idle');
        }, 1400);
      }
    );
  };
  let badgeTaps: number[] = [];
  el('txBadge').onclick = () => {
    const t = performance.now();
    badgeTaps = badgeTaps.filter((x) => t - x < 1200);
    badgeTaps.push(t);
    if (badgeTaps.length >= 3) {
      badgeTaps = [];
      playBeacon73();
    }
  };
  document.addEventListener('studio:beacon73', playBeacon73);
  el('overclockBadge').onclick = () => setOverclock(false);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      setOverclock(false);
      if (cancelBeacon) {
        cancelBeacon();
        cancelBeacon = null;
        setPortalState(live ? 'live' : 'idle');
      }
    }
  });
  const probe = async () => {
    if (document.hidden || (rtc.joined && rtc.members.size)) return;
    const t = performance.now();
    try {
      const response = await fetch('/api/health', {
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok || !(await response.json()).ok) throw Error();
      edgeRtt = Math.round(performance.now() - t);
      el('edgeStatus').textContent = 'Online · ' + edgeRtt + ' ms';
      document.getElementById('edgeWarnDot')?.classList.add('hidden');
    } catch {
      edgeRtt = null;
      el('edgeStatus').textContent = 'Offline';
      document.getElementById('edgeWarnDot')?.classList.remove('hidden');
    }
  };
  void probe();
  setInterval(() => void probe(), 60000);
  const bars = Array.from({ length: 24 }, () => {
    const bar = document.createElement('i');
    el('spectrum').append(bar);
    return bar;
  });
  const buffer = new Uint8Array(128),
    levels = new Uint8Array(24);
  let last = 0,
    frames = 0,
    windowStart = 0,
    raf = 0,
    idleTimer = 0;
  const sample = (an: AnalyserNode | null) => {
    if (!an) return;
    an.getByteFrequencyData(buffer);
    for (let i = 0; i < 24; i++) {
      const from = Math.floor((i / 24) ** 1.6 * 127),
        to = Math.max(from + 1, Math.floor(((i + 1) / 24) ** 1.6 * 128));
      for (let j = from; j < to; j++)
        levels[i] = Math.max(levels[i], buffer[j]);
    }
  };
  const tick = (now: number) => {
    if (paused || document.hidden || motionQuery.matches) return;
    frames++;
    if (now - windowStart > 600) {
      fps = Math.round((frames * 1000) / (now - windowStart));
      windowStart = now;
      frames = 0;
    }
    const hasAnalyser = Boolean(
      synth.analyser ||
        lobby.testAnalyser ||
        (rtc.micOn && rtc.localAnalyser) ||
        (rtc.joined && rtc.members.size > 0)
    );
    let anyActiveBar = false;
    if (now - last > (lightMode() ? 220 : 40)) {
      last = now;
      levels.fill(0);
      sample(synth.analyser);
      sample(lobby.testAnalyser);
      if (rtc.micOn) sample(rtc.localAnalyser);
      if (rtc.joined)
        for (const member of rtc.members.values()) sample(member.analyser);
      let low = 0,
        high = 0;
      for (let i = 0; i < 24; i++) {
        if (levels[i] > 0) anyActiveBar = true;
        const size = (2 + (levels[i] / 255) * 22).toFixed(1) + 'px';
        if (bars[i].style.height !== size) bars[i].style.height = size;
        if (i < 7) low = Math.max(low, levels[i]);
        else high = Math.max(high, levels[i]);
      }
      engine?.setSpectrum(low / 255, high / 255);
      spectrumHook?.(low / 255, high / 255);
      if (turbo)
        el('diagnostics').textContent =
          (engine && visible ? engine.fps : fps) +
          ' FPS · ' +
          (engine?.dpr ?? devicePixelRatio).toFixed(1) +
          ' DPR · ' +
          (engine?.backend ?? 'Static') +
          ' · ' +
          (edgeRtt == null ? '—' : edgeRtt + ' ms');
    }
    if (!hasAnalyser && !turbo && !anyActiveBar) {
      idleTimer = window.setTimeout(() => {
        if (!paused && !document.hidden) raf = requestAnimationFrame(tick);
      }, 240);
      return;
    }
    raf = requestAnimationFrame(tick);
  };
  const meter = () => {
    cancelAnimationFrame(raf);
    clearTimeout(idleTimer);
    if (!paused && !document.hidden && !motionQuery.matches) {
      windowStart = performance.now();
      frames = 0;
      raf = requestAnimationFrame(tick);
    }
  };
  meter();
  // Visibility, room count, chess and motion preferences are composed by main.ts.
  // Reuse one GPU context for the assembly inspector and the live session monitor.
  const setCue = (n: number) => {
    cue = Math.min(1, Math.max(0, n));
    engine?.setCue(cue, inspect);
    const names = ['Overview', 'Macro', 'Exploded', 'Orbit', 'Rebuilt'];
    el('cueLabel').textContent = names[Math.round(cue * 4)];
  };
  const range = el<HTMLInputElement>('cueRange');
  const scroller = modal.querySelector<HTMLElement>('.assembly-scroll')!;
  const followScroll = () => {
    if (!inspect || scroller.dataset.driver === 'gsap') return;
    const progress =
      scroller.scrollTop /
      Math.max(1, scroller.scrollHeight - scroller.clientHeight);
    range.value = String(Math.round(progress * 100));
    setCue(progress);
  };
  scroller.addEventListener('scroll', followScroll, { passive: true });
  scroller.addEventListener('studio:scroll-cue', (e) => {
    const progress = (e as CustomEvent<number>).detail;
    range.value = String(Math.round(progress * 100));
    setCue(progress);
  });
  range.oninput = () => {
    const p = Number(range.value) / 100;
    scroller.scrollTop = p * (scroller.scrollHeight - scroller.clientHeight);
    setCue(p);
  };

  const openInspect = () => {
    inspect = true;
    dock.append(hardware);
    modal.dataset.static = String(!engine);
    range.disabled = !engine;
    modal.querySelector('.inspect-note')!.textContent = engine
      ? 'Scroll to inspect the five assembly positions.'
      : 'Static inspection · Use Blueprint or Loupe to inspect the chassis.';
    modal.showModal();
    scroller.scrollTop = 0;
    range.value = '0';
    setCue(0);
    document.dispatchEvent(new Event('studio:inspection'));
  };
  el('inspectButton').onclick = openInspect;
  el('inspectNav').onclick = openInspect;
  modal.addEventListener('close', () => {
    inspect = false;
    (live ? liveDock : home).append(hardware);
    setCue(0);
  });
  return {
    toggleBlueprint,
    setPalette(themeId: string) {
      engine?.setPalette(themeId);
    },
    onSpectrum(hook: (low: number, high: number) => void) {
      spectrumHook = hook;
    },
    setPaused(next: boolean) {
      if (paused === next) return;
      paused = next;
      engine?.setActive(visible && !paused);
      if (paused) liquidWake?.clear();
      else if (visible) void syncEngine();
      meter();
    },
    setLive(on: boolean) {
      live = on;
      (on ? liveDock : home).append(hardware);
      if (on) sonar(innerWidth / 2, innerHeight * 0.45, true);
    },
    ping: (name: string, x: number, y: number) => {
      sonar(x * innerWidth, y * innerHeight);
      if (!lightMode()) navigator.vibrate?.(8);
      toast('Ping from ' + name);
    },
  };
}
