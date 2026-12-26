import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import {
  CAMERA_FILTERS,
  computeTargetDimensions,
  getFilterSpec,
  releaseFilterHandles,
  shouldMirrorCamera,
} from '../src/camera/filterEngine.ts';
import {
  FUNNY_VOICE_PRESETS,
  getFunnyVoicePreset,
} from '../src/audio/funnyVoicePresets.ts';
import {
  CHOKE_FADE_SEC,
  SfxChokeController,
  fadeAndStopSfxEntry,
} from '../src/audio/soundboard-choke.ts';

test('GPU camera filter catalog has off + 11 distinct filters (incl. Arctic Frost) with exactly 1 B&W filter', () => {
  const expectedIds = [
    'off',
    'noir-bw',
    'thermal',
    'vhs-90s',
    'dispo-film',
    'night-vision',
    'fisheye',
    'comic-ink',
    'cyber-glitch',
    'mirror-twin',
    'pixel-8bit',
    'arctic-frost',
  ];
  assert.deepEqual(
    CAMERA_FILTERS.map((f) => f.id),
    expectedIds
  );

  // Strictly one B&W filter (noir-bw)
  const bwFilters = CAMERA_FILTERS.filter((f) => f.isBlackAndWhite);
  assert.equal(bwFilters.length, 1);
  assert.equal(bwFilters[0].id, 'noir-bw');

  // Unique shader modes
  const modes = new Set(CAMERA_FILTERS.map((f) => f.shaderMode));
  assert.equal(modes.size, 12);
  assert.equal(getFilterSpec('off').shaderMode, 0);
  assert.equal(getFilterSpec('vhs-90s').overlay, 'vhs');
  assert.equal(getFilterSpec('night-vision').overlay, 'night-vision');
  assert.equal(getFilterSpec('arctic-frost').overlay, 'arctic-frost');
});

test('Camera mirroring and mobile resolution caps behave safely', () => {
  assert.equal(shouldMirrorCamera('user', false), true);
  assert.equal(shouldMirrorCamera('environment', false), false);
  assert.equal(shouldMirrorCamera('user', true), false);
  assert.equal(shouldMirrorCamera('environment', true), false);

  const landscape = computeTargetDimensions(1920, 1080, 1280, 720, 3);
  assert.ok(landscape.width <= 1280 && landscape.height <= 720);
  assert.equal(landscape.width % 2, 0);
  assert.equal(landscape.height % 2, 0);

  const portrait = computeTargetDimensions(1080, 1920, 1280, 720, 2);
  assert.ok(portrait.width <= 720 && portrait.height <= 1280);
});

test('releaseFilterHandles disposes all WebGL handles, timers, listeners, and tracks', () => {
  const calls = [];
  releaseFilterHandles({
    cancelFrame: () => calls.push('cancelFrame'),
    removeListeners: () => calls.push('removeListeners'),
    stopTracks: () => calls.push('stopTracks'),
    texture: 'tex',
    buffer: 'buf',
    program: 'prog',
    shaders: ['vs', 'fs'],
    loseContext: true,
    gl: {
      deleteTexture: (t) => calls.push(`deleteTexture:${t}`),
      deleteBuffer: (b) => calls.push(`deleteBuffer:${b}`),
      deleteProgram: (p) => calls.push(`deleteProgram:${p}`),
      deleteShader: (s) => calls.push(`deleteShader:${s}`),
      getExtension: (name) =>
        name === 'WEBGL_lose_context'
          ? { loseContext: () => calls.push('loseContext') }
          : null,
    },
  });

  assert.deepEqual(calls, [
    'cancelFrame',
    'removeListeners',
    'stopTracks',
    'deleteTexture:tex',
    'deleteBuffer:buf',
    'deleteProgram:prog',
    'deleteShader:vs',
    'deleteShader:fs',
    'loseContext',
  ]);
});

test('Funny Voice FX catalog defines 10 unique character voices with zero old presets', () => {
  const expectedIds = [
    'chipmunk',
    'grown-man',
    'pirate',
    'robot',
    'alien',
    'cave-giant',
    'walkie-talkie',
    'megaphone',
    'ghost',
    'arcade-8bit',
  ];
  assert.deepEqual(
    FUNNY_VOICE_PRESETS.map((p) => p.id),
    expectedIds
  );

  // Every preset uses a unique DSP mechanism
  const mechs = new Set(FUNNY_VOICE_PRESETS.map((p) => p.dspMechanism));
  assert.equal(mechs.size, 10);

  // Verify old presets are completely gone
  for (const oldId of ['clean', 'walkie', 'deep', 'echo', 'astroworld', 'after-hours', 'midnights', 'whisper', 'toronto', 'rage', 'velvet', 'ballad', 'desi-raw', 'lofi-phone']) {
    assert.equal(getFunnyVoicePreset(oldId), null);
  }

  // Spot-check key distinct DSP numbers
  assert.equal(getFunnyVoicePreset('chipmunk')?.pitchSemitones, 8);
  assert.equal(getFunnyVoicePreset('grown-man')?.pitchSemitones, -5);
  assert.equal(getFunnyVoicePreset('grown-man')?.reverbWet, 0);
  assert.equal(getFunnyVoicePreset('pirate')?.asymmetricDrive, true);
  assert.equal(getFunnyVoicePreset('robot')?.ringModHz, 75);
  assert.equal(getFunnyVoicePreset('robot')?.combDelayMs, 14);
  assert.equal(getFunnyVoicePreset('alien')?.phaserLfoHz, 6.5);
  assert.equal(getFunnyVoicePreset('cave-giant')?.pitchSemitones, -9);
  assert.equal(getFunnyVoicePreset('cave-giant')?.reverbSec, 3.8);
  assert.equal(getFunnyVoicePreset('walkie-talkie')?.squelchTone, true);
  assert.equal(getFunnyVoicePreset('megaphone')?.slapDelayMs, 120);
  assert.equal(getFunnyVoicePreset('ghost')?.tremoloHz, 3.2);
  assert.equal(getFunnyVoicePreset('ghost')?.reverbSec, 4.2);
  assert.equal(getFunnyVoicePreset('arcade-8bit')?.bitcrushBits, 4);
  assert.equal(getFunnyVoicePreset('arcade-8bit')?.bitcrushDownsample, 6);

  // Static CSP-safe AudioWorklet file exists
  const workletPath = new URL('../public/worklets/bitcrusher-processor.js', import.meta.url);
  assert.equal(existsSync(workletPath), true);
  const workletSrc = readFileSync(workletPath, 'utf8');
  assert.match(workletSrc, /registerProcessor\('bitcrusher-processor'/);
  assert.doesNotMatch(workletSrc, /blob:|data:/);
});

test('Soundboard SfxChokeController enforces strict single-voice playback and discards stale async loads', async () => {
  let stopCalls = 0;
  const uiStates = [];
  const choke = new SfxChokeController({
    onStopActive: () => {
      stopCalls++;
    },
    onStateChange: (id) => uiStates.push(id),
  });

  // Trigger Sound A (slow async fetch)
  const tokenA = choke.beginPlay('sound-a');
  assert.equal(stopCalls, 1);
  assert.equal(choke.activeMemeId, 'sound-a');

  // While A is still fetching, trigger Sound B
  const tokenB = choke.beginPlay('sound-b');
  assert.equal(stopCalls, 2);
  assert.equal(tokenB > tokenA, true);
  assert.equal(choke.activeMemeId, 'sound-b');

  // Sound A resolves late -> MUST be discarded and MUST NOT clear B
  assert.equal(choke.isCurrent(tokenA), false);
  assert.equal(choke.finishPlay(tokenA), false);
  assert.equal(choke.cancelIfCurrent(tokenA), false);
  assert.equal(choke.activeMemeId, 'sound-b');

  // Re-trigger exact same Sound B cleanly from 0:00
  const tokenB2 = choke.beginPlay('sound-b');
  assert.equal(stopCalls, 3);
  assert.equal(choke.isCurrent(tokenB), false);
  assert.equal(choke.finishPlay(tokenB), false);
  assert.equal(choke.activeMemeId, 'sound-b');

  // Natural completion of latest token clears activeMemeId
  assert.equal(choke.finishPlay(tokenB2), true);
  assert.equal(choke.activeMemeId, null);

  // Stop All invalidates any pending token
  const tokenC = choke.beginPlay('sound-c');
  choke.stopAll();
  assert.equal(choke.isCurrent(tokenC), false);
  assert.equal(choke.activeMemeId, null);
  assert.equal(uiStates.at(-1), null);
});

test('fadeAndStopSfxEntry performs click-free 12ms linear ramp down before stop and disconnect', () => {
  const events = [];
  const entry = {
    gain: {
      value: 0.85,
      cancelScheduledValues: (t) => events.push(['cancel', t]),
      setValueAtTime: (v, t) => events.push(['set', v, t]),
      linearRampToValueAtTime: (v, t) => events.push(['ramp', v, Number(t.toFixed(4))]),
    },
    source: {
      onended: () => {},
      stop: (when) => events.push(['stop', Number(when.toFixed(4))]),
      disconnect: () => events.push(['disconnectSrc']),
    },
    disconnectGain: () => events.push(['disconnectGain']),
  };

  assert.equal(CHOKE_FADE_SEC, 0.012);
  fadeAndStopSfxEntry(entry, 1.0);
  assert.equal(entry.source.onended, null);
  assert.deepEqual(events, [
    ['cancel', 1.0],
    ['set', 0.85, 1.0],
    ['ramp', 0.0001, 1.012],
    ['stop', 1.016],
    ['disconnectSrc'],
    ['disconnectGain'],
  ]);
});
