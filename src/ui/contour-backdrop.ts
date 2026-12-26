/**
 * Lightweight Marching-Squares 4-sine animated contour field.
 * Adapted from GRIDO1 hardware aesthetic for Jangamavaani's ultra-dark themes.
 * Automatically pauses when peerCount >= 2, tab is hidden, or reduced-motion is set.
 */

export const CONTOUR_CONSTANTS = {
  LINE_SCALE: 3.8,
  LINE_COUNT: 2.5,
  WAVE_AMOUNT: 0.37,
  WAVE_SPEED: 1.66,
  CELLS: 72,
  FRAME_INTERVAL_MS: 32,
  MAX_DPR: 1.5,
} as const;

export function sampleContourField(nx: number, ny: number, t: number): number {
  const s = CONTOUR_CONSTANTS.LINE_SCALE;
  const a = CONTOUR_CONSTANTS.WAVE_AMOUNT;
  const w = t * CONTOUR_CONSTANTS.WAVE_SPEED;
  return (
    Math.sin(nx * s + w * 0.42 + a * Math.sin(ny * 2.6 - w * 0.28)) +
    Math.sin(ny * (s * 0.92) - w * 0.35 + a * Math.cos(nx * 2.4 + w * 0.22)) +
    0.55 * Math.sin((nx + ny) * (s * 0.65) + w * 0.24) +
    0.45 * Math.cos((nx - ny) * (s * 0.58) - w * 0.19)
  );
}

function interp(v0: number, v1: number, level: number): number {
  const d = v1 - v0;
  if (Math.abs(d) < 1e-6) return 0.5;
  const t = (level - v0) / d;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

export class ContourBackdropController {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private raf = 0;
  private lastDraw = 0;
  private startTime = performance.now();
  private pausedByCall = false;
  private reducedMotion = false;
  private strokeColor = '#38BDF8';
  private disposed = false;
  private field: Float32Array;
  private cols = 0;
  private rows = 0;
  private resizeObs: ResizeObserver | null = null;
  private onVis: () => void;
  private onTheme: () => void;
  private onResize: () => void;
  private onMotion: () => void;
  private motionMq: MediaQueryList | null = null;

  constructor(host?: HTMLElement) {
    const existing = document.getElementById('contourBackdrop');
    this.canvas =
      existing instanceof HTMLCanvasElement
        ? existing
        : document.createElement('canvas');
    this.canvas.id = 'contourBackdrop';
    this.canvas.className = 'contour-backdrop';
    this.canvas.setAttribute('aria-hidden', 'true');
    if (!this.canvas.parentElement) {
      if (host) host.prepend(this.canvas);
      else document.body.prepend(this.canvas);
    }

    this.ctx = this.canvas.getContext('2d');
    this.field = new Float32Array(0);

    if (typeof window !== 'undefined' && window.matchMedia) {
      this.motionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.reducedMotion = this.motionMq.matches;
    }

    this.refreshStrokeColor();
    this.resize();

    this.onVis = () => this.syncLoop();
    this.onTheme = () => {
      this.refreshStrokeColor();
      if (!this.raf && this.shouldRenderStatic()) this.renderFrame(performance.now());
    };
    this.onResize = () => {
      this.resize();
      if (this.shouldRenderStatic()) this.renderFrame(performance.now());
    };
    this.onMotion = () => {
      this.reducedMotion = Boolean(this.motionMq?.matches);
      this.syncLoop();
    };

    document.addEventListener('visibilitychange', this.onVis);
    window.addEventListener('janga:theme', this.onTheme);
    window.addEventListener('resize', this.onResize, { passive: true });
    this.motionMq?.addEventListener?.('change', this.onMotion);

    if (typeof ResizeObserver !== 'undefined' && this.canvas.parentElement) {
      this.resizeObs = new ResizeObserver(() => this.onResize());
      this.resizeObs.observe(this.canvas.parentElement);
    }

    this.syncLoop();
  }

  private refreshStrokeColor(): void {
    try {
      const c = getComputedStyle(document.documentElement)
        .getPropertyValue('--accent')
        .trim();
      if (c) this.strokeColor = c;
    } catch {}
  }

  private resize(): void {
    const dpr = Math.min(
      typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      CONTOUR_CONSTANTS.MAX_DPR
    );
    const parent = this.canvas.parentElement;
    const w = Math.max(
      1,
      parent && parent !== document.body ? parent.clientWidth : window.innerWidth
    );
    const h = Math.max(
      1,
      parent && parent !== document.body ? parent.clientHeight : window.innerHeight
    );
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.cols = CONTOUR_CONSTANTS.CELLS;
    this.rows = Math.max(
      24,
      Math.min(CONTOUR_CONSTANTS.CELLS, Math.round((CONTOUR_CONSTANTS.CELLS * h) / Math.max(1, w)))
    );
    const need = (this.cols + 1) * (this.rows + 1);
    if (this.field.length !== need) {
      this.field = new Float32Array(need);
    }
  }

  private shouldRunLoop(): boolean {
    return (
      !this.disposed &&
      !this.pausedByCall &&
      !this.reducedMotion &&
      !document.hidden &&
      Boolean(this.ctx)
    );
  }

  private shouldRenderStatic(): boolean {
    return !this.disposed && !this.pausedByCall && !document.hidden && Boolean(this.ctx);
  }

  setPaused(paused: boolean): void {
    if (this.pausedByCall === paused) return;
    this.pausedByCall = paused;
    this.canvas.classList.toggle('is-paused', paused);
    this.syncLoop();
  }

  attachTo(host: HTMLElement): void {
    if (this.canvas.parentElement === host) return;
    this.resizeObs?.disconnect();
    host.prepend(this.canvas);
    this.canvas.classList.toggle('is-in-stage', host.id === 'stage');
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObs = new ResizeObserver(() => this.onResize());
      this.resizeObs.observe(host);
    }
    this.resize();
    if (this.shouldRenderStatic()) this.renderFrame(performance.now());
  }

  isRunning(): boolean {
    return this.raf !== 0;
  }

  private syncLoop(): void {
    if (this.shouldRunLoop()) {
      this.canvas.dataset.contourState = 'running';
      if (!this.raf) {
        this.lastDraw = 0;
        this.raf = window.requestAnimationFrame(this.tick);
      }
    } else {
      if (this.raf) {
        window.cancelAnimationFrame(this.raf);
        this.raf = 0;
      }
      this.canvas.dataset.contourState = 'paused';
      if (this.pausedByCall) {
        this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
      } else if (this.reducedMotion && this.ctx && !document.hidden) {
        this.renderFrame(this.startTime);
      }
    }
  }

  private tick = (now: number): void => {
    if (!this.shouldRunLoop()) {
      this.raf = 0;
      this.canvas.dataset.contourState = 'paused';
      return;
    }
    if (now - this.lastDraw >= CONTOUR_CONSTANTS.FRAME_INTERVAL_MS) {
      this.lastDraw = now;
      this.renderFrame(now);
    }
    this.raf = window.requestAnimationFrame(this.tick);
  };

  private renderFrame(now: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const cols = this.cols;
    const rows = this.rows;
    const cw = w / cols;
    const ch = h / rows;
    const t = (now - this.startTime) * 0.0005;
    const stride = cols + 1;

    for (let j = 0; j <= rows; j++) {
      const ny = j / rows;
      const rowOff = j * stride;
      for (let i = 0; i <= cols; i++) {
        this.field[rowOff + i] = sampleContourField(i / cols, ny, t);
      }
    }

    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 1;
    ctx.strokeStyle = this.strokeColor;

    const levels = CONTOUR_CONSTANTS.LINE_COUNT;
    const step = 3.2 / levels;
    ctx.beginPath();
    for (let li = 0; li < Math.ceil(levels); li++) {
      const level = -1.6 + (li + 0.5) * step;
      for (let j = 0; j < rows; j++) {
        const y0 = j * ch;
        const y1 = y0 + ch;
        const r0 = j * stride;
        const r1 = r0 + stride;
        for (let i = 0; i < cols; i++) {
          const vTL = this.field[r0 + i];
          const vTR = this.field[r0 + i + 1];
          const vBR = this.field[r1 + i + 1];
          const vBL = this.field[r1 + i];

          const idx =
            (vTL > level ? 8 : 0) |
            (vTR > level ? 4 : 0) |
            (vBR > level ? 2 : 0) |
            (vBL > level ? 1 : 0);
          if (idx === 0 || idx === 15) continue;

          const x0 = i * cw;
          const x1 = x0 + cw;
          const tx = x0 + interp(vTL, vTR, level) * cw;
          const rx = x1;
          const ry = y0 + interp(vTR, vBR, level) * ch;
          const bx = x0 + interp(vBL, vBR, level) * cw;
          const lx = x0;
          const ly = y0 + interp(vTL, vBL, level) * ch;

          switch (idx) {
            case 1:
            case 14:
              ctx.moveTo(lx, ly); ctx.lineTo(bx, y1); break;
            case 2:
            case 13:
              ctx.moveTo(bx, y1); ctx.lineTo(rx, ry); break;
            case 3:
            case 12:
              ctx.moveTo(lx, ly); ctx.lineTo(rx, ry); break;
            case 4:
            case 11:
              ctx.moveTo(tx, y0); ctx.lineTo(rx, ry); break;
            case 5:
              ctx.moveTo(lx, ly); ctx.lineTo(tx, y0);
              ctx.moveTo(bx, y1); ctx.lineTo(rx, ry); break;
            case 6:
            case 9:
              ctx.moveTo(tx, y0); ctx.lineTo(bx, y1); break;
            case 7:
            case 8:
              ctx.moveTo(lx, ly); ctx.lineTo(tx, y0); break;
            case 10:
              ctx.moveTo(tx, y0); ctx.lineTo(rx, ry);
              ctx.moveTo(lx, ly); ctx.lineTo(bx, y1); break;
          }
        }
      }
    }
    ctx.stroke();
  }

  dispose(): void {
    this.disposed = true;
    if (this.raf) {
      window.cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    document.removeEventListener('visibilitychange', this.onVis);
    window.removeEventListener('janga:theme', this.onTheme);
    window.removeEventListener('resize', this.onResize);
    this.motionMq?.removeEventListener?.('change', this.onMotion);
    this.resizeObs?.disconnect();
    this.canvas.remove();
  }
}
