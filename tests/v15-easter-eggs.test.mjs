import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  ALL_SIGNALS,
  SECRET_FREQUENCIES,
  SIGNALS_STORAGE_KEY,
  hasSignal,
  isSecretFrequencyCode,
  matchSecretFrequency,
  pickNonSecretCode,
  readDiscoveredSignals,
  unlockSignal,
} from '../src/config/easterEggs.ts';
import {
  evaluateDualPing,
  evaluateSelfDestructCooldown,
} from '../worker/easter-eggs-protocol.ts';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('Secret frequency config defines exact 5 codes and never leaks codes in hints', () => {
  assert.deepEqual(SECRET_FREQUENCIES, {
    GHOST_CHANNEL: '0000',
    CRT_PHOSPHOR: '1337',
    NUMBERS_STATION: '0404',
    CREATOR_FREQUENCY: '0001',
    HOLIDAY_FREQUENCY: '1225',
  });
  assert.equal(ALL_SIGNALS.length, 8);
  for (const sig of ALL_SIGNALS) {
    for (const code of Object.values(SECRET_FREQUENCIES)) {
      assert.ok(!sig.hint.includes(code), `Hint for ${sig.id} leaked secret code ${code}`);
    }
  }
  assert.equal(matchSecretFrequency('0000'), 'ghost_channel');
  assert.equal(matchSecretFrequency('1337'), 'crt_phosphor');
  assert.equal(matchSecretFrequency('0404'), 'numbers_station');
  assert.equal(matchSecretFrequency('0001'), 'creator_frequency');
  assert.equal(matchSecretFrequency('1225'), 'holiday_frequency');
  assert.equal(matchSecretFrequency('4821'), null);
});

test('Random code generation never returns any of the 4 SECRET_FREQUENCIES and DO marks them trivial', () => {
  // Force rand() to hit values matching 0000, 0001, 0404, 1337 first, then a safe code
  const seq = [0.0, 0.0002, 0.0374, 0.5];
  let i = 0;
  const code = pickNonSecretCode(() => seq[Math.min(i++, seq.length - 1)]);
  assert.equal(isSecretFrequencyCode(code), false);
  assert.match(code, /^\d{4}$/);

  for (let n = 0; n < 500; n++) {
    const c = pickNonSecretCode();
    assert.equal(isSecretFrequencyCode(c), false);
  }

  const doSrc = readFileSync('worker/room-do.ts', 'utf8');
  for (const c of ['0000', '0001', '0404', '1225', '1337']) {
    assert.ok(doSrc.includes(`'${c}'`), `worker/room-do.ts TRIVIAL_CODES missing ${c}`);
  }
  assert.match(doSrc, /isSecretFrequencyCode\(code\)/);
  assert.match(doSrc, /allowCustom && isTrivialCode\(code\)/);
  const idxSrc = readFileSync('worker/index.ts', 'utf8');
  assert.match(idxSrc, /!allowCustom\s*&&\s*isTrivialCode\(code\)\s*&&\s*!isSecretFrequencyCode\(code\)/);
  const html = readFileSync('index.html', 'utf8');
  assert.match(html, /id="allowCustomCodes"/);
});

test('Dual-Ping Shockwave triggers ONLY when two distinct peers ping within 500ms', () => {
  // Same peer double-tap within 100ms -> MUST NOT trigger
  const r1 = evaluateDualPing([], 'peer-a', 1000);
  assert.equal(r1.triggered, false);
  const r2 = evaluateDualPing(r1.nextRecent, 'peer-a', 1100);
  assert.equal(r2.triggered, false);

  // Different peer past 500ms -> MUST NOT trigger
  const r3 = evaluateDualPing(r2.nextRecent, 'peer-b', 1700);
  assert.equal(r3.triggered, false);

  // Different peer within 500ms -> MUST trigger shockwave and reset buffer
  const r4 = evaluateDualPing(r3.nextRecent, 'peer-a', 2000);
  assert.equal(r4.triggered, true);
  assert.equal(r4.matchedPeerId, 'peer-b');
  assert.deepEqual(r4.nextRecent, []);
});

test('/selfdestruct enforces 30s room cooldown cleanly', () => {
  const first = evaluateSelfDestructCooldown(0, 10_000);
  assert.equal(first.allowed, true);
  assert.equal(first.nextLastAt, 10_000);

  const spam = evaluateSelfDestructCooldown(first.nextLastAt, 22_000);
  assert.equal(spam.allowed, false);
  assert.equal(spam.waitSec, 18);
  assert.equal(spam.nextLastAt, 10_000);

  const after = evaluateSelfDestructCooldown(first.nextLastAt, 40_001);
  assert.equal(after.allowed, true);
  assert.equal(after.nextLastAt, 40_001);
});

test('janga_signals_found unlock persistence unlocks crt_phosphor and creator_frequency cleanly', () => {
  const store = memoryStorage();
  assert.equal(SIGNALS_STORAGE_KEY, 'janga_signals_found');
  assert.deepEqual(readDiscoveredSignals(store), []);
  assert.equal(hasSignal('crt_phosphor', store), false);

  const u1 = unlockSignal('crt_phosphor', store);
  assert.equal(u1.unlockedNow, true);
  assert.equal(hasSignal('crt_phosphor', store), true);
  assert.deepEqual(readDiscoveredSignals(store), ['crt_phosphor']);

  // Duplicate unlock is idempotent
  const u2 = unlockSignal('crt_phosphor', store);
  assert.equal(u2.unlockedNow, false);
  assert.deepEqual(u2.found, ['crt_phosphor']);

  // Verify themes.ts checks janga_signals_found for crt_phosphor and carbon-hardware.css defines #22c55e
  const themesSrc = readFileSync('src/ui/themes.ts', 'utf8');
  assert.match(themesSrc, /crt_phosphor/);
  assert.match(themesSrc, /janga_signals_found/);
  const css = readFileSync('src/styles/carbon-hardware.css', 'utf8');
  assert.match(css, /\[data-theme='crt-phosphor'\]/);
  assert.match(css, /#22c55e/i);
  assert.match(css, /#030805/i);
});

test('welcome bassMode sync and cricketsStopTimer cleanup are wired cleanly', () => {
  const rtcSrc = readFileSync('src/net/rtc.ts', 'utf8');
  assert.match(rtcSrc, /if \(msg\.bassMode === true\)/);
  assert.match(rtcSrc, /onWsPacket\?\.\(\{ type: 'bass_mode', enabled: true \}\)/);

  const eeSrc = readFileSync('src/ui/easter-eggs.ts', 'utf8');
  assert.match(eeSrc, /private cricketsStopTimer: number \| null = null/);
  assert.match(eeSrc, /window\.clearTimeout\(this\.cricketsStopTimer\)/);
  assert.match(eeSrc, /this\.clearCricketsStopTimer\(\)/);

  // Every live Easter egg WS packet broadcast by RoomSessionDO MUST pass rtc.ts allowlist
  for (const pkt of [
    'dual_ping_shockwave',
    'self_destruct',
    'self_destruct_cooldown',
    'bass_mode',
  ]) {
    assert.ok(rtcSrc.includes(`msg.type === '${pkt}'`), `src/net/rtc.ts drops WS packet ${pkt}`);
  }
});
