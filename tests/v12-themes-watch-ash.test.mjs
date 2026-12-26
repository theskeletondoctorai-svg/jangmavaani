import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  DARK_THEMES,
  DEFAULT_THEME_ID,
  THEME_STORAGE_KEY,
  getThemeSpec,
  getVisibleThemes,
  isValidThemeId,
} from '../src/ui/themes.ts';
import {
  ASH_POS_STORAGE_KEY,
  DRAG_THRESHOLD_PX,
  clampFloatingPos,
  computePanelAnchor,
  fromNormalizedPos,
  isDragGesture,
  toNormalizedPos,
} from '../src/ui/floating-ash.ts';

test('Ultra-dark theme registry defines 5 default palettes + secret crt-phosphor & frost-pine with obsidian-cyan default', () => {
  assert.equal(THEME_STORAGE_KEY, 'janga_theme');
  assert.equal(DEFAULT_THEME_ID, 'obsidian-cyan');
  assert.equal(getVisibleThemes().length, 5);
  assert.equal(DARK_THEMES.length, 7);
  assert.deepEqual(
    getVisibleThemes().map((t) => t.id),
    ['obsidian-cyan', 'oled-stealth', 'midnight-cobalt', 'void-emerald', 'abyssal-indigo']
  );
  assert.equal(DARK_THEMES[5].id, 'crt-phosphor');
  assert.equal(DARK_THEMES[5].secret, true);
  assert.equal(DARK_THEMES[6].id, 'frost-pine');
  assert.equal(DARK_THEMES[6].secret, true);
  for (const t of DARK_THEMES) {
    assert.ok(isValidThemeId(t.id));
    assert.doesNotMatch(
      `${t.canvas} ${t.surface1} ${t.surface2} ${t.accent} ${t.accent2}`,
      /#(f29f3d|f6b05b|d4a359|f59e0b|fbbf24|fb923c|ec4899|f43f5e|ff00ff)/i
    );
  }
  assert.equal(getThemeSpec('unknown').id, 'obsidian-cyan');
  assert.equal(getThemeSpec('obsidian-cyan').canvas, '#05070A');
  assert.equal(getThemeSpec('obsidian-cyan').accent, '#38BDF8');
  assert.equal(getThemeSpec('obsidian-cyan').accent2, '#00F0A0');
});

test('Floating ASH drag threshold separates tap (<6px) vs drag (>=6px)', () => {
  assert.equal(ASH_POS_STORAGE_KEY, 'janga_ai_pos');
  assert.equal(DRAG_THRESHOLD_PX, 6);
  assert.equal(isDragGesture(100, 100, 104, 103), false); // dist = 5
  assert.equal(isDragGesture(100, 100, 106, 100), true); // dist = 6
  assert.equal(isDragGesture(100, 100, 100, 120), true);
});

test('Floating ASH coordinates clamp strictly inside viewport and normalize cleanly', () => {
  assert.deepEqual(clampFloatingPos(-50, -30, 80, 44, 390, 844), { x: 12, y: 12 });
  assert.deepEqual(clampFloatingPos(500, 999, 80, 44, 390, 844), { x: 298, y: 788 });

  const norm = toNormalizedPos({ x: 195, y: 422 }, 390, 844);
  assert.equal(norm.xRatio, 0.5);
  assert.equal(norm.yRatio, 0.5);
  assert.deepEqual(fromNormalizedPos(norm, 80, 44, 1440, 900), { x: 720, y: 450 });

  // Default fallback stays inside bottom-right above dock
  const def = fromNormalizedPos(null, 80, 44, 390, 844);
  assert.ok(def.x >= 12 && def.x <= 390 - 80 - 12);
  assert.ok(def.y >= 12 && def.y <= 844 - 44 - 12);
});

test('Floating ASH panel anchor flips below orb when orb is near top edge and stays inside viewport', () => {
  const below = computePanelAnchor({ x: 20, y: 20 }, 76, 44, 340, 440, 390, 844);
  assert.ok(below.y >= 20 + 44 + 12);
  assert.ok(below.x >= 12 && below.x <= 390 - 340 - 12);

  const above = computePanelAnchor({ x: 1280, y: 760 }, 76, 44, 340, 440, 1440, 900);
  assert.ok(above.y <= 760 - 440);
  assert.ok(above.x >= 12 && above.x <= 1440 - 340 - 12);
});

test('Watch Party main-call triggers and theme swatches are wired in HTML & Room shell', () => {
  const html = readFileSync('index.html', 'utf8');
  assert.match(html, /data-theme="obsidian-cyan"/);
  assert.match(html, /id="emptyWatchBtn"/);
  assert.match(html, /id="lobbyThemeSlot"/);

  const shell = readFileSync('src/ui/mobile-room-shell.ts', 'utf8');
  assert.match(shell, /'dockWatch'/);
  assert.match(shell, /has-mobile-share/);
  assert.match(shell, /MutationObserver/);
  assert.doesNotMatch(shell, /is-amber/);
});
