import { synth } from '../audio/synth';

export interface HoldVerbCallbacks {
  onProgress(value: number): void;
  onComplete(): void;
  onTiltData(x: number, y: number): void;
}

/**
 * Single thumb verb: Hold-to-Power-Up / Connect circular progress ring.
 * Unlocks Web Audio API and requests mobile DeviceOrientation permission on hold.
 */
export function wireHoldVerb(
  button: HTMLElement,
  ringCircle: SVGCircleElement | null,
  labelEl: HTMLElement | null,
  cb: HoldVerbCallbacks
): { setPower(v: number): void } {
  let holding = false;
  let power = 0;
  let raf = 0;
  let lastTs = 0;
  let lastPulse = 0;
  let tiltListening = false;

  const circumference = ringCircle ? 2 * Math.PI * Number(ringCircle.getAttribute('r') || 22) : 138;
  if (ringCircle) {
    ringCircle.style.strokeDasharray = `${circumference}`;
    ringCircle.style.strokeDashoffset = `${circumference}`;
  }

  const renderRing = (val: number) => {
    if (ringCircle) {
      ringCircle.style.strokeDashoffset = `${circumference * (1 - val)}`;
    }
    button.style.setProperty('--hold-progress', val.toFixed(3));
    if (labelEl) {
      if (val >= 0.99) labelEl.textContent = 'Powered · Creating 4-digit room…';
      else if (holding) labelEl.textContent = `Powering up · ${Math.round(val * 100)}%`;
      else labelEl.textContent = 'Hold to Power Up & Create Room';
    }
  };

  const requestDeviceTilt = async () => {
    if (tiltListening || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const DOE = window.DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (DOE && typeof DOE.requestPermission === 'function') {
      try {
        const res = await DOE.requestPermission();
        if (res !== 'granted') return;
      } catch {
        return;
      }
    }
    tiltListening = true;
    window.addEventListener(
      'deviceorientation',
      (e) => {
        if (e.gamma === null || e.beta === null) return;
        const nx = Math.max(-1, Math.min(1, e.gamma / 35));
        const ny = Math.max(-1, Math.min(1, (e.beta - 35) / 35));
        cb.onTiltData(nx, ny);
      },
      { passive: true }
    );
  };

  const step = (ts: number) => {
    const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016;
    lastTs = ts;

    if (holding) {
      power = Math.min(1, power + dt * 1.15);
      if (ts - lastPulse > 95) {
        lastPulse = ts;
        synth.holdPulse(power);
      }
      cb.onProgress(power);
      renderRing(power);
      if (power >= 1) {
        holding = false;
        power = 0;
        cb.onProgress(0);
        synth.lockIn();
        cb.onComplete();
        return;
      }
      raf = window.requestAnimationFrame(step);
    } else if (power > 0.001) {
      power = Math.max(0, power - dt * 1.9);
      cb.onProgress(power);
      renderRing(power);
      if (power > 0.001) {
        raf = window.requestAnimationFrame(step);
      } else {
        power = 0;
        renderRing(0);
      }
    }
  };

  const startHold = (e: Event) => {
    e.preventDefault();
    void synth.unlock();
    void requestDeviceTilt();
    holding = true;
    button.classList.add('is-holding');
    lastTs = performance.now();
    synth.tap(10);
    window.cancelAnimationFrame(raf);
    raf = window.requestAnimationFrame(step);
  };

  const endHold = () => {
    if (!holding) return;
    holding = false;
    button.classList.remove('is-holding');
    lastTs = performance.now();
    window.cancelAnimationFrame(raf);
    raf = window.requestAnimationFrame(step);
  };

  button.addEventListener('pointerdown', startHold);
  button.addEventListener('pointerup', endHold);
  button.addEventListener('pointercancel', endHold);
  button.addEventListener('pointerleave', endHold);
  button.addEventListener('contextmenu', (e) => e.preventDefault());

  // Keyboard accessibility: hold Space or Enter
  button.addEventListener('keydown', (e) => {
    if ((e.code === 'Space' || e.code === 'Enter') && !e.repeat) {
      startHold(e);
    }
  });
  button.addEventListener('keyup', (e) => {
    if (e.code === 'Space' || e.code === 'Enter') {
      endHold();
    }
  });

  return {
    setPower(v: number) {
      power = Math.max(0, Math.min(1, v));
      renderRing(power);
    },
  };
}
