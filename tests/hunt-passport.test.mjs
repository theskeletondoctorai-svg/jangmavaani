import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { ALL_SIGNALS, SECRET_FREQUENCY_CODES, readDiscoveredSignals, unlockSignal } from '../src/config/easterEggs.ts';
import { parseHuntPrefix, huntFeedback } from '../src/config/digitHunt.ts';
import { getVisibleThemes } from '../src/ui/themes.ts';
import { passportCallsign, passportSlots, drawPassport, createPassportPng, sharePassport } from '../src/ui/signal-passport.ts';

function replace(t, key, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { value, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, key, original);
    else delete globalThis[key];
  });
}

test('hunt accepts only one valid three-digit prefix, preserving leading zeroes and room links', () => {
  for (const code of SECRET_FREQUENCY_CODES) {
    const prefix = code.slice(0, 3);
    assert.equal(parseHuntPrefix('?utm_source=shorts&hunt=' + prefix), prefix);
  }
  for (const search of ['', '?hunt=', '?hunt=1225', '?hunt=12', '?hunt=xyz', '?hunt=333',
    '?hunt=+122', '?hunt=12-2', '?hunt=%EF%BC%91%EF%BC%92%EF%BC%92', '?hunt=122%0A',
    '?hunt=122&hunt=122', '?hunt=122&code=1234', '?room=1234&hunt=040']) {
    assert.equal(parseHuntPrefix(search), null, search);
  }
});

test('proximity is circular and both endings of the shared 000 prefix can lock', () => {
  assert.equal(huntFeedback('000', 0).signal, 'ghost_channel');
  assert.equal(huntFeedback('000', 1).signal, 'creator_frequency');
  assert.equal(huntFeedback('000', 9).pitch, huntFeedback('000', 2).pitch);
  assert.equal(huntFeedback('133', 7).signal, 'crt_phosphor');
  assert.equal(huntFeedback('040', 4).signal, 'numbers_station');
  assert.equal(huntFeedback('122', 5).signal, 'holiday_frequency');
  for (let i = 0; i < 5; i++) {
    assert.equal(huntFeedback('122', i).signal, null);
    assert.ok(huntFeedback('122', i).pitch < huntFeedback('122', i + 1).pitch);
  }
});

test('real TX–04 skips no detents, locks exactly once, never generates a room and supports typing', async t => {
  replace(t, 'matchMedia', () => ({ matches: true }));
  replace(t, 'cancelAnimationFrame', () => {});
  replace(t, 'window', {});
  let stored = null;
  replace(t, 'localStorage', { getItem: () => stored, setItem: (_, value) => { stored = value; } });
  const hooks = registerHooks({
    resolve(id, context, next) {
      return next(id.startsWith('.') && !id.endsWith('.ts') ? id + '.ts' : id, context);
    },
  });
  const [{ wireDial }, { DigitHunt }, { createOtpInput }, { synth }] = await Promise.all([
    import('../src/ui/dial.ts'), import('../src/ui/digit-hunt.ts'), import('../src/ui/otp-input.ts'),
    import('../src/audio/synth.ts'),
  ]).finally(() => hooks.deregister());
  const chime = t.mock.method(synth, 'lockIn', () => {});
  const tick = t.mock.method(synth, 'tick', () => {});
  class Element extends EventTarget {
    value = '';
    dataset = {};
    classList = { toggle() {}, remove() {} };
    select() {}
    append() {}
    appendChild() {}
    setAttribute(key, value) { this[key] = value; }
    setPointerCapture() {}
    hasPointerCapture() { return false; }
    getBoundingClientRect() { return { width: 100, height: 100, left: 0, top: 0 }; }
  }
  function setup(prefix) {
    const inputs = Array.from({ length: 4 }, () => new Element());
    const hit = new Element(), panel = new Element(), group = new Element(), title = new Element(), prompt = new Element();
    panel.querySelector = selector => ({ h2: title, '.module-intro': prompt }[selector] || new Element());
    panel.querySelectorAll = group.querySelectorAll = () => inputs;
    const elements = { '#dialHit': hit, '#otpGroup': group, '[data-otp="3"]': inputs[3], '.session-panel': panel };
    replace(t, 'document', {
      querySelector: key => elements[key] || new Element(), querySelectorAll: () => inputs,
      getElementById: id => elements['#' + id], createElement: () => new Element(),
    });
    const otp = createOtpInput(group, { dialOnly: true, onComplete: () => assert.fail('room completion') });
    const hunt = new DigitHunt(prefix, otp);
    const generate = t.mock.fn(async () => {});
    wireDial(() => assert.fail('room tuning'), generate, () => {}, () => false, hunt);
    return { hit, generate, inputs, hunt, title, prompt, otp };
  }
  const { hit, inputs, otp, title, prompt, hunt, generate } = setup('122');
  assert.deepEqual(inputs.map(i => i.value), ['1', '2', '2', '']);
  assert.deepEqual(inputs.map(i => i.disabled), [true, true, true, false]);
  assert.equal(prompt.textContent, 'Tune the 4th digit to unlock the transmission.');
  assert.equal(hunt.passport.hidden, true);
  assert.equal(stored, null);
  const pointer = (type, radians) => hit.dispatchEvent(Object.assign(new Event(type), {
    pointerId: 9, button: 0, isPrimary: true, clientX: 50 + 40 * Math.cos(radians), clientY: 50 + 40 * Math.sin(radians),
  }));
  pointer('pointerdown', 0);
  pointer('pointermove', 1.3);
  pointer('pointermove', 3.9); // crosses 5 on the way to 6
  pointer('pointerup', 3.9);
  hit.dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowRight' }));
  assert.equal(otp.getCode(), '1225');
  assert.equal(hit['aria-valuenow'], '5');
  assert.equal(chime.mock.callCount(), 1);
  assert.equal(tick.mock.callCount(), 4);
  assert.equal(generate.mock.callCount(), 0);
  assert.equal(title.textContent, 'Winter Frequency');
  assert.equal(hunt.passport.hidden, false);
  assert.deepEqual(readDiscoveredSignals(), ['holiday_frequency']);
  const typed = setup('040');
  typed.inputs[3].value = '4';
  typed.inputs[3].dispatchEvent(new Event('input'));
  assert.equal(typed.hunt.locked, true);
  assert.equal(typed.hit['aria-valuenow'], '4');
  assert.deepEqual(readDiscoveredSignals(), ['holiday_frequency', 'numbers_station']);
});

test('passport slots have stable order, no secret metadata, and accurate empty and full states', () => {
  const ids = ALL_SIGNALS.map(s => s.id);
  assert.deepEqual(passportSlots(new Set()).map(s => s.unlocked), Array(8).fill(false));
  assert.deepEqual(passportSlots(new Set(ids)).map(s => s.unlocked), Array(8).fill(true));
  const slots = passportSlots(new Set([ids[7], 'bogus', ids[2], ids[2]]));
  assert.deepEqual(slots.map(s => s.unlocked), [false,false,true,false,false,false,false,true]);
  assert.deepEqual(slots[7], { number: '08', unlocked: true });
  assert.equal(passportCallsign('    '), 'Operator');
  assert.equal(passportCallsign('ASH１２２５'), 'ASH••••');
  assert.equal(passportCallsign('0\u200b404'), '••••');
});

function recordingPen() {
  const texts = [];
  const clipped = [];
  const ctx = new Proxy({
    fillText: text => texts.push(text),
    fillRect: (...args) => clipped.push(args),
    measureText: text => ({ width: text.length * 25 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  }, { get: (target, field) => target[field] ?? (() => {}) });
  return { ctx, texts, clipped };
}

test('actual Canvas labels render the correct slot states without codes, titles, hints or URL parameters', () => {
  const { ctx, texts, clipped } = recordingPen();
  drawPassport(ctx, new Set(['ghost_channel','holiday_frequency','invalid']), 'Scout1225', 'https://example.org/?hunt=122&code=1234');
  assert.deepEqual(clipped[0], [0, 0, 1080, 1350]);
  assert.ok(texts.includes('Scout••••'));
  assert.ok(texts.includes('2 / 8 SIGNALS UNLOCKED'));
  assert.ok(texts.includes('Built by Aadil SH (ASH)'));
  assert.ok(texts.includes('https://example.org'));
  assert.deepEqual(texts.filter(text => text.endsWith(' FOUND')), ['01  FOUND','08  FOUND']);
  assert.equal(texts.filter(text => text.endsWith('  LOCKED')).length, 6);
  const visible = texts.join('\n');
  assert.doesNotMatch(visible, /\d{4}|hunt=|code=/);
  for (const s of ALL_SIGNALS) assert.ok(!visible.includes(s.title) && !visible.includes(s.hint));
});

test('PNG is encoded at 1080×1350 after waiting for both bundled typefaces', async t => {
  const { ctx } = recordingPen();
  const fonts = [];
  const canvas = {
    getContext: () => ctx,
    toBlob(callback, type) { assert.equal(fonts.length, 2); callback(new Blob(['image'], { type })); },
  };
  replace(t, 'document', {
    createElement: () => canvas, querySelector: () => ({ href: 'https://example.org/' }),
    fonts: { load: async family => fonts.push(family) },
  });
  const png = await createPassportPng(new Set(), 'Operator');
  assert.equal(png.type, 'image/png');
  assert.deepEqual([canvas.width, canvas.height], [1080, 1350]);
  assert.match(fonts[0], /Plus Jakarta Sans Variable/);
  assert.match(fonts[1], /JetBrains Mono Variable/);
});

test('native sharing uses a PNG File, cancellation is quiet and unsupported or denied sharing downloads once', async t => {
  const png = new Blob(['image'], { type: 'image/png' });
  const downloads = [];
  replace(t, 'document', { body: { appendChild() {} }, createElement: () => ({
    click() { downloads.push(this.download); }, remove() {},
  }) });
  replace(t, 'window', { setTimeout: fn => fn() });
  const nav = {
    canShare: ({ files }) => files[0] instanceof File && files[0].type === 'image/png',
    share: t.mock.fn(async () => {}),
  };
  replace(t, 'navigator', nav);
  assert.equal(await sharePassport(png), 'shared');
  assert.equal(nav.share.mock.calls[0].arguments[0].files[0].name, 'jangamavaani-signal-passport.png');
  nav.share = async () => { throw new DOMException('cancelled', 'AbortError'); };
  assert.equal(await sharePassport(png), 'cancelled');
  assert.equal(downloads.length, 0);
  nav.share = async () => { throw new DOMException('blocked', 'NotAllowedError'); };
  assert.equal(await sharePassport(png), 'downloaded');
  nav.canShare = () => false;
  assert.equal(await sharePassport(png), 'downloaded');
  delete nav.share;
  assert.equal(await sharePassport(png), 'downloaded');
  assert.deepEqual(downloads, Array(3).fill('jangamavaani-signal-passport.png'));
});

test('discoveries still reach the passport and theme chooser with browser storage disabled', t => {
  replace(t, 'window', {});
  replace(t, 'localStorage', { getItem() { throw Error(); }, setItem() { throw Error(); } });
  assert.equal(unlockSignal('crt_phosphor').unlockedNow, true);
  assert.equal(unlockSignal('crt_phosphor').unlockedNow, false);
  assert.ok(getVisibleThemes().some(t => t.id === 'crt-phosphor'));
  assert.equal(passportSlots(new Set(readDiscoveredSignals()))[1].unlocked, true);
});
