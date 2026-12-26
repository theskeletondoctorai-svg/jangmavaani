/**
 * Subtle Arctic Holiday snowfall overlay (<= 32 crisp translucent white/cyan micro-flakes).
 * Runs on `/` and empty rooms; auto-pauses when peerCount >= 2, hidden, reduced motion, or toggled off.
 */

export const HOLIDAY_SNOW_STORAGE_KEY = 'janga_holiday_snow';
export const HOLIDAY_MAX_FLAKES = 32;
const FRAME_INTERVAL_MS = 32;
const MAX_DPR = 1.5;

interface Snowflake {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  driftPhase: number;
  alpha: number;
  cyan: boolean;
}

export function readHolidaySnowPref(): boolean {
  try {
    const val = localStorage.getItem(HOLIDAY_SNOW_STORAGE_KEY);
    if (val === '0' || val === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function writeHolidaySnowPref(enabled: boolean): void {
  try {
    localStorage.setItem(HOLIDAY_SNOW_STORAGE_KEY, enabled ? '1' : '0');
  } catch {}
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('janga:holiday-snow', { detail: enabled }));
  }
}

export class HolidaySnowController {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private flakes: Snowflake[] = [];
  private enabled = readHolidaySnowPref();
  private pausedByCall = false;
  private reducedMotion = false;
  private raf = 0;
  private lastDraw = 0;
  private disposed = false;
  private motionMq: MediaQueryList | null = null;
  private onVis: () => void;
  private onResize: () => void;
  private onPref: (ev: Event) => void;
  private onMotion: () => void;

  constructor() {
    const existing = document.getElementById('holidaySnowCanvas');
    this.canvas =
      existing instanceof HTMLCanvasElement ? existing : document.createElement('canvas');
    this.canvas.id = 'holidaySnowCanvas';
    this.canvas.className = 'holiday-snow-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    if (!this.canvas.parentElement) document.body.appendChild(this.canvas);

    this.ctx = this.canvas.getContext('2d');
    if (typeof window !== 'undefined' && window.matchMedia) {
      this.motionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.reducedMotion = this.motionMq.matches;
    }

    this.resize();
    this.seedFlakes();

    this.onVis = () => this.syncLoop();
    this.onResize = () => this.resize();
    this.onPref = (ev: Event) => {
      this.enabled = Boolean((ev as CustomEvent<boolean>).detail);
      this.syncLoop();
    };
    this.onMotion = () => {
      this.reducedMotion = Boolean(this.motionMq?.matches);
      this.syncLoop();
    };

    document.addEventListener('visibilitychange', this.onVis);
    window.addEventListener('resize', this.onResize, { passive: true });
    window.addEventListener('janga:holiday-snow', this.onPref);
    this.motionMq?.addEventListener?.('change', this.onMotion);

    this.syncLoop();
  }

  private resize(): void {
    const dpr = Math.min(
      typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      MAX_DPR
    );
    this.canvas.width = Math.max(1, Math.round(window.innerWidth * dpr));
    this.canvas.height = Math.max(1, Math.round(window.innerHeight * dpr));
  }

  private seedFlakes(): void {
    const w = this.canvas.width;
    const h = this.canvas.height;
    this.flakes = Array.from({ length: HOLIDAY_MAX_FLAKES }, (_, i) => ({
      x: Math.random() * w,
      y: Math.random() * h,
      r: 0.9 + Math.random() * 1.9,
      vy: 14 + Math.random() * 24,
      vx: -4 + Math.random() * 8,
      driftPhase: Math.random() * Math.PI * 2,
      alpha: 0.16 + Math.random() * 0.34,
      cyan: i % 3 === 0,
    }));
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(next: boolean): void {
    this.enabled = next;
    writeHolidaySnowPref(next);
    this.syncLoop();
  }

  setPaused(paused: boolean): void {
    if (this.pausedByCall === paused) return;
    this.pausedByCall = paused;
    this.syncLoop();
  }

  isRunning(): boolean {
    return this.raf !== 0;
  }

  private shouldRun(): boolean {
    return (
      !this.disposed &&
      this.enabled &&
      !this.pausedByCall &&
      !this.reducedMotion &&
      !document.hidden &&
      Boolean(this.ctx)
    );
  }

  private syncLoop(): void {
    this.canvas.classList.toggle('is-off', !this.enabled || this.pausedByCall);
    if (this.shouldRun()) {
      this.canvas.dataset.snowState = 'running';
      if (!this.raf) {
        this.lastDraw = performance.now();
        this.raf = window.requestAnimationFrame(this.tick);
      }
    } else {
      if (this.raf) {
        window.cancelAnimationFrame(this.raf);
        this.raf = 0;
      }
      this.canvas.dataset.snowState = this.enabled ? 'paused' : 'off';
      this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  private tick = (now: number): void => {
    if (!this.shouldRun()) {
      this.raf = 0;
      this.canvas.dataset.snowState = this.enabled ? 'paused' : 'off';
      this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
      return;
    }
    const elapsed = now - this.lastDraw;
    if (elapsed >= FRAME_INTERVAL_MS) {
      const dt = Math.min(0.08, elapsed / 1000);
      this.lastDraw = now;
      this.stepAndDraw(dt, now * 0.001);
    }
    this.raf = window.requestAnimationFrame(this.tick);
  };

  private stepAndDraw(dt: number, t: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    for (const f of this.flakes) {
      f.y += f.vy * dt;
      f.x += (f.vx + Math.sin(t * 0.75 + f.driftPhase) * 9) * dt;
      if (f.y > h + 6) {
        f.y = -6;
        f.x = Math.random() * w;
      }
      if (f.x < -6) f.x = w + 6;
      else if (f.x > w + 6) f.x = -6;

      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fillStyle = f.cyan
        ? `rgba(125, 211, 252, ${f.alpha.toFixed(2)})`
        : `rgba(243, 246, 250, ${f.alpha.toFixed(2)})`;
      ctx.fill();
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.raf) {
      window.cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    document.removeEventListener('visibilitychange', this.onVis);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('janga:holiday-snow', this.onPref);
    this.motionMq?.removeEventListener?.('change', this.onMotion);
    this.canvas.remove();
  }
}
