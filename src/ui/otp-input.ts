import { synth } from '../audio/synth';
import { springOtpBox } from './motion';

export interface OtpController {
  getCode(): string;
  setCode(code: string, triggerComplete?: boolean): void;
  tune(slot: number, digit: number): void;
  clear(): void;
  focus(): void;
  setError(isError: boolean): void;
}

/**
 * Wires a 4-box numeric OTP input with auto-advance, backspace jump,
 * full 4-digit or URL paste extraction, and instant callback on the 4th digit.
 */
export function createOtpInput(
  container: HTMLElement,
  opts: {
    // In dial challenges the single editable slot has its own local input handler.
    dialOnly?: boolean;
    onChange?: (code: string) => void;
    onComplete?: (code: string) => void;
  }
): OtpController {
  const inputs = Array.from(container.querySelectorAll<HTMLInputElement>('input[data-otp]'));

  const readCode = (): string => inputs.map((i) => i.value.replace(/\D/g, '')).join('');

  const syncFilledState = () => {
    inputs.forEach((inp) => {
      inp.classList.toggle('is-filled', inp.value.length === 1);
    });
  };

  const emit = (triggerComplete: boolean) => {
    syncFilledState();
    const code = readCode();
    opts.onChange?.(code);
    if (triggerComplete && code.length === 4) {
      opts.onComplete?.(code);
    }
  };

  const fillFromString = (raw: string, startIndex = 0, triggerComplete = true) => {
    // Support pasting full invite URLs like https://.../?code=4829
    const urlMatch = raw.match(/[?&](?:code|room)=(\d{4})/i);
    const digits = (urlMatch ? urlMatch[1] : raw).replace(/\D/g, '');
    if (!digits) return;

    if (digits.length >= 4) {
      for (let i = 0; i < 4; i++) {
        inputs[i].value = digits[i] ?? '';
        if (inputs[i].value) springOtpBox(inputs[i]);
      }
      inputs[3].focus();
      inputs[3].select();
      synth.tap(10);
      emit(triggerComplete);
      return;
    }

    let cursor = startIndex;
    for (const ch of digits) {
      if (cursor >= inputs.length) break;
      inputs[cursor].value = ch;
      springOtpBox(inputs[cursor]);
      cursor++;
    }
    const nextIdx = Math.min(cursor, inputs.length - 1);
    inputs[nextIdx].focus();
    synth.tap(8);
    emit(triggerComplete);
  };

  if (!opts.dialOnly) inputs.forEach((inp, idx) => {
    inp.addEventListener('focus', () => {
      container.classList.remove('has-error');
      inp.select();
    });

    inp.addEventListener('input', () => {
      const cleaned = inp.value.replace(/\D/g, '');
      if (cleaned.length > 1) {
        fillFromString(cleaned, idx, true);
        return;
      }
      inp.value = cleaned;
      if (cleaned.length === 1) {
        springOtpBox(inp);
        synth.tap(8);
        if (idx < inputs.length - 1) {
          inputs[idx + 1].focus();
        }
      }
      emit(cleaned.length === 1 && idx === inputs.length - 1);
    });

    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace') {
        if (inp.value) {
          inp.value = '';
          synth.tap(6);
          emit(false);
          e.preventDefault();
          return;
        }
        if (idx > 0) {
          inputs[idx - 1].value = '';
          inputs[idx - 1].focus();
          synth.tap(6);
          emit(false);
          e.preventDefault();
        }
      } else if (e.key === 'ArrowLeft' && idx > 0) {
        inputs[idx - 1].focus();
        e.preventDefault();
      } else if (e.key === 'ArrowRight' && idx < inputs.length - 1) {
        inputs[idx + 1].focus();
        e.preventDefault();
      }
    });

    inp.addEventListener('paste', (e) => {
      const text = e.clipboardData?.getData('text') ?? '';
      if (!text) return;
      e.preventDefault();
      fillFromString(text, idx, true);
    });
  });

  return {
    getCode: readCode,
    setCode(code: string, triggerComplete = false) {
      const digits = code.replace(/\D/g, '').slice(0, 4);
      inputs.forEach((inp, i) => {
        inp.value = digits[i] ?? '';
        if (inp.value) springOtpBox(inp);
      });
      container.classList.remove('has-error');
      emit(triggerComplete);
      container.dispatchEvent(new Event("studio:digits"));
    },
    tune(slot, digit) {
      inputs[slot].value = String(digit);
      emit(false);
    },
    clear() {
      inputs.forEach((inp) => {
        inp.value = '';
      });
      container.classList.remove('has-error');
      emit(false);
    },
    focus() {
      const firstEmpty = inputs.find((i) => !i.value) ?? inputs[0];
      firstEmpty.focus();
    },
    setError(isError: boolean) {
      container.classList.toggle('has-error', isError);
    },
  };
}
