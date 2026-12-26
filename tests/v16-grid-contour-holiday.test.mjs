import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import {
  CONTOUR_CONSTANTS,
  sampleContourField,
} from '../src/ui/contour-backdrop.ts';
import { HOLIDAY_MAX_FLAKES } from '../src/ui/holiday-snow.ts';
import {
  ALL_SIGNALS,
  SECRET_FREQUENCIES,
  isSecretFrequencyCode,
  pickNonSecretCode,
} from '../src/config/easterEggs.ts';
import { CAMERA_FILTERS } from '../src/camera/filterEngine.ts';

test('Desktop 3/4/5-6 peer grid CSS strictly contains tiles inside viewport above dock', () => {
  const css = readFileSync('src/styles/carbon-hardware.css', 'utf8');
  assert.match(css, /body\.in-room #room #stage[\s\S]*overflow:\s*hidden !important/);
  assert.match(css, /body\.in-room #room #grid \.tile[\s\S]*min-width:\s*0 !important/);
  assert.match(css, /body\.in-room #room #grid \.tile[\s\S]*min-height:\s*0 !important/);
  assert.match(css, /body\.in-room #room #grid \.tile video[\s\S]*object-fit:\s*cover !important/);
  assert.match(css, /#grid\[data-peers='3'\] > \.tile:nth-child\(3\)[\s\S]*grid-column:\s*1 \/ -1 !important/);
  assert.match(css, /@media \(min-width: 1536px\)[\s\S]*#grid\[data-peers='3'\]/);
  assert.match(css, /#grid\[data-peers='4'\][\s\S]*grid-template-rows:\s*repeat\(2, minmax\(0, 1fr\)\) !important/);
  assert.match(css, /#grid\[data-peers='6'\][\s\S]*grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\) !important/);
  assert.match(css, /padding:\s*12px 14px calc\(88px \+ env\(safe-area-inset-bottom\)\) !important/);
});

test('GRIDO1 ContourBackdrop constants, corner brackets, chamfered CTAs, and local fonts exist', () => {
  assert.equal(CONTOUR_CONSTANTS.LINE_SCALE, 3.8);
  assert.equal(CONTOUR_CONSTANTS.LINE_COUNT, 2.5);
  assert.equal(CONTOUR_CONSTANTS.WAVE_AMOUNT, 0.37);
  assert.equal(CONTOUR_CONSTANTS.WAVE_SPEED, 1.66);
  assert.equal(CONTOUR_CONSTANTS.CELLS, 72);
  assert.equal(CONTOUR_CONSTANTS.FRAME_INTERVAL_MS, 32);
  assert.equal(CONTOUR_CONSTANTS.MAX_DPR, 1.5);
  assert.ok(Number.isFinite(sampleContourField(0.5, 0.5, 1.0)));

  const mainSrc = readFileSync('src/main.ts', 'utf8');
  assert.match(mainSrc, /const pauseForCall = peerCount >= 2;/);
  assert.match(mainSrc, /contourBackdrop\.setPaused\(pauseForCall\)/);
  assert.match(mainSrc, /holidaySnow\.setPaused\(pauseForCall\)/);
  assert.match(mainSrc, /const paused = pauseForCall \|\| chessOpen \|\| document.hidden \|\| motionQuery.matches/);
  assert.match(mainSrc, /studio\.setPaused\(paused\)/);
  assert.match(mainSrc, /flowWaveCtrl\?\.setPaused\(paused \|\| rtc.joined\)/);
  const studio = readFileSync('src/ui/studio.ts', 'utf8');
  assert.match(studio, /engine\?\.setActive\(visible && !paused\)/);
  assert.match(studio, /if \(paused \|\| !visible \|\| lightMode\(\)\) return/);
  const fonts = readFileSync('src/styles/fonts.css', 'utf8');
  assert.match(fonts, /@fontsource-variable\/plus-jakarta-sans/);
  assert.match(fonts, /@fontsource-variable\/jetbrains-mono/);

  const css = readFileSync('src/styles/carbon-hardware.css', 'utf8');
  assert.match(css, /clip-path:\s*polygon\(0 0, 100% 0, 100% calc\(100% - 10px\), calc\(100% - 10px\) 100%, 0 100%\)/);
  assert.match(css, /250ms cubic-bezier\(0\.33, 0, 0, 1\)/);

  for (const f of [
    'src/styles/fonts.css',
    'public/ash/ash-fx.js',
  ]) {
    assert.ok(existsSync(f), `Missing bundled asset ${f}`);
  }
});

test('Holiday Edition: snow cap <= 35, 1225 excluded from random codes, frost-pine, Winter Chime & Arctic Frost', () => {
  assert.ok(HOLIDAY_MAX_FLAKES > 0 && HOLIDAY_MAX_FLAKES <= 35);
  assert.equal(SECRET_FREQUENCIES.HOLIDAY_FREQUENCY, '1225');
  assert.equal(ALL_SIGNALS.length, 8);
  for (let i = 0; i < 600; i++) {
    const c = pickNonSecretCode();
    assert.notEqual(c, '1225');
    assert.equal(isSecretFrequencyCode(c), false);
  }
  const themesSrc = readFileSync('src/ui/themes.ts', 'utf8');
  assert.match(themesSrc, /id:\s*'frost-pine'/);
  assert.match(themesSrc, /unlocked\.has\('holiday_frequency'\)/);
  const css = readFileSync('src/styles/carbon-hardware.css', 'utf8');
  assert.match(css, /\[data-theme='frost-pine'\]/);
  assert.match(css, /#040a08/i);
  assert.match(css, /#e5484d/i);

  const sbSrc = readFileSync('src/ui/soundboard.ts', 'utf8');
  assert.match(sbSrc, /id:\s*'winter-chime',[\s\S]*label:\s*'Winter Chime'/);
  assert.match(sbSrc, /synth\.playWinterChime\(\)/);
  const mobileSrc = readFileSync('src/ui/mobile-room-shell.ts', 'utf8');
  assert.match(mobileSrc, /id:\s*'winter-chime',[\s\S]*label:\s*'Winter Chime'/);
  assert.match(mobileSrc, /id\s*=\s*'roomHolidaySnowBtn'/);
  assert.ok(CAMERA_FILTERS.some((f) => f.id === 'arctic-frost' && f.label === 'Arctic Frost'));

  const html = readFileSync('index.html', 'utf8');
  assert.match(html, /id="holidaySnowBtn"/);
  assert.match(html, /class="holiday-snowflake"/);
  const ashHtml = readFileSync('public/ash/index.html', 'utf8');
  assert.match(ashHtml, /src="\/ash\/ash-fx\.js"/);
  assert.match(ashHtml, /class="holiday-snowflake"/);
});
