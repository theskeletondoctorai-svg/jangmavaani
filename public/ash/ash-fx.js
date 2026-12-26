/* External script (CSP script-src 'self' compliant) for /ash contour backdrop & corner brackets */
(function () {
  const BRACKET_PATH = 'M0 0.5H10V10.5';
  const CORNERS = ['tl', 'tr', 'br', 'bl'];
  document.querySelectorAll('.panel').forEach((panel) => {
    if (panel.querySelector(':scope > .corner-brackets')) return;
    panel.classList.add('has-corner-brackets');
    const wrap = document.createElement('div');
    wrap.className = 'corner-brackets';
    wrap.setAttribute('aria-hidden', 'true');
    for (const pos of CORNERS) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 11 11');
      svg.setAttribute('width', '10');
      svg.setAttribute('height', '10');
      svg.setAttribute('class', 'cb-mark cb-' + pos);
      svg.setAttribute('fill', 'none');
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', BRACKET_PATH);
      p.setAttribute('stroke', 'currentColor');
      p.setAttribute('stroke-width', '1');
      svg.appendChild(p);
      wrap.appendChild(svg);
    }
    panel.appendChild(wrap);
  });

  // Restore saved theme on /ash cleanly
  try {
    const saved = localStorage.getItem('janga_theme');
    if (saved) document.documentElement.dataset.theme = saved;
  } catch {}

  const canvas = document.getElementById('ashContourBackdrop');
  if (!(canvas instanceof HTMLCanvasElement)) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const LINE_SCALE = 3.8;
  const LINE_COUNT = 2.5;
  const WAVE_AMOUNT = 0.37;
  const WAVE_SPEED = 1.66;
  const CELLS = 72;
  const FRAME_MS = 32;
  const MAX_DPR = 1.5;

  let cols = CELLS;
  let rows = 44;
  let field = new Float32Array(0);
  let lastDraw = 0;
  let raf = 0;
  const start = performance.now();
  const mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  function sample(nx, ny, t) {
    const w = t * WAVE_SPEED;
    return (
      Math.sin(nx * LINE_SCALE + w * 0.42 + WAVE_AMOUNT * Math.sin(ny * 2.6 - w * 0.28)) +
      Math.sin(ny * (LINE_SCALE * 0.92) - w * 0.35 + WAVE_AMOUNT * Math.cos(nx * 2.4 + w * 0.22)) +
      0.55 * Math.sin((nx + ny) * (LINE_SCALE * 0.65) + w * 0.24) +
      0.45 * Math.cos((nx - ny) * (LINE_SCALE * 0.58) - w * 0.19)
    );
  }

  function interp(v0, v1, level) {
    const d = v1 - v0;
    if (Math.abs(d) < 1e-6) return 0.5;
    const t = (level - v0) / d;
    return t < 0 ? 0 : t > 1 ? 1 : t;
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    cols = CELLS;
    rows = Math.max(24, Math.min(CELLS, Math.round((CELLS * h) / w)));
    const need = (cols + 1) * (rows + 1);
    if (field.length !== need) field = new Float32Array(need);
  }

  function draw(now) {
    const w = canvas.width;
    const h = canvas.height;
    const cw = w / cols;
    const ch = h / rows;
    const t = (now - start) * 0.0005;
    const stride = cols + 1;
    for (let j = 0; j <= rows; j++) {
      const ny = j / rows;
      const off = j * stride;
      for (let i = 0; i <= cols; i++) field[off + i] = sample(i / cols, ny, t);
    }
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#38BDF8';
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 1;
    ctx.strokeStyle = accent;
    const step = 3.2 / LINE_COUNT;
    ctx.beginPath();
    for (let li = 0; li < Math.ceil(LINE_COUNT); li++) {
      const level = -1.6 + (li + 0.5) * step;
      for (let j = 0; j < rows; j++) {
        const y0 = j * ch;
        const y1 = y0 + ch;
        const r0 = j * stride;
        const r1 = r0 + stride;
        for (let i = 0; i < cols; i++) {
          const vTL = field[r0 + i];
          const vTR = field[r0 + i + 1];
          const vBR = field[r1 + i + 1];
          const vBL = field[r1 + i];
          const idx =
            (vTL > level ? 8 : 0) |
            (vTR > level ? 4 : 0) |
            (vBR > level ? 2 : 0) |
            (vBL > level ? 1 : 0);
          if (idx === 0 || idx === 15) continue;
          const x0 = i * cw;
          const x1 = x0 + cw;
          const tx = x0 + interp(vTL, vTR, level) * cw;
          const ry = y0 + interp(vTR, vBR, level) * ch;
          const bx = x0 + interp(vBL, vBR, level) * cw;
          const ly = y0 + interp(vTL, vBL, level) * ch;
          if (idx === 1 || idx === 14) { ctx.moveTo(x0, ly); ctx.lineTo(bx, y1); }
          else if (idx === 2 || idx === 13) { ctx.moveTo(bx, y1); ctx.lineTo(x1, ry); }
          else if (idx === 3 || idx === 12) { ctx.moveTo(x0, ly); ctx.lineTo(x1, ry); }
          else if (idx === 4 || idx === 11) { ctx.moveTo(tx, y0); ctx.lineTo(x1, ry); }
          else if (idx === 5) { ctx.moveTo(x0, ly); ctx.lineTo(tx, y0); ctx.moveTo(bx, y1); ctx.lineTo(x1, ry); }
          else if (idx === 6 || idx === 9) { ctx.moveTo(tx, y0); ctx.lineTo(bx, y1); }
          else if (idx === 7 || idx === 8) { ctx.moveTo(x0, ly); ctx.lineTo(tx, y0); }
          else if (idx === 10) { ctx.moveTo(tx, y0); ctx.lineTo(x1, ry); ctx.moveTo(x0, ly); ctx.lineTo(bx, y1); }
        }
      }
    }
    ctx.stroke();
  }

  function tick(now) {
    if (document.hidden || (mq && mq.matches)) {
      raf = 0;
      return;
    }
    if (now - lastDraw >= FRAME_MS) {
      lastDraw = now;
      draw(now);
    }
    raf = requestAnimationFrame(tick);
  }

  resize();
  draw(start);
  function syncLoop() {
    if (document.hidden || mq?.matches) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else if (!raf) raf = requestAnimationFrame(tick);
  }
  syncLoop();
  window.addEventListener('resize', () => { resize(); if (!document.hidden) draw(performance.now()); }, { passive: true });
  document.addEventListener('visibilitychange', syncLoop);
  mq?.addEventListener('change', syncLoop);
})();
