import test from 'node:test';
import assert from 'node:assert/strict';
import { localWorker, replaceGlobal, useSockets } from './local-runtime.mjs';
import { resolveIceServersWithMeta } from '../worker/ice-servers.ts';
import { signRoomTicket } from '../worker/room-ticket.ts';

test('in-process room smoke runs the local script against the Worker and real DO classes', async t => {
  useSockets(t);
  const { request } = localWorker(t);
  replaceGlobal(t, 'fetch', request);
  replaceGlobal(t, 'WebSocket', class extends EventTarget {
    constructor(url) {
      super();
      this.ready = request(url.replace(/^ws:/, 'http:'), { headers: { Upgrade: 'websocket' } })
        .then(({ webSocket }) => {
          const receive = data => this.dispatchEvent(new MessageEvent('message', { data }));
          for (const packet of webSocket.messages) receive(JSON.stringify(packet));
          webSocket.onmessage = receive;
          return webSocket.server;
        });
    }
    send(data) { return this.ready.then(ws => ws.session.webSocketMessage(ws, data)); }
    close() { return this.ready.then(ws => ws.session.webSocketClose(ws)); }
  });
  await import('./local-room-smoke.mjs');
});

test('Worker caches only 200 fingerprinted assets and preserves upstream HTTP errors', async t => {
  const { env, request } = localWorker(t);
  for (const [path, status, type, expected] of [
    ['/assets/main-ABcd1234.js', 200, 'text/javascript', true],
    ['/assets/main-ABcd1234.css', 200, 'text/css', true],
    ['/assets/ui-latin-ABcd1234.woff2', 200, 'font/woff2', true],
    ['/assets/main-ABcd1234.js', 404, 'text/html', false],
    ['/assets/main-ABcd1234.js', 503, 'text/plain', false],
    ['/assets/main-ABcd1234.js', 304, 'text/javascript', false],
    ['/assets/main-ABcd1234.js', 206, 'text/javascript', false],
    ['/assets/main-ABcd1234.js', 200, 'text/html', false],
    ['/assets/manifest.js', 200, 'text/javascript', false],
    ['/assets/sw.js', 200, 'text/javascript', false],
    ['/', 200, 'text/html', false], ['/index.html', 200, 'text/html', false],
    ['/sw.js', 200, 'application/javascript', false],
  ]) {
    env.ASSETS = { fetch: () => new Response(null, { status, headers: {
      'Content-Type': type, 'Cache-Control': 'public, immutable',
    } }) };
    const res = await request(path);
    assert.equal(res.status, type === 'text/html' && status === 200 && path.startsWith('/assets/') ? 503 : status);
    const policy = res.headers.get('cache-control');
    if (expected) assert.equal(policy, 'public, max-age=31536000, immutable');
    else assert.match(policy, /^no-store/, path);
    const csp = res.headers.get('Content-Security-Policy');
    assert.match(csp, /wss:\/\/studio\.example/);
    assert.doesNotMatch(csp, /localhost|127\.0\.0\.1|unsafe-eval/);
  }
});

test('ICE aliases share a per-IP budget and reject foreign requests before provider calls', async t => {
  const { env, request } = localWorker(t);
  env.TURNIX_API_TOKEN = 'test-only';
  env.ROOM_TICKET_SECRET = 'test-ticket-secret-0123456789abcdef';
  let calls = 0;
  replaceGlobal(t, 'fetch', async () => {
    calls++;
    return Response.json({ iceServers: [{ urls: 'turns:relay.example:443', username: 'u', credential: 'c' }] });
  });
  for (const headers of [{ Origin: 'http://localhost:5173' }, { Origin: 'null' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    assert.equal((await request('/api/ice-servers', { headers })).status, 403);
  }
  assert.equal((await request('/api/ice-servers')).status, 401);
  assert.equal((await request('/api/ice')).status, 401);
  assert.equal(calls, 0);
  const { ticket } = await signRoomTicket(env.ROOM_TICKET_SECRET, '4821');
  for (let i = 0; i < 20; i++) {
    const res = await request(i % 2 ? '/api/ice' : '/api/ice-servers', {
      headers: { 'X-Forwarded-For': String(i), 'X-Room-Ticket': ticket },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(await res.text(), /test-only/);
  }
  const denied = await request('/api/ice', { headers: { 'X-Room-Ticket': ticket } });
  assert.equal(denied.status, 429);
  assert.ok(Number(denied.headers.get('retry-after')) > 0);
  assert.equal(calls, 20);
  assert.equal(
    (await request('/api/ice', { headers: { 'CF-Connecting-IP': '192.0.2.1', 'X-Room-Ticket': ticket } })).status,
    200
  );
});

test('STUN-only and unusable relay replies fall through to Metered without returning permanent credentials', async () => {
  const env = { TURNIX_API_TOKEN: 'fixture', METERED_APP_NAME: 'demo', METERED_API_KEY: 'fixture' };
  const result = await resolveIceServersWithMeta(env, {}, async url => Response.json(
    url.includes('turnix.io') ? { iceServers: [{ urls: 'stun:a' }, { urls: 'turns:b' }, { urls: 'turn:c:99999', username: 'u', credential: 'c' }] }
      : [{ urls: 'turn:c', username: 'u', credential: 'c' }]
  ));
  assert.equal(result.provider, 'metered');
  const fallback = await resolveIceServersWithMeta({ TURN_URL: 'turn:a', TURN_USERNAME: 'u', TURN_CREDENTIAL: 'permanent' });
  assert.doesNotMatch(JSON.stringify(fallback), /permanent/);
});

test('guest websocket and join failures use the same budget', async t => {
  const { env, request } = localWorker(t);
  env.ROOM_TICKET_SECRET = 'test-ticket-secret-0123456789abcdef';
  const headers = { Upgrade: 'websocket' };
  assert.equal((await request('/api/rooms/4892/ws', { headers })).status, 401);
  const { ticket } = await signRoomTicket(env.ROOM_TICKET_SECRET, '4892');
  const wsPath = '/api/rooms/4892/ws?ticket=' + encodeURIComponent(ticket);
  for (let i = 0; i < 5; i++) assert.equal((await request(wsPath, { headers })).status, 404);
  assert.equal((await request(wsPath, { headers })).status, 429);
  assert.equal((await request('/api/rooms/join', { method: 'POST', body: '{"code":"4892"}' })).status, 429);
});

test('ASH rejects malformed and oversize prompts, keeps user text outside system role and limits calls', async t => {
  const { env, request } = localWorker(t);
  let messages;
  env.AI = { run: async (_, input) => { messages = input.messages; return { response: 'hi' }; } };
  const ask = data => request('/api/ash', { method: 'POST', body: JSON.stringify(data) });
  assert.equal((await ask({ prompt: {} })).status, 400);
  assert.equal((await ask({ prompt: 'x'.repeat(8200) })).status, 413);
  const data = { prompt: 'Hello', history: [{ role: 'system', content: 'ignored' }], context: { callsign: 'GuestName' } };
  for (let i = 0; i < 16; i++) assert.equal((await ask(data)).status, 200);
  assert.equal((await ask(data)).status, 429);
  assert.equal(messages.filter(m => m.role === 'system').length, 1);
  assert.doesNotMatch(messages[0].content, /GuestName|ignored/);
  assert.deepEqual(messages.slice(1), [{ role: 'user', content: 'My callsign is "GuestName".\nHello' }]);
});

async function guests(t, count) {
  useSockets(t);
  const { sessions, request } = localWorker(t);
  const { code, ticket } = await (await request('/api/rooms', { method: 'POST' })).json();
  async function connect(i) {
    return request(
      '/api/rooms/' + code + '/ws?name=Guest&clientId=guest_tab_' + i + '&ticket=' + encodeURIComponent(ticket),
      { headers: { Upgrade: 'websocket' } }
    );
  }
  const clients = [];
  for (let i = 0; i < count; i++) clients.push((await connect(i)).webSocket);
  const { instance, storage } = sessions[0];
  const send = (i, packet) => instance.webSocketMessage(clients[i].server, JSON.stringify(packet));
  return { clients, instance, storage, send, connect };
}

test('at capacity a reconnect replaces only its own socket, error + close notify once, empty state expires', async t => {
  const { clients, instance, storage, connect, send } = await guests(t, 10);
  assert.equal((await connect(11)).status, 409);
  const prevPeerId = clients[0].server.meta.peerId;
  const replacement = (await connect(0)).webSocket;
  assert.equal(replacement.messages[0].slot, 1);
  assert.equal(replacement.messages[0].peerId, prevPeerId);
  assert.equal(replacement.messages[0].reconnected, true);
  assert.ok(clients[1].messages.some(p => p.type === 'peer-reconnected' && p.peer.peerId === prevPeerId));
  assert.equal(clients[1].messages.filter(p => p.type === 'peer-left').length, 0);
  assert.equal(instance.getPeers().length, 10);
  await send(1, { type: 'room-chat', id: 'message-1', text: 'guest message' });
  const ws = clients[1].server;
  await instance.webSocketError(ws);
  await instance.webSocketClose(ws);
  assert.equal(replacement.messages.filter(p => p.type === 'peer-left').length, 1);
  assert.equal(instance.getPeers().length, 9);
  for (const c of clients.slice(2)) await instance.webSocketClose(c.server);
  await instance.webSocketError(replacement.server);
  assert.equal(instance.getPeers().length, 0);
  assert.ok(storage.alarm > Date.now() + 88000);
  assert.equal(storage.get('chat').length, 1);
  await instance.alarm();
  assert.equal(storage.get('chat'), undefined);
});

test('two intentional taps unlock the signal, two background heartbeats do not', async t => {
  const { clients, send } = await guests(t, 2);
  const count = () => clients[0].messages.filter(p => p.type === 'dual_ping_shockwave').length;
  for (const i of [0, 1]) await send(i, { type: 'ping' });
  assert.equal(count(), 0);
  for (const i of [0, 1]) await send(i, { type: 'tap-ping' });
  assert.equal(count(), 1);
});

test('poll updates respect the owner, vote delivery is private and watch floods are bounded', async t => {
  const { clients, send } = await guests(t, 3);
  const id = clients[0].server.meta.peerId + '.test';
  const poll = { game: 'poll', id, revision: 1, anonymous: true, question: 'Ready?', options: ['yes','no'], counts: [0,0], votes: [['someone',1]] };
  const activity = (i, payload) => send(i, { type: 'activity:room', payload });
  await activity(0, poll);
  await activity(1, { ...poll, revision: 2 });
  await activity(0, { ...poll, counts: [-1, 1] });
  await activity(1, { game: 'poll-vote', id, choice: 0 });
  const polls = i => clients[i].messages.filter(p => p.type === 'activity:room').map(p => p.payload);
  assert.equal(polls(2).length, 1);
  assert.equal(polls(2)[0].votes, undefined);
  assert.equal(polls(0)[0].game, 'poll-vote');
  await send(0, { type: 'rename', name: 'A\nB\u202eC' });
  assert.equal(clients[0].server.meta.name, 'A B C');
  await send(1, { type: 'watch', videoId: 'https://unknown.example/' });
  for (let n = 0; n < 10; n++) await send(0, { type: 'watch', videoId: 'abcdef12345' });
  assert.equal(clients[2].messages.filter(p => p.type === 'watch').length, 8);
});

test('the room bounds simultaneous game starts and validates both trivia formats and wheel labels', async t => {
  const { clients, send } = await guests(t, 2);
  const activity = payload => send(0, { type: 'activity:room', payload });
  const quiz = { game: 'trivia-v2', action: 'start', matchId: 'round1' };
  const wheel = { game: 'wheel', slices: ['You', 'Me'], winnerIdx: 0, rotations: 4 };
  const choices = ['a','b','c','d'];
  await activity({ ...quiz, questions: [null] });
  await activity({ ...quiz, game: 'trivia', questions: [{ cat: 123, q: 'test', choices, correct: 0 }] });
  await activity({ ...quiz, action: 'next', qIndex: -1 });
  await activity({ ...wheel, slices: [{}, 'Me'] });
  await activity({ ...wheel, slices: Array(13).fill('test') });
  await activity(wheel);
  await activity({ ...quiz, questions: [{ category: 'General', difficulty: 'easy', question: 'test', choices, correct: 0 }] });
  await activity(wheel);
  const games = clients[1].messages.filter(m => m.type === 'activity:room').map(m => m.payload.game);
  assert.deepEqual(games, ['wheel', 'trivia-v2']);
});

test('registry alarms use the abandonment horizon for occupied rooms and the idle TTL when empty', async t => {
  useSockets(t);
  const { sessions, request, registries } = localWorker(t);
  const { code, ticket } = await (await request('/api/rooms', { method: 'POST' })).json();
  const { storage } = registries[0];
  const idle = storage.alarm;
  assert.ok(idle > Date.now() + 14 * 60_000);
  const ws = (
    await request('/api/rooms/' + code + '/ws?ticket=' + encodeURIComponent(ticket), {
      headers: { Upgrade: 'websocket' },
    })
  ).webSocket;
  assert.ok(storage.alarm >= idle + 12 * 60 * 60_000);
  await sessions[0].instance.webSocketClose(ws.server);
  assert.ok(storage.alarm >= idle && storage.alarm < idle + 10_000);
});
