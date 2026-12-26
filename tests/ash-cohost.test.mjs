import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { localWorker, replaceGlobal, RoomSessionDO, useSockets } from './local-runtime.mjs';
import { signRoomTicket } from '../worker/room-ticket.ts';
import { parseAshReply, validatedActions, validatePack } from '../src/ash-protocol.ts';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name.endsWith('.css')) return { url: 'data:text/javascript,', shortCircuit: true };
    return next(name.startsWith('.') && !name.endsWith('.ts') ? name + '.ts' : name, context);
  },
});
const { AshController, buildAshGreeting } = await import('../src/ui/ash.ts');
const { PartyGameArena } = await import('../src/ui/party-arena.ts');
hooks.deregister();

const secret = 'only-a-signing-secret-for-tests';
const timer = { type: 'start_timer', seconds: 300, label: 'Break' };
const theme = { type: 'set_theme', theme: 'oled-stealth' };
const meme = { type: 'play_meme', soundId: 'vine-boom' };
const impostor = { category: 'Space', civilianWord: 'Saturn', impostorWord: 'Jupiter', hints: ['Gas giant'] };
const draw = ['Rocket', 'Moon', 'Solar flare', 'Star', 'Comet', 'Black hole'];
const trivia = Array.from({ length: 5 }, (_, i) => ({
  q: 'What is ' + i + ' modulo 4?', choices: ['0', '1', '2', '3'], answerIndex: i % 4,
}));
const post = (body, headers = {}) => ({ method: 'POST', body: JSON.stringify(body), headers });
const askPack = (request, ticket, mode, topic = 'Space', headers = {}) =>
  request('/api/ash/game-pack', post({ mode, topic }, { 'X-Room-Ticket': ticket, ...headers }));

test('ASH defaults, module changes, wake copy and system context stay focused on co-hosting', async t => {
  const src = readFileSync('src/ui/ash.ts', 'utf8');
  const main = readFileSync('src/main.ts', 'utf8');
  const noLab = /german|deutsch|say it like/i;
  for (const live of [true, false]) assert.doesNotMatch(buildAshGreeting('M', live), noLab);
  assert.doesNotMatch(main.slice(main.indexOf('const wakeAshOnFirstGesture'), main.indexOf('if (ashWakeEl &&')), noLab);
  assert.doesNotMatch(src.slice(src.indexOf('private createDialog'), src.indexOf('private appendMessage')), noLab);
  assert.ok(src.includes('HYBRID EDGE AI · CO-HOST · GAMES · VOICE'));
  assert.ok(src.includes('Ask ASH to control the room, start a game, or answer anything…'));
  const chips = ['Start Impostor', 'Custom Trivia', '5-min timer', 'OLED Stealth', 'Open Soundboard', 'Create a room'];
  const local = Object.create(AshController.prototype);
  local.bridge = { rtc: { joined: true, members: new Map() }, openGame() {} };
  for (const label of chips) {
    assert.ok(src.includes("'" + label + "'"));
    assert.ok(local.tryLocalCommand(label));
  }
  for (const q of ['open watch party and start a 5-min timer', 'What is water?', 'translate hello', 'Day 1', 'start roleplay', 'open article quiz']) {
    assert.equal(local.tryLocalCommand(q), null);
  }
  const { request, env } = localWorker(t);
  let messages;
  env.AI = { run: async (_, input) => { messages = input.messages; return { response: 'Ready' }; } };
  const res = await request('/api/ash', post({ prompt: 'x'.repeat(1600) }));
  assert.deepEqual(await res.json(), { reply: 'Ready', actions: [] });
  assert.doesNotMatch(messages[0].content, noLab);
  assert.match(messages[0].content, /Co-Host & Game Master/);
  assert.equal(messages.at(-1).content.split('\n').at(-1).length, 1500);
});

test('fenced JSON executes only valid bridge actions and successful actions earn pills', async t => {
  const { request, env } = localWorker(t);
  const turn = { reply: 'Ready', actions: [theme, timer, meme] };
  env.AI = { run: async () => ({ response: '```json\n' + JSON.stringify(turn) + '\n```' }) };
  const result = await (await request('/api/ash', post({ prompt: 'Set up my room' }))).json();
  assert.deepEqual(result, turn);
  const calls = [];
  const client = Object.create(AshController.prototype);
  client.bridge = {
    rtc: { joined: true },
    setTheme(id) { calls.push(id); return 'OLED Stealth'; },
    async playMeme(id) { calls.push(id); return true; },
    openWatch() { calls.push('watch'); },
    async createRoom() { this.rtc.joined = true; this.rtc.code = '5928'; },
  };
  client.startCountdown = (s, label) => calls.push([s, label]);
  assert.deepEqual(await client.executeActions(result.actions),
    ['Theme → OLED Stealth', 'Timer → 05:00 · Break', 'Meme → vine-boom']);
  assert.deepEqual(calls, ['oled-stealth', [300, 'Break'], 'vine-boom']);
  assert.deepEqual(await client.executeActions([{ type: 'open_module', target: 'watch' }]), ['Module → Watch Party']);
  client.bridge.rtc.joined = false;
  assert.deepEqual(await client.executeActions([{ type: 'create_room' }]), ['Room → 5928']);
  client.bridge.playMeme = async () => false;
  assert.deepEqual(await client.executeActions([meme]), []);
});

test('action validation fails closed on both sides, preserving prose without leaking JSON', async () => {
  const client = Object.create(AshController.prototype);
  let hits = 0;
  client.bridge = { setTheme() { hits++; }, toast() { hits++; } };
  for (const actions of [
    null, {}, [null], [theme, { type: 'eval' }], [{ type: 'open_module', target: '__proto__' }],
    [{ ...theme, theme: 'crt-phosphor' }], [{ ...meme, soundId: 'https://foreign.test' }],
    [{ type: 'create_room', code: '1111' }], [theme, theme, theme, theme],
    [{ ...timer, label: '<img>' }], [{ ...timer, label: 'x'.repeat(25) }],
    ...[9, 3601, 1.5, '60', null].map(seconds => [{ ...timer, seconds }]),
  ]) {
    assert.deepEqual(parseAshReply(JSON.stringify({ reply: 'No', actions })), { reply: 'No', actions: [] });
    assert.deepEqual(await client.executeActions(actions), []);
  }
  assert.equal(hits, 0);
  for (const seconds of [10, 3600]) assert.equal(validatedActions([{ ...timer, seconds }]).length, 1);
  for (const raw of ['```text\nHello\n```', '{"reply":"Hello","actions":[', 'Sure {"reply":"Hello","actions":[]}']) {
    assert.deepEqual(parseAshReply(raw), { reply: 'Hello', actions: [] });
  }
  for (const raw of ['```json\n{broken', '{"actions":[{"type":"create_room"}]}', '[{"type":"eval"}]']) {
    assert.doesNotMatch(parseAshReply(raw).reply, /[{}`]|actions|eval/);
  }
});

test('game-pack requires a signed unexpired ticket without Origin and shares the ASH IP limit', async t => {
  const { request, env } = localWorker(t);
  env.ROOM_TICKET_SECRET = secret;
  const { ticket } = await signRoomTicket(secret, '1238');
  const expired = await signRoomTicket(secret, '1238', 0);
  let calls = 0;
  env.AI = { run: async () => { calls++; return { response: JSON.stringify(draw) }; } };
  assert.equal((await request('/api/ash/game-pack', post({ mode: 'draw', topic: 'Space' }))).status, 401);
  for (const bad of ['x', expired.ticket, 'Z' + ticket.slice(1)]) assert.equal((await askPack(request, bad, 'draw')).status, 401);
  assert.equal(calls, 0);
  assert.equal((await askPack(request, ticket, 'invalid')).status, 400);
  assert.equal((await askPack(request, ticket, 'draw', '\n<>')).status, 400);
  for (let i = 0; i < 16; i++) assert.equal((await askPack(request, ticket, 'draw')).status, 200);
  assert.equal((await askPack(request, ticket, 'draw')).status, 429);
  assert.equal((await request('/api/ash', post({ prompt: 'hi' }))).status, 429);
  assert.equal(calls, 16);
});

for (const [mode, pack, invalid] of [
  ['impostor', impostor, [{ ...impostor, hints: [] }, { ...impostor, hints: ['Answer is SATURN'] }, { ...impostor, impostorWord: 'Saturn' }, { ...impostor, cmd: 'x' }]],
  ['trivia', trivia, [trivia.slice(1), [{ ...trivia[0], answerIndex: 4 }, ...trivia.slice(1)],
    [{ ...trivia[0], choices: ['a', 'b', 'c', 'c'] }, ...trivia.slice(1)]]],
  ['draw', draw, [draw.slice(1), [...draw.slice(1), '!!!'], [...draw.slice(1), 'The Moon'], Array(6).fill('Moon'), [...draw.slice(1), '<script>']]],
]) {
  test(mode + ' packs validate exact schemas, bound the topic and fall back on AI failure', async t => {
    const { env, request } = localWorker(t);
    env.ROOM_TICKET_SECRET = secret;
    const { ticket } = await signRoomTicket(secret, '9128');
    let response = JSON.stringify(pack);
    env.AI = { run: async (_, input) => {
      const topic = JSON.parse(input.messages.at(-1).content).topic;
      assert.equal(topic, 'x'.repeat(60));
      return { response };
    } };
    const generate = async () => (await askPack(request, ticket, mode, '<>\n' + 'x'.repeat(100))).json();
    assert.deepEqual(await generate(), { mode, pack, fallback: false });
    for (const bad of invalid) {
      assert.equal(validatePack(mode, bad), null);
      response = JSON.stringify(bad);
      assert.deepEqual(await generate(), { fallback: true });
    }
    response = '{';
    assert.deepEqual(await generate(), { fallback: true });
    env.AI.run = async () => { throw Error('unavailable'); };
    assert.deepEqual(await generate(), { fallback: true });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    env.AI.run = async () => { queueMicrotask(() => t.mock.timers.tick(9000)); return new Promise(() => {}); };
    assert.deepEqual(await generate(), { fallback: true });
  });
}

async function live(t) {
  useSockets(t);
  const runtime = localWorker(t);
  const { request, env, sessions } = runtime;
  env.ROOM_TICKET_SECRET = secret;
  const { code, ticket } = await (await request('/api/rooms', post({}))).json();
  const clients = [];
  for (const name of ['Host', 'Peer']) {
    const url = '/api/rooms/' + code + '/ws?name=' + name + '&ticket=' + ticket;
    clients.push((await request(url, { headers: { Upgrade: 'websocket' } })).webSocket);
  }
  const { storage, sockets } = sessions[0];
  let instance = sessions[0].instance;
  const wake = async () => {
    let ready;
    instance = new RoomSessionDO({ storage, getWebSockets: () => sockets,
      blockConcurrencyWhile(fn) { ready = fn(); } }, env);
    await ready;
  };
  const send = (i, packet) => instance.webSocketMessage(clients[i].server, JSON.stringify(packet));
  const say = (text, i = 0) => send(i, { type: 'room-chat', text, id: crypto.randomUUID() });
  return { ...runtime, ticket, clients, storage, send, say, wake };
}

test('room ASH sanitizes the last eight messages, shares a single call and persists cooldown on wake', async t => {
  const { env, storage, clients, send, say, wake } = await live(t);
  const inputs = [];
  env.AI = { run: async (_, input) => { inputs.push(input.messages); return { response: 'All set!' }; } };
  for (let i = 0; i < 9; i++) await say('line <' + i + '>\u202e');
  await send(0, { type: 'watch', videoId: 'abcdef12345', title: 'Space <Jam>' });
  await send(1, { type: 'activity:impostor', action: 'start' });
  await Promise.all([say('/ash <>\u0000' + 'x'.repeat(180)), say('/ash also me', 1)]);
  assert.equal(inputs.length, 1);
  const { room, prompt } = JSON.parse(inputs[0][1].content);
  assert.equal(prompt, 'x'.repeat(150));
  assert.equal(room.peerCount, 2);
  assert.equal(room.watchTitle, 'Space Jam');
  assert.deepEqual(room.games, ['Impostor']);
  assert.deepEqual(room.chat.map(m => m.text), Array.from({ length: 8 }, (_, i) => 'line ' + (i + 1)));
  assert.doesNotMatch(JSON.stringify(inputs), /peerId|secretWord|token|\u202e/);
  for (const c of clients) assert.equal(c.messages.filter(m => m.type === 'ash_room_reply' && m.reply === 'All set!').length, 1);
  const readyAt = storage.get('ashReadyAt');
  assert.ok(readyAt > Date.now());
  await wake();
  await say('/ash too soon');
  assert.equal(inputs.length, 1);
  t.mock.method(Date, 'now', () => readyAt);
  await say('/ash again', 1);
  assert.equal(inputs.length, 2);
});

test('room chat, game packs and personal ASH fail closed at the same UTC daily cap', async t => {
  const { env, request, ticket, say, clients } = await live(t);
  let calls = 0;
  env.AI = { run: async () => { calls++; return { response: 'Oops' }; } };
  const limiter = env.RATE_LIMITER.get('ash-global-daily');
  t.mock.method(limiter, 'fetch', async url => {
    assert.match(url, /daily\?limit=1500/);
    return Response.json({ blocked: true, retryAfterSec: 300 });
  });
  assert.equal((await askPack(request, ticket, 'draw')).status, 429);
  assert.equal((await request('/api/ash', post({ prompt: 'hi' }))).status, 429);
  await say('/ash question');
  assert.match(clients[1].messages.at(-1).reply, /limit/);
  assert.equal(calls, 0);
});

test('room commands launch actual Impostor and Trivia matches with one call each', async t => {
  const { env, say, clients, storage } = await live(t);
  let calls = 0;
  env.AI = { run: async () => ({ response: JSON.stringify(calls++ ? trivia : impostor) }) };
  await say('/ash impostor space');
  const views = clients.map(c => c.messages.find(m => m.type === 'activity:impostor-state').state);
  assert.equal(views.find(v => v.yourRole === 'crew').secretWord, 'Saturn');
  const spy = views.find(v => v.yourRole === 'impostor');
  assert.equal(spy.secretWord, null);
  assert.equal(spy.decoyWord, 'Jupiter');
  const readyAt = storage.get('ashReadyAt');
  t.mock.method(Date, 'now', () => readyAt);
  await say('/ash trivia math', 1);
  for (const c of clients) {
    const match = c.messages.find(m => m.payload?.game === 'trivia-v2');
    assert.equal(match.from, clients[1].server.meta.peerId);
    assert.deepEqual(match.payload.questions.map(q => q.correct), [0, 1, 2, 3, 0]);
  }
  assert.equal(calls, 2);
});

for (const mode of ['impostor', 'draw']) {
  test(mode + ' arena keeps words server-side and consumes a private pack once after hibernation', async t => {
    const { request, ticket, env, clients, storage, send, wake } = await live(t);
    env.AI = { run: async () => ({ response: JSON.stringify(mode === 'impostor' ? impostor : draw) }) };
    const result = await (await askPack(request, ticket, mode, 'Space', { 'X-Ash-Private': '1' })).json();
    assert.ok(result.packId);
    assert.equal(result.pack, undefined);
    await wake();
    const packet = mode === 'draw' ? { type: 'activity:drawguess', action: 'start-match' }
      : { type: 'activity:impostor', action: 'start' };
    await send(0, { ...packet, packId: result.packId });
    assert.equal(storage.get('stagedPack'), undefined);
    if (mode === 'impostor') assert.equal(storage.get('impostorState').word, 'Saturn');
    else {
      assert.deepEqual(clients[0].messages.at(-1).state.choices.map(c => c.word), draw.slice(0, 3));
      assert.deepEqual(clients[1].messages.at(-1).state.choices, []);
      assert.deepEqual(storage.get('drawWords'), draw.slice(3));
      await wake();
      await send(0, { type: 'activity:drawguess', action: 'next-turn' });
      assert.deepEqual(clients[1].messages.at(-1).state.choices.map(c => c.word), draw.slice(3));
      assert.deepEqual(clients[0].messages.at(-1).state.choices, []);
    }
  });
}

test('arena converts AI trivia into a multiplayer round and falls back to five built-in questions', async t => {
  const arena = Object.create(PartyGameArena.prototype);
  const packets = [];
  Object.assign(arena, { openMode: 'trivia', topics: { trivia: 'Math' }, usedTriviaIds: [],
    triviaCats: new Set(['All']), triviaDifficulty: 'mixed', triviaTimerSec: 15,
    render() {}, renderTrivia() {}, handleTriviaV2Packet() {}, onToast() {},
    rtc: { joined: true, sendWs: p => packets.push(p) } });
  let response = { fallback: false, pack: trivia };
  replaceGlobal(t, 'fetch', async () => Response.json(response));
  await arena.generateTopic('trivia');
  assert.equal(packets.at(-1).payload.questions[2].correct, 2);
  response = { fallback: true };
  await arena.generateTopic('trivia');
  assert.equal(packets.at(-1).payload.questions.length, 5);
  assert.notEqual(packets.at(-1).payload.questions[0].category, 'AI Custom');
});

test('invalid room quiz generation broadcasts one consistent built-in round to all peers', async t => {
  const { say, storage, env, clients } = await live(t);
  env.AI = { run: async () => ({ response: '[invalid]' }) };
  await say('/ash trivia space');
  const questions = clients.map(c => c.messages.find(m => m.payload?.game === 'trivia-v2').payload.questions);
  assert.deepEqual(questions[0], questions[1]);
  assert.equal(questions[0].length, 5);
  assert.deepEqual(storage.get('usedTriviaIds'), questions[0].map(q => q.id));
  assert.match(clients[0].messages.at(-1).reply, /built-in/);
});

test('room replies use the safe text bubble and the badge is reserved for Worker packets', () => {
  const room = readFileSync('src/ui/room.ts', 'utf8');
  const chat = room.slice(room.indexOf('  handleChatWsPacket('), room.indexOf('  handleWsReconnect('));
  const card = room.slice(room.indexOf('  private addMessageCard('), room.indexOf('  private updateMessageUi('));
  assert.match(chat, /packet.type === 'ash_room_reply'/);
  assert.match(chat, /ash: true/);
  assert.match(card, /if \(opts\?\.ash\)[\s\S]*ash-room-badge/);
  assert.match(card, /bubble.textContent = text/);
  assert.doesNotMatch(chat + card, /innerHTML/);
});
