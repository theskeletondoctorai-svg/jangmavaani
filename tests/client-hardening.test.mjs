import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { replaceGlobal, RoomRtcEngine } from './local-runtime.mjs';
import { buildSignalingWsUrl } from '../src/net/api.ts';
import { acquireResilientCameraStream, acquireResilientMicStream } from '../src/net/media-acquire.ts';
import { ContourBackdropController } from '../src/ui/contour-backdrop.ts';
import { HolidaySnowController } from '../src/ui/holiday-snow.ts';
import { PacketBudget, ownsActivity } from '../src/net/packet-guards.ts';

function engine() {
  return new RoomRtcEngine(new Proxy({}, { get: () => () => {} }));
}

test('signaling preserves page host and port, escaping the guest name across deployments', async t => {
  const { default: config } = await import('../vite.config.ts');
  for (const key of ['server','preview']) {
    const route = config({ mode: 'development' })[key].proxy['/api'];
    assert.equal(route.ws, true);
    assert.equal(route.target, process.env.JV_WORKER_ORIGIN || 'http://127.0.0.1:8787');
    assert.ok(!route.changeOrigin);
  }
  const tab = { sessionStorage: { getItem: () => 'c_guest_tab' } };
  replaceGlobal(t, 'window', tab);
  for (const origin of ['http://localhost:5173', 'http://[::1]:8787', 'https://preview.example:4443',
      'https://jangamavaani.theskeletondoctorai.workers.dev', 'https://example.com']) {
    tab.location = new URL(origin);
    const url = new URL(buildSignalingWsUrl('0404', 'A & B? #+'));
    assert.equal(url.origin, origin.replace(/^http/, 'ws'));
    assert.equal(url.pathname, '/api/rooms/0404/ws');
    assert.equal(url.searchParams.get('name'), 'A & B? #+');
    assert.equal(url.searchParams.get('clientId'), 'c_guest_tab');
  }
});

test('media acquisition starts synchronously even if device enumeration never resolves', async () => {
  const calls = [];
  const mediaDevices = {
    enumerateDevices: () => new Promise(() => {}),
    getUserMedia: async c => { calls.push(c); return { getTracks: () => [] }; },
  };
  const opts = { mediaDevices, preferredDeviceId: ' default ', idealWidth: 640, idealHeight: 360, idealFps: 24 };
  const camera = acquireResilientCameraStream(opts);
  const mic = acquireResilientMicStream(opts);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].video.deviceId, undefined);
  assert.equal(calls[1].audio.deviceId, undefined);
  await Promise.all([camera, mic]);
});

test('lens switch and restore filter sentinel IDs and do not preflight permissions', async t => {
  const rtc = engine();
  const attempts = [];
  const camera = { getSettings: () => ({ deviceId: 'front' }), stop() {} };
  const mediaDevices = {
    getUserMedia: async ({ video }) => {
      attempts.push(video);
      if (attempts.length < 4) throw new DOMException('missing', 'NotFoundError');
      return { getVideoTracks: () => [camera] };
    },
    enumerateDevices: async () => ['default', 'communications', 'front', 'rear'].map(deviceId => ({ kind: 'videoinput', deviceId })),
  };
  replaceGlobal(t, 'navigator', { mediaDevices });
  await rtc.refreshVideoInputs();
  rtc.camTrack = camera;
  rtc.camDevice = 'default';
  mediaDevices.enumerateDevices = () => new Promise(() => {});
  const flip = rtc.flipCamera();
  assert.deepEqual(attempts[0], { facingMode: { exact: 'environment' } });
  await flip;
  assert.deepEqual(attempts[2], { deviceId: { ideal: 'rear' } });
  assert.deepEqual(attempts[3], { facingMode: { ideal: 'user' } });
  assert.equal(rtc.camOn, true);
});

test('WebKit interrupted and suspended contexts resume immediately on activation', t => {
  let resumes = 0;
  class Context {
    state = 'interrupted';
    async resume() { resumes++; }
  }
  replaceGlobal(t, 'window', { webkitAudioContext: Context });
  const rtc = engine();
  rtc.resumeAudioContext();
  assert.equal(resumes, 1);
  rtc.audioCtx.state = 'suspended';
  rtc.resumeAudioContext();
  rtc.audioCtx.state = 'running';
  rtc.resumeAudioContext();
  assert.equal(resumes, 2);
  const lobby = readFileSync('src/ui/lobby.ts', 'utf8');
  assert.match(lobby, /resumeAudioContext\(\);[^\n]*\n[^\n]*\n[^\n]*await createFourDigitRoom/);
  assert.match(lobby, /resumeAudioContext\(\);[^\n]*\n[^\n]*\n[^\n]*await verifyFourDigitRoom/);
});

test('queued signals cannot recreate peers after abrupt disconnect, and glare has complementary roles', async () => {
  for (const [mine, theirs, ignored] of [['p2','p1', true], ['p1','p2',false]]) {
    const rtc = engine();
    rtc.myPeerId = mine;
    const member = rtc.ensureMember(theirs, 1, 'Peer');
    let applied = 0;
    member.pc = {
      signalingState: 'have-local-offer', close() {},
      async setRemoteDescription() { applied++; }, async setLocalDescription() {},
    };
    const payload = { description: { type: 'offer', sdp: 'fixture' } };
    await rtc.handleSignal(member, payload);
    assert.equal(member.ignoreOffer, ignored);
    assert.equal(applied, ignored ? 0 : 1);
    const pending = rtc.handleSignal(member, payload);
    rtc.removeMember(theirs, true);
    await pending;
    assert.equal(applied, ignored ? 0 : 1);
    assert.equal(member.pc, null);
  }
});

test('late relay credentials reach a checking peer once and a STUN fallback can retry', async t => {
  const rtc = engine();
  let calls = 0;
  const turn = { urls: 'turn:relay.example', username: 'u', credential: 'c' };
  replaceGlobal(t, 'fetch', async () => {
    calls++;
    if (calls === 1) return new Response(null, { status: 429 });
    return Response.json({ iceServers: [turn] });
  });
  await rtc.refreshIceIfNeeded(true);
  assert.ok(rtc.nextIceRetry > Date.now());
  const member = rtc.ensureMember('p1', 1, 'Peer');
  let restarts = 0;
  let configured;
  member.ready = true; // ontrack arrived before a candidate pair was selected
  const connected = rtc.ensureMember('p2', 2, 'Connected');
  connected.pc = { iceConnectionState: 'connected', signalingState: 'stable', setConfiguration() {}, restartIce() { restarts++; } };
  member.pc = { iceConnectionState: 'checking', signalingState: 'stable', setConfiguration(c) { configured = c; }, restartIce() { restarts++; } };
  await Promise.all([rtc.refreshIceIfNeeded(true), rtc.refreshIceIfNeeded(true)]);
  assert.equal(calls, 2);
  assert.deepEqual(configured.iceServers, [turn]);
  assert.equal(restarts, 1);
  assert.equal(rtc.nextIceRetry, 0);
});

test('data channel event limits expire and poll IDs must belong to their sender', () => {
  const rate = new PacketBudget();
  assert.ok(rate.allow('watch', 1, 1000, 0));
  assert.ok(!rate.allow('watch', 1, 1000, 999));
  assert.ok(rate.allow('watch', 1, 1000, 1000));
  assert.ok(ownsActivity('p1-1.vote', 'p1-1'));
  assert.ok(!ownsActivity('p1-1.vote', 'p1-2'));
  assert.ok(!ownsActivity('p1-1.' + 'a'.repeat(70), 'p1-1'));
});

test('contours and snow cancel, stay paused across overlapping states and restart exactly once', t => {
  const frames = new Map();
  let id = 0;
  const mq = Object.assign(new EventTarget(), { matches: false });
  class Canvas {
    dataset = {};
    classList = { toggle() {} };
    setAttribute() {}
    getContext() { return new Proxy({}, { get: () => () => {} }); }
    remove() {}
  }
  const attach = c => { c.parentElement = document.body; };
  replaceGlobal(t, 'HTMLCanvasElement', Canvas);
  replaceGlobal(t, 'document', Object.assign(new EventTarget(), {
    hidden: false, body: { prepend: attach, appendChild: attach },
    getElementById() {}, createElement: () => new Canvas(),
  }));
  replaceGlobal(t, 'window', Object.assign(new EventTarget(), {
    matchMedia: () => mq, innerWidth: 900, innerHeight: 560,
    requestAnimationFrame(fn) { frames.set(++id, fn); return id; },
    cancelAnimationFrame(n) { frames.delete(n); },
  }));
  const controllers = [new ContourBackdropController(), new HolidaySnowController()];
  assert.equal(frames.size, 2);
  const pause = value => controllers.forEach(c => c.setPaused(value));
  const hidden = value => { document.hidden = value; document.dispatchEvent(new Event('visibilitychange')); };
  const reduce = value => { mq.matches = value; mq.dispatchEvent(new Event('change')); };
  pause(true);
  assert.equal(frames.size, 0);
  hidden(true);
  pause(false);
  assert.equal(frames.size, 0);
  reduce(true);
  hidden(false);
  assert.equal(frames.size, 0);
  reduce(false);
  pause(false);
  assert.equal(frames.size, 2);
  controllers.forEach(c => c.dispose());
  assert.equal(frames.size, 0);
});
