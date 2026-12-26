import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('Audio sheet splits Soundboard and Voice FX with dedicated scrollable panes and STOP SFX', () => {
  const shell = readFileSync('src/ui/mobile-room-shell.ts', 'utf8');
  assert.match(shell, /id = 'audioSegSoundboard'/);
  assert.match(shell, /id = 'audioSegVoiceFx'/);
  assert.match(shell, /id = 'audioPaneSoundboard'/);
  assert.match(shell, /id = 'audioPaneVoiceFx'/);
  assert.match(shell, /'STOP SFX'/);
  assert.match(shell, /OFF \(Raw Mic\)/);
  assert.match(shell, /Headphones Monitor:/);
  assert.match(shell, /Record 10s Test/);
  assert.match(shell, /dataset\.sheetOpen/);
  assert.doesNotMatch(shell, /trayFxStrip/);

  const css = readFileSync('src/styles/carbon-hardware.css', 'utf8');
  assert.match(css, /max-height:\s*74dvh/);
  assert.match(css, /body\[data-sheet-open='true'\]\s+#ashFab\.ash-fab/);
  assert.match(css, /\.dst-fx-grid\s*\{[^}]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
});

test('Video tiles use clean non-overlapping overlays and FaceTime Hero + PiP layout', () => {
  const room = readFileSync('src/ui/room.ts', 'utf8');
  assert.match(room, /tile-name-pill/);
  assert.match(room, /tile-muted-ico/);
  assert.match(room, /tile-corner-actions/);
  assert.match(room, /tile-pip/);
  assert.match(room, /tile-hero/);
  assert.match(room, /setNetworkStats/);
  assert.doesNotMatch(room, /connection-badge/);
  assert.doesNotMatch(room, /'Mic on'/);
  assert.doesNotMatch(room, /· you/);

  const css = readFileSync('src/styles/carbon-hardware.css', 'utf8');
  assert.match(css, /width:\s*108px\s*!important;\s*height:\s*152px\s*!important;/);
  assert.match(css, /#stage\.has-watch-open #grid\.video-grid/);
  assert.match(css, /padding-bottom:\s*36px/);
  assert.match(css, /width:\s*32px\s*!important;\s*height:\s*32px\s*!important;/);
});

test('ASH assistant loads synchronously without dynamic import failure path on mobile', () => {
  const main = readFileSync('src/main.ts', 'utf8');
  assert.match(main, /import \{ AshController \} from '\.\/ui\/ash'/);
  assert.doesNotMatch(main, /import\('\.\/ui\/ash'\)/);
  assert.doesNotMatch(main, /Could not open ASH assistant\./);

  const css = readFileSync('src/styles/carbon-hardware.css', 'utf8');
  assert.match(css, /width:\s*calc\(100vw - 24px\)\s*!important/);
  assert.match(css, /max-height:\s*60dvh\s*!important/);
});
