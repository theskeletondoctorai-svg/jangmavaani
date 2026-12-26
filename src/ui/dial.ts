import { synth } from '../audio/synth';
import { lightMode } from './preferences';
import { sonar } from './sonar';
import type { DigitHunt } from './digit-hunt';

const step = Math.PI / 5,
  tau = Math.PI * 2;
export function wireDial(
  tune: (slot: number, value: number) => void,
  generate: () => Promise<void>,
  rotate: (angle: number) => void,
  inspecting: () => boolean,
  hunt: DigitHunt | null = null
) {
  const hit = document.querySelector<HTMLButtonElement>('#dialHit')!;
  const inputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('[data-otp]')
  );
  const detent = document.querySelector('#detent')!;
  let slot = 0,
    angle = 0,
    notch = 0,
    pointer: number | null = null,
    prev = 0,
    time = 0,
    velocity = 0,
    travel = 0,
    raf = 0,
    bezel = false;
  let lastGenerate = -Infinity;
  const show = (n: number) => {
    const digit = ((n % 10) + 10) % 10;
    detent.textContent = String(digit).padStart(2, '0');
    hit.setAttribute('aria-valuenow', String(digit));
    hit.setAttribute('aria-valuetext', 'Digit ' + (slot + 1) + ': ' + digit);
  };
  const select = (i: number) => {
    cancelAnimationFrame(raf);
    if (hunt) i = 3;
    slot = i;
    notch = Number(inputs[i].value) || 0;
    angle = notch * step;
    inputs.forEach((el, j) => el.classList.toggle('selected', i === j));
    show(notch);
    rotate(angle);
  };
  inputs.forEach((el, i) => {
    el.addEventListener('focus', () => select(i));
    el.addEventListener('input', () =>
      select(
        Math.max(0, inputs.indexOf(document.activeElement as HTMLInputElement))
      )
    );
  });
  select(hunt ? 3 : 0);
  document
    .getElementById('otpGroup')!
    .addEventListener('studio:digits', () => select(slot));
  const apply = (a: number) => {
    if (hunt?.locked || !Number.isFinite(a)) return;
    const next = Math.round(a / step);
    if (hunt) {
      // A single fast pointer event may cross several notches. Stop on the first hit.
      const direction = Math.sign(next - notch);
      while (notch !== next) {
        notch += direction;
        hunt.tune(((notch % 10) + 10) % 10);
        show(notch);
        if (hunt.locked) {
          a = notch * step;
          break;
        }
      }
    }
    angle = a;
    rotate(a);
    if (!hunt && next !== notch) {
      notch = next;
      tune(slot, ((next % 10) + 10) % 10);
      show(next);
      synth.tap(8);
    }
  };
  const coords = (e: PointerEvent) => {
    const r = hit.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 2 - 1,
      y = ((e.clientY - r.top) / r.height) * 2 - 1;
    return { a: Math.atan2(y, x), r: Math.hypot(x, y) };
  };
  const settle = (v: number) => {
    if (hunt?.locked) return;
    if (lightMode()) {
      apply(Math.round(angle / step) * step);
      return;
    }
    const goal =
      Math.round((angle + Math.max(-2.4, Math.min(2.4, v * 0.085))) / step) *
      step;
    let t = performance.now();
    const frame = (now: number) => {
      const dt = Math.min(0.025, (now - t) / 1000);
      t = now;
      v += ((goal - angle) * 520 - 38 * v) * dt;
      apply(angle + v * dt);
      if (hunt?.locked) return;
      if (Math.abs(goal - angle) < 0.004 && Math.abs(v) < 0.05) {
        apply(goal);
        return;
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
  };
  hit.addEventListener('pointerdown', (e) => {
    if (hunt?.locked || pointer !== null || !e.isPrimary || e.button !== 0 || inspecting())
      return;
    const pt = coords(e);
    if (pt.r > 1) return;
    e.preventDefault();
    cancelAnimationFrame(raf);
    hit.setPointerCapture(e.pointerId);
    pointer = e.pointerId;
    prev = pt.a;
    time = e.timeStamp;
    velocity = 0;
    travel = 0;
    bezel = pt.r > 0.47;
    void synth.unlock();
  });
  hit.addEventListener('pointermove', (e) => {
    if (hunt?.locked || pointer !== e.pointerId || !bezel || inspecting()) return;
    const a = coords(e).a;
    const delta = ((a - prev + Math.PI * 3) % tau) - Math.PI;
    const dt = Math.max(0.004, (e.timeStamp - time) / 1000);
    velocity = velocity * 0.22 + (0.78 * delta) / dt;
    travel += Math.abs(delta);
    time = e.timeStamp;
    prev = a;
    apply(angle + delta);
  });
  const end = (e: PointerEvent, cancel = false) => {
    if (e.pointerId !== pointer) return;
    pointer = null;
    if (hit.hasPointerCapture(e.pointerId))
      hit.releasePointerCapture(e.pointerId);
    if (hunt?.locked) return;
    const v = cancel || e.timeStamp - time > 110 ? 0 : velocity;
    if (!cancel && !inspecting() && travel < 0.1) {
      sonar(e.clientX, e.clientY);
      synth.tap(6);
    }
    const flick =
      !hunt &&
      !cancel &&
      bezel &&
      !inspecting() &&
      Math.abs(v) > 8.5 &&
      travel > 1.1 &&
      performance.now() - lastGenerate > 1200;
    if (flick) {
      lastGenerate = performance.now();
      cancelAnimationFrame(raf);
      angle = Math.round(angle / step) * step;
      rotate(angle);
      void generate().then(() => select(slot));
    } else if (bezel) settle(v);
  };
  hit.addEventListener('pointerup', (e) => end(e));
  hit.addEventListener('pointercancel', (e) => end(e, true));
  hit.addEventListener('lostpointercapture', (e) => {
    if (pointer === e.pointerId) end(e, true);
  });
  const onKey = (e: KeyboardEvent) => {
    if (hunt?.locked) return;
    const d = ['ArrowRight', 'ArrowUp'].includes(e.key)
      ? 1
      : ['ArrowLeft', 'ArrowDown'].includes(e.key)
        ? -1
        : 0;
    if (d) {
      e.preventDefault();
      cancelAnimationFrame(raf);
      if (hunt) void synth.unlock().catch(() => {});
      apply((notch + d) * step);
    }
    if (e.key === 'Enter' && e.currentTarget === hit) {
      const b = hit.getBoundingClientRect();
      sonar(b.left + b.width / 2, b.top + b.height / 2);
      synth.tap(6);
    }
  };
  hit.addEventListener('keydown', onKey);
  if (hunt) inputs[3].addEventListener('keydown', onKey);
  return () => select(slot);
}
