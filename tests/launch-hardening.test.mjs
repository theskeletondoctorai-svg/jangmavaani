import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  ROOM_TICKET_TTL_MS,
  signRoomTicket,
  verifyRoomTicket,
} from '../worker/room-ticket.ts';
import { FALLBACK_STUN, fetchIceConfig } from '../src/net/api.ts';

test('Signed room ticket round-trips, expires after 5 minutes, and rejects tampering or wrong room code', async () => {
  const secret = 'test-secret-0123456789abcdef0123456789abcdef';
  assert.equal(ROOM_TICKET_TTL_MS, 5 * 60_000);

  const now = 1_700_000_000_000;
  const { ticket, expiresAt } = await signRoomTicket(secret, '4821', now);
  assert.equal(expiresAt, now + ROOM_TICKET_TTL_MS);

  const ok = await verifyRoomTicket(secret, ticket, '4821', now + 1000);
  assert.deepEqual(ok, { ok: true, code: '4821', exp: expiresAt });

  // Wrong room code rejected
  const wrongCode = await verifyRoomTicket(secret, ticket, '9999', now + 1000);
  assert.equal(wrongCode.ok, false);
  assert.equal(wrongCode.reason, 'code_mismatch');

  // Expired ticket rejected
  const expired = await verifyRoomTicket(secret, ticket, '4821', expiresAt + 1);
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, 'expired');

  // Tampered signature rejected
  const tampered = ticket.slice(0, -2) + (ticket.endsWith('aa') ? 'bb' : 'aa');
  const badSig = await verifyRoomTicket(secret, tampered, '4821', now + 1000);
  assert.equal(badSig.ok, false);
  assert.equal(badSig.reason, 'bad_sig');

  // Missing / malformed rejected
  assert.equal((await verifyRoomTicket(secret, null)).ok, false);
  assert.equal((await verifyRoomTicket(secret, 'not-a-ticket')).ok, false);
});

test('RoomSessionDO enables ping/pong auto-response, removes registry writes on ping, persists hibernation state, and preserves peerId on reconnect', () => {
  const doSrc = readFileSync('worker/room-do.ts', 'utf8');

  // 1. WebSocket auto-response + zero syncRegistry on ping
  assert.match(doSrc, /setWebSocketAutoResponse\s*\(\s*new WebSocketRequestResponsePair\('ping',\s*'pong'\)/);
  const pingBlock = doSrc.match(/if \(data\.type === 'ping'\) \{[\s\S]*?\n    \}/);
  assert.ok(pingBlock, 'Missing JSON ping handler');
  assert.doesNotMatch(pingBlock[0], /syncRegistry/);

  // 2. Hibernation state rehydration in blockConcurrencyWhile + persistence keys
  const requiredKeys = [
    'thermalWall',
    'impostorState',
    'drawGuessState',
    'usedTriviaIds',
    'usedImpostorIds',
    'usedDrawWordIds',
    'bassMode',
    'activePoll',
  ];
  const ctorBlock = doSrc.slice(doSrc.indexOf('blockConcurrencyWhile'), doSrc.indexOf('private thermalWall'));
  for (const k of requiredKeys) {
    assert.ok(ctorBlock.includes(`'${k}'`), `blockConcurrencyWhile missing rehydration for ${k}`);
    assert.match(doSrc, new RegExp(`storage\\.put\\('${k}'`), `Missing storage.put for ${k}`);
  }
  assert.match(doSrc, /activePoll:\s*this\.activePoll/);

  // 3. Same-clientId reconnect preserves peerId & slot without peer-left or vacating chess seat
  assert.match(doSrc, /private reconnectExistingClient\(/);
  assert.match(doSrc, /type:\s*'peer-reconnected'/);
  const reconnectFn = doSrc
    .slice(doSrc.indexOf('private reconnectExistingClient'), doSrc.indexOf('private async syncRegistry'))
    .replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(reconnectFn, /peer-left/);
  assert.doesNotMatch(reconnectFn, /vacateChessSeat/);
  assert.match(doSrc, /if \(!reused\)\s*\{\s*await this\.syncRegistry/);

  // 4. Slow periodic alarm refreshes registry when peers remain
  const alarmFn = doSrc.slice(doSrc.indexOf('async alarm()'));
  assert.match(alarmFn, /SYNC_ALARM_INTERVAL_MS/);
  assert.match(alarmFn, /await this\.syncRegistry\(lead\.code,\s*lead\.token,\s*active\.length\)/);
  // 5. Rebuild signal accepted with epoch
  assert.match(doSrc, /signal\.type === 'rebuild'/);
});

test('Worker enforces signed tickets on /api/ice-servers & /ws, neutralizes /?code=, counts all /join, and hardens /api/ash + myinstants', () => {
  const src = readFileSync('worker/index.ts', 'utf8');

  // Signed ticket verification on ICE & WS
  assert.match(src, /url\.pathname === '\/api\/ice-servers'[\s\S]{0,650}verifyRoomTicket\(secret,\s*rawTicket\)[\s\S]{0,180}status:\s*401/);
  assert.match(src, /const wsMatch = url\.pathname\.match[\s\S]{0,650}verifyRoomTicket\(secret,\s*rawTicket,\s*code\)[\s\S]{0,220}status:\s*401/);

  // Signed tickets returned from both create and join
  assert.match(src, /signRoomTicket\(secret,\s*allocated\.code\)/);
  assert.match(src, /signRoomTicket\(secret,\s*room\.code\)/);

  // ALL /join attempts counted against per-IP rate limit
  assert.match(src, /join-all:\$\{ip\}[\s\S]{0,200}\/consume\?limit=15/);

  // Anti-enumeration on GET /?code=XXXX
  assert.doesNotMatch(src, /registry\/status/);
  assert.doesNotMatch(src, /is live · Jangamavaani/);
  assert.match(src, /Join Room #\$\{rawCode\} · Jangamavaani/);

  // /api/ash lowered to 1500 chars + daily global cap + myinstants rate limit
  assert.match(src, /slice\(0,\s*1500\)/);
  const ash = readFileSync('worker/ash.ts', 'utf8');
  assert.match(src, /await dailyBudget\(env\)/);
  assert.match(ash, /ash-global-daily/);
  assert.match(ash, /\/daily\?limit=1500/);
  assert.match(src, /url\.pathname\.startsWith\('\/api\/myinstants\/'\)[\s\S]{0,300}\/consume\?limit=40/);
});

test('Client hardening: non-destructive People list, safe SW activation, 25s ping, epoch rebuilds, wake lock, and hidden-tab filter fallback', () => {
  const roomSrc = readFileSync('src/ui/room.ts', 'utf8');
  assert.doesNotMatch(roomSrc, /this\.peopleList\.replaceChildren\(\)/);
  assert.match(roomSrc, /row\.dataset\.peerId = id/);
  assert.match(roomSrc, /document\.activeElement !== range/);

  const swSrc = readFileSync('public/sw.js', 'utf8');
  const installBlock = swSrc
    .slice(swSrc.indexOf("'install'"), swSrc.indexOf("'activate'"))
    .replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(installBlock, /skipWaiting\(\)/);
  assert.match(swSrc, /event\.data\?\.type === 'ACTIVATE'/);

  const mainSrc = readFileSync('src/main.ts', 'utf8');
  assert.match(mainSrc, /!rtc\.joined && !rtc\.joining && reg\.waiting/);
  assert.match(mainSrc, /postMessage\(\{ type: 'ACTIVATE' \}\)/);

  const rtcSrc = readFileSync('src/net/rtc.ts', 'utf8');
  assert.match(rtcSrc, /this\.ws\.send\('ping'\)/);
  assert.match(rtcSrc, /25_000/);
  assert.match(rtcSrc, /if \(changed\) this\.cb\.onMembersChange\(\)/);
  assert.match(rtcSrc, /msg\.type === 'peer-reconnected'/);
  assert.match(rtcSrc, /type:\s*'rebuild',\s*epoch:\s*nextEpoch/);
  assert.match(rtcSrc, /incomingEpoch < currentEpoch/);
  assert.match(rtcSrc, /wakeLock\.request\('screen'\)/);
  assert.match(rtcSrc, /pageshow/);

  const filterSrc = readFileSync('src/camera/filterEngine.ts', 'utf8');
  assert.match(filterSrc, /onVisibilityFallback\?\.\(true\)/);
  assert.match(filterSrc, /onVisibilityFallback\?\.\(false\)/);
  const boothSrc = readFileSync('src/ui/thermal-booth.ts', 'utf8');
  assert.match(boothSrc, /setVisibilityFallback/);
  assert.match(boothSrc, /setCustomVideoTrack\(rawTrack\)/);
});

test('Room ticket expiry marks fetchIceConfig 401 unauthorized and renews before reconnect or ICE fallback', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  // 1. 401 sets unauthorized: true with FALLBACK_STUN
  globalThis.fetch = async () => new Response('unauthorized', { status: 401 });
  const unauth = await fetchIceConfig('expired-ticket');
  assert.equal(unauth.unauthorized, true);
  assert.equal(unauth.expiresAtMs, null);
  assert.deepEqual(unauth.iceServers, FALLBACK_STUN);

  // 2. Non-401 failure (429) and 200 success do NOT set unauthorized
  globalThis.fetch = async () => new Response('cooldown', { status: 429 });
  const rateLimited = await fetchIceConfig('valid-ticket');
  assert.equal(rateLimited.unauthorized, undefined);
  assert.deepEqual(rateLimited.iceServers, FALLBACK_STUN);

  globalThis.fetch = async () =>
    Response.json({
      iceServers: [{ urls: 'turns:relay.example:443', username: 'u', credential: 'c' }],
      expiresAt: Date.now() + 3_600_000,
    });
  const ok = await fetchIceConfig('fresh-ticket');
  assert.equal(ok.unauthorized, undefined);
  assert.equal(ok.iceServers[0].urls, 'turns:relay.example:443');

  // 3. scheduleReconnect, onOnline, and refreshIceIfNeeded all renew roomTicket before reconnecting / retrying ICE
  const rtcSrc = readFileSync('src/net/rtc.ts', 'utf8');
  const scheduleBlock = rtcSrc.slice(rtcSrc.indexOf('private scheduleReconnect'), rtcSrc.indexOf('onOnline(): void'));
  assert.match(scheduleBlock, /await this\.renewRoomTicket\(\)\.catch\(\(\) => ''\)[\s\S]{0,160}this\.openSignalingSocket\(gen\)/);

  const onlineBlock = rtcSrc.slice(rtcSrc.indexOf('onOnline(): void'), rtcSrc.indexOf('onOffline(): void'));
  assert.match(onlineBlock, /await this\.renewRoomTicket\(\)\.catch\(\(\) => ''\)[\s\S]{0,160}this\.openSignalingSocket\(gen\)/);

  const iceBlock = rtcSrc.slice(rtcSrc.indexOf('private async refreshIceIfNeeded'), rtcSrc.indexOf('private applyIceConfig'));
  assert.match(iceBlock, /cfg\.unauthorized && this\.joined && gen === this\.generation/);
  assert.match(iceBlock, /const fresh = await this\.renewRoomTicket\(\)\.catch\(\(\) => ''\)/);
  assert.match(iceBlock, /return fetchIceConfig\(fresh\)/);
});
