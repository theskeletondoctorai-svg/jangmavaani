import { synth } from '../audio/synth';
import { huntFeedback } from '../config/digitHunt';
import { ALL_SIGNALS, unlockSignal } from '../config/easterEggs';
import type { OtpController } from './otp-input';

/** Local-only dial mode. It never submits a code or starts a room. */
export class DigitHunt {
  readonly passport = document.createElement('button');
  private readonly fourth = document.querySelector<HTMLInputElement>('[data-otp="3"]')!;
  private readonly panel = document.querySelector<HTMLElement>('.session-panel')!;
  private readonly title = this.panel.querySelector('h2')!;
  private readonly prompt = this.panel.querySelector<HTMLElement>('.module-intro')!;
  private readonly prefix: string;
  private readonly otp: OtpController;
  locked = false;

  constructor(prefix: string, otp: OtpController) {
    this.prefix = prefix;
    this.otp = otp;
    this.panel.dataset.hunt = 'tuning';
    this.title.textContent = 'Find the fourth digit';
    this.prompt.id = 'huntPrompt';
    this.prompt.setAttribute('role', 'status');
    this.prompt.textContent = 'Tune the 4th digit to unlock the transmission.';
    this.panel.querySelector('label[for="name"]')!.textContent = 'Callsign (optional)';
    this.panel.querySelector<HTMLInputElement>('#name')!.required = false;
    this.panel.querySelectorAll<HTMLInputElement>('[data-otp]').forEach(input => {
      input.disabled = input !== this.fourth;
    });
    this.fourth.setAttribute('aria-describedby', this.prompt.id);
    document.getElementById('dialHit')!.setAttribute('aria-describedby', this.prompt.id);
    document.querySelector('.hardware-foot > span')!.textContent = 'Drag the bezel or use the arrow keys';
    this.otp.setCode(prefix, false);

    const actions = document.createElement('div');
    actions.className = 'hunt-actions';
    const exit = document.createElement('a');
    exit.href = '/';
    exit.textContent = 'Back to studio';
    this.passport.type = 'button';
    this.passport.className = 'quiet-pill';
    this.passport.textContent = 'View signals';
    this.passport.hidden = true;
    actions.append(this.passport, exit);
    this.panel.appendChild(actions);

    // A numeric keyboard is an alternative to dragging the bezel. Only its last
    // digit is editable. A paste must never enter the room-code completion path.
    const enter = (value: string) => {
      if (this.locked) return;
      const last = value.replace(/\D/g, '').slice(-1);
      if (last) this.tune(Number(last));
      else this.otp.setCode(prefix, false);
      this.fourth.select();
      document.getElementById('otpGroup')!.dispatchEvent(new Event('studio:digits'));
    };
    this.fourth.addEventListener('focus', () => this.fourth.select());
    this.fourth.addEventListener('input', () => enter(this.fourth.value));
    this.fourth.addEventListener('paste', e => {
      e.preventDefault();
      enter(e.clipboardData?.getData('text') ?? '');
    });
  }

  tune(digit: number) {
    if (this.locked) return;
    this.otp.tune(3, digit);
    const { signal, pitch } = huntFeedback(this.prefix, digit);
    if (!signal) {
      synth.tick(pitch);
      return;
    }
    this.locked = true;
    this.fourth.readOnly = true;
    this.panel.dataset.hunt = 'locked';
    const meta = ALL_SIGNALS.find(item => item.id === signal)!;
    const { unlockedNow } = unlockSignal(signal);
    this.title.textContent = meta.title;
    const result = unlockedNow ? 'Signal unlocked' : 'Signal rediscovered';
    this.prompt.textContent = meta.reward ? result + ' · ' + meta.reward.replace(/^Unlocks /, '') : result;
    this.passport.hidden = false;
    document.getElementById('dialHit')!.setAttribute('aria-disabled', 'true');
    synth.lockIn();
  }
}
