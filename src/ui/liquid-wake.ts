import { lightMode } from './preferences';

export interface LiquidWakeController {
  push(x: number, y: number): void;
  clear(): void;
  resize(w: number, h: number, scale: number): void;
  dispose(): void;
}

/**
 * Adaptive soft brush-trail reveal of /hardware/blueprint.webp over TX-04.
 * Uses a destination-out radial fade buffer with lazy self-hosted blueprint assets.
 */
export function createLiquidWake(canvas: HTMLCanvasElement): LiquidWakeController {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { push() {}, clear() {}, resize() {}, dispose() {} };
  }

  const coverCanvas = document.createElement('canvas');
  const coverCtx = coverCanvas.getContext('2d');
  const brushCanvas = document.createElement('canvas');
  const brushCtx = brushCanvas.getContext('2d');

  let dpr = Math.min(window.devicePixelRatio || 1, 1.75);
  let width = 1;
  let height = 1;
  let drawScale = 1;
  let brushRadius = 48 * dpr;

  let img: HTMLImageElement | null = null;
  let imgReady = false;
  let imgRequested = false;

  const queue: Array<{ x: number; y: number }> = [];
  let lastPt: { x: number; y: number } | null = null;
  let idleFrames = 121;
  let rafId = 0;
  let disposed = false;

  const loadBlueprint = () => {
    if (imgRequested) return;
    imgRequested = true;
    const i = new Image();
    i.src = '/hardware/blueprint.webp';
    i.onload = () => {
      img = i;
      imgReady = true;
      paintCover();
    };
  };

  const paintCover = () => {
    if (!coverCtx || !imgReady || !img || width <= 1 || height <= 1) return;
    const cw = coverCanvas.width;
    const ch = coverCanvas.height;
    coverCtx.clearRect(0, 0, cw, ch);
    const targetW = 60 * drawScale * dpr;
    const targetH = (img.naturalHeight / Math.max(1, img.naturalWidth)) * targetW;
    const dx = (cw - targetW) * 0.5;
    const dy = (ch - targetH) * 0.5;
    coverCtx.drawImage(img, dx, dy, targetW, targetH);
  };

  const updateSizes = (w: number, h: number, scale: number) => {
    width = Math.max(1, Math.round(w));
    height = Math.max(1, Math.round(h));
    drawScale = Math.max(0.2, scale);
    dpr = Math.min(window.devicePixelRatio || 1, width < 600 ? 1.5 : 1.75);
    const pw = Math.max(1, Math.round(width * dpr));
    const ph = Math.max(1, Math.round(height * dpr));
    canvas.width = pw;
    canvas.height = ph;
    coverCanvas.width = pw;
    coverCanvas.height = ph;
    brushRadius = Math.max(24, Math.min(58, width * 0.12)) * dpr;
    const diam = Math.ceil(brushRadius * 2);
    brushCanvas.width = diam;
    brushCanvas.height = diam;
    paintCover();
  };

  const stamp = (cx: number, cy: number) => {
    if (!brushCtx || !imgReady) return;
    const diam = brushCanvas.width;
    const r = diam * 0.5;
    const x0 = cx - r;
    const y0 = cy - r;

    brushCtx.clearRect(0, 0, diam, diam);
    brushCtx.globalCompositeOperation = 'source-over';
    const grad = brushCtx.createRadialGradient(r, r, 0, r, r, r);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.82)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    brushCtx.fillStyle = grad;
    brushCtx.fillRect(0, 0, diam, diam);

    brushCtx.globalCompositeOperation = 'source-in';
    brushCtx.drawImage(coverCanvas, x0, y0, diam, diam, 0, 0, diam, diam);

    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(brushCanvas, x0, y0);
  };

  const tick = () => {
    if (disposed || document.hidden || lightMode()) {
      rafId = 0;
      return;
    }

    const drawing = queue.length > 0;
    if (drawing) {
      idleFrames = 0;
    } else {
      idleFrames++;
      if (idleFrames >= 110) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        lastPt = null;
        rafId = 0;
        return;
      }
    }

    const decay = 0.022;
    const fade = drawing ? decay : Math.min(decay + idleFrames * 0.004, 0.48);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = `rgba(0,0,0,${fade})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (drawing) {
      for (const pt of queue) stamp(pt.x, pt.y);
      queue.length = 0;
    }

    rafId = window.requestAnimationFrame(tick);
  };

  return {
    push(x: number, y: number) {
      if (disposed || lightMode()) return;
      loadBlueprint();
      const px = x * dpr;
      const py = y * dpr;
      if (
        px < -brushRadius ||
        py < -brushRadius ||
        px > canvas.width + brushRadius ||
        py > canvas.height + brushRadius
      ) {
        lastPt = null;
        return;
      }
      if (lastPt) {
        const dx = px - lastPt.x;
        const dy = py - lastPt.y;
        const dist = Math.hypot(dx, dy);
        const step = Math.max(brushRadius * 0.3, 1);
        const steps = Math.min(Math.ceil(dist / step), 60);
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          queue.push({ x: lastPt.x + dx * t, y: lastPt.y + dy * t });
        }
      } else {
        queue.push({ x: px, y: py });
      }
      lastPt = { x: px, y: py };
      if (!rafId) rafId = window.requestAnimationFrame(tick);
    },
    clear() {
      queue.length = 0;
      lastPt = null;
      idleFrames = 120;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
    resize(w: number, h: number, scale: number) {
      updateSizes(w, h, scale);
    },
    dispose() {
      disposed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = 0;
    },
  };
}
