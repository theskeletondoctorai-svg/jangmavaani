import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  acquireResilientCameraStream,
  acquireResilientMicStream,
  formatMediaErrorAccurate,
} from '../src/net/media-acquire.ts';

function fakeStream(label = 'cam') {
  return {
    id: label,
    getTracks: () => [{ kind: 'video', stop() {} }],
    getVideoTracks: () => [{ kind: 'video', stop() {} }],
    getAudioTracks: () => [{ kind: 'audio', stop() {} }],
  };
}

function makeErr(name, message = '') {
  const err = new Error(message || name);
  err.name = name;
  return err;
}

test('Stale camera preference resets when a desktop browser selects a different actual device', async () => {
  const calls = [];
  let resetCalled = 0;
  const result = await acquireResilientCameraStream({
    preferredDeviceId: 'stale-usb-cam-999',
    idealWidth: 1280,
    idealHeight: 720,
    idealFps: 24,
    facing: 'user',
    isMobileHint: false,
    onResetDevice: () => {
      resetCalled++;
    },
    mediaDevices: {
      enumerateDevices: () => assert.fail('capture must not wait on enumeration'),
      getUserMedia: async (c) => {
        calls.push(c);
        return { getTracks: () => [{ getSettings: () => ({ deviceId: 'facetime-hd-1' }) }] };
      },
    },
  });

  assert.equal(resetCalled, 1);
  assert.equal(result.resetToDefault, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].video.deviceId, { ideal: 'stale-usb-cam-999' });
  assert.equal(calls[0].video.facingMode, undefined);
});

test('Stale cameraDeviceId throwing NotFoundError or OverconstrainedError clears device and falls back to 640x360 then bare { video: true }', async () => {
  for (const firstErr of ['NotFoundError', 'OverconstrainedError']) {
    const calls = [];
    let resetCalled = 0;
    const result = await acquireResilientCameraStream({
      preferredDeviceId: 'ghost-cam',
      idealWidth: 1280,
      idealHeight: 720,
      idealFps: 24,
      facing: 'user',
      isMobileHint: false,
      onResetDevice: () => {
        resetCalled++;
      },
      mediaDevices: {
        // Pre-permission placeholder IDs (empty string)
        enumerateDevices: async () => [{ kind: 'videoinput', deviceId: '', label: '' }],
        getUserMedia: async (c) => {
          calls.push(c);
          if (calls.length === 1) throw makeErr(firstErr);
          if (calls.length === 2) throw makeErr('OverconstrainedError');
          return fakeStream('bare-ok');
        },
      },
    });

    assert.equal(resetCalled, 1);
    assert.equal(result.resetToDefault, true);
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[0].video.deviceId, { ideal: 'ghost-cam' });
    assert.deepEqual(calls[1].video, { width: { ideal: 640 }, height: { ideal: 360 } });
    assert.equal(calls[2].video, true);
  }
});

test('Microphone acquisition clears stale micDeviceId and retries { audio: true } on NotFoundError / OverconstrainedError', async () => {
  const calls = [];
  let resetCalled = 0;
  const result = await acquireResilientMicStream({
    preferredDeviceId: 'old-bt-mic',
    onResetDevice: () => {
      resetCalled++;
    },
    mediaDevices: {
      enumerateDevices: async () => [{ kind: 'audioinput', deviceId: '', label: '' }],
      getUserMedia: async (c) => {
        calls.push(c);
        if (calls.length === 1) throw makeErr('OverconstrainedError');
        return fakeStream('mic-ok');
      },
    },
  });

  assert.equal(resetCalled, 1);
  assert.equal(result.resetToDefault, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].audio, true);
});

test('NotAllowedError and NotReadableError stop retrying immediately and produce accurate actionable messages', async () => {
  for (const [name, expected] of [
    ['NotAllowedError', 'Camera permission blocked — allow access in your browser/OS settings.'],
    ['NotReadableError', 'Camera is in use by another app or tab.'],
  ]) {
    let attempts = 0;
    await assert.rejects(
      acquireResilientCameraStream({
        preferredDeviceId: 'cam-1',
        idealWidth: 640,
        idealHeight: 360,
        idealFps: 20,
        facing: 'user',
        isMobileHint: false,
        mediaDevices: {
          getUserMedia: async () => {
            attempts++;
            throw makeErr(name);
          },
        },
      }),
      (err) => err.name === name
    );
    assert.equal(attempts, 1);
    assert.equal(formatMediaErrorAccurate(makeErr(name), 'Camera', 1), expected);
    assert.doesNotMatch(expected, /Camera not found/i);
  }

  assert.match(
    formatMediaErrorAccurate(makeErr('NotFoundError'), 'Camera', 0),
    /No camera detected/
  );
  assert.match(
    formatMediaErrorAccurate(makeErr('OverconstrainedError'), 'Camera', 1),
    /Reset to System default/
  );
});

test('Literal "default" and "communications" deviceId values are never passed to getUserMedia', async () => {
  for (const pseudoId of ['default', 'communications']) {
    const camCalls = [];
    await acquireResilientCameraStream({
      preferredDeviceId: pseudoId,
      idealWidth: 1280,
      idealHeight: 720,
      idealFps: 24,
      facing: 'user',
      isMobileHint: false,
      mediaDevices: {
        enumerateDevices: async () => [
          { kind: 'videoinput', deviceId: 'cam-real-1', label: 'Built-in Camera' },
        ],
        getUserMedia: async (c) => {
          camCalls.push(c);
          return fakeStream('cam-ok');
        },
      },
    });
    assert.equal(camCalls.length, 1);
    assert.equal(camCalls[0].video.deviceId, undefined);

    const micCalls = [];
    await acquireResilientMicStream({
      preferredDeviceId: pseudoId,
      mediaDevices: {
        getUserMedia: async (c) => {
          micCalls.push(c);
          return fakeStream('mic-ok');
        },
      },
    });
    assert.equal(micCalls.length, 1);
    assert.equal(micCalls[0].audio.deviceId, undefined);
  }
  const rtcSrc = readFileSync('src/net/rtc.ts', 'utf8');
  assert.match(rtcSrc, /devId !== 'default' && devId !== 'communications'/);
});

test('Solo empty stage uses vertical flex stack with 20px gap instead of overlapping absolute invite card', () => {
  const css = readFileSync('src/styles/carbon-hardware.css', 'utf8');
  assert.match(css, /flex-direction:\s*column\s*!important;/);
  assert.match(css, /gap:\s*20px\s*!important;/);
  assert.match(css, /body\.in-room #roomEmpty\s*\{[^}]*position:\s*static\s*!important;/);

  const room = readFileSync('src/ui/room.ts', 'utf8');
  assert.match(room, /Reset to System default/);
  assert.match(room, /Dismiss notice/);

  const lobby = readFileSync('src/ui/lobby.ts', 'utf8');
  assert.match(lobby, /devicechange/);
});
