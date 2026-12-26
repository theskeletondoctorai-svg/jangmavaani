import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_MYINSTANTS_AUDIO_BYTES,
  handleMyInstantsRequest,
  isSafeMyInstantsAudioPath,
  parseMyInstantsHtml,
  parseMyInstantsRegion,
} from '../worker/myinstants.ts';

test('isSafeMyInstantsAudioPath strictly allows /media/sounds/*.mp3 and blocks SSRF/traversal', () => {
  // Valid paths
  assert.equal(isSafeMyInstantsAudioPath('/media/sounds/vine-boom.mp3'), true);
  assert.equal(isSafeMyInstantsAudioPath('/media/sounds/chicken-tree-scream_3fBuCLP.mp3'), true);
  assert.equal(isSafeMyInstantsAudioPath('/media/sounds/hello%20world.mp3'), true);

  // Blocked SSRF / traversal / non-MP3 inputs
  const rejected = [
    '',
    '/media/sounds/../secret.mp3',
    '/media/sounds/..%2fsecret.mp3',
    '/media/sounds/%2e%2e/secret.mp3',
    '/media/sounds/%2E%2E/secret.mp3',
    'https://evil.com/media/sounds/boom.mp3',
    '//evil.com/media/sounds/boom.mp3',
    '/media/sounds/sub/dir.mp3',
    '/media/sounds/boom.wav',
    '/media/sounds/boom.mp3?foo=bar',
    '/media/sounds/boom.mp3#frag',
    '/other/path/boom.mp3',
    '/media/sounds/boom\\evil.mp3',
    'javascript:alert(1)',
  ];
  for (const bad of rejected) {
    assert.equal(isSafeMyInstantsAudioPath(bad), false, `expected reject for: ${bad}`);
  }
});

test('parseMyInstantsRegion enforces in|us|en allowlist', () => {
  assert.equal(parseMyInstantsRegion(null), 'in');
  assert.equal(parseMyInstantsRegion(''), 'in');
  assert.equal(parseMyInstantsRegion('in'), 'in');
  assert.equal(parseMyInstantsRegion('us'), 'us');
  assert.equal(parseMyInstantsRegion('en'), 'en');
  assert.equal(parseMyInstantsRegion('IN'), 'in');
  assert.equal(parseMyInstantsRegion('ru'), null);
  assert.equal(parseMyInstantsRegion('../../admin'), null);
});

test('parseMyInstantsHtml extracts title, audioPath, id, color, deduplicates, and caps at 30', () => {
  const sample = `
    <div class="instant">
      <div class="circle small-button-background" style="background-color:#38BDF8;"></div>
      <button class="small-button" onclick="play('/media/sounds/vine-boom.mp3', 'loader-1', 'vine-boom-70972')" title="Play VINE BOOM sound"></button>
      <a href="/en/instant/vine-boom-70972/" class="instant-link link-secondary">VINE BOOM &amp; BASS &#39;26</a>
    </div>
    <div class="instant">
      <div class="circle small-button-background" style="background-color:#00F0A0;"></div>
      <button class="small-button" onclick="play('/media/sounds/vine-boom.mp3', 'loader-dup', 'dup')" title="Play DUP sound"></button>
      <a href="/en/instant/dup/" class="instant-link link-secondary">Duplicate</a>
    </div>
    <div class="instant">
      <button class="small-button" onclick="play('https://evil.com/x.mp3', 'loader-evil', 'evil')" title="Play Evil sound"></button>
      <a class="instant-link">Evil</a>
    </div>
    <div class="instant">
      <button class="small-button" onclick="play('/media/sounds/faaah.mp3', 'loader-2', 'faaah-1')" title="Play FAAAH sound"></button>
    </div>
  `;
  const parsed = parseMyInstantsHtml(sample, 30);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], {
    id: 'vine-boom-70972',
    title: "VINE BOOM & BASS '26",
    audioPath: '/media/sounds/vine-boom.mp3',
    color: '#38BDF8',
  });
  assert.equal(parsed[1].id, 'faaah-1');
  assert.equal(parsed[1].title, 'FAAAH');
  assert.equal(parsed[1].audioPath, '/media/sounds/faaah.mp3');
  assert.equal(parsed[1].color, '#38BDF8');

  // Verify 30-item cap
  const many = Array.from({ length: 42 }, (_v, i) => `
    <div class="instant">
      <button class="small-button" onclick="play('/media/sounds/s-${i}.mp3', 'l-${i}', 'slug-${i}')"></button>
      <a class="instant-link">Sound ${i}</a>
    </div>
  `).join('\n');
  assert.equal(parseMyInstantsHtml(many, 30).length, 30);
});

test('handleMyInstantsRequest validates routes, streams bounded MP3, and handles upstream failure gracefully', async () => {
  const base = 'https://jangamavaani.theskeletondoctorai.workers.dev';

  // Bad audio path -> 400
  const badAudio = await handleMyInstantsRequest(
    new Request(`${base}/api/myinstants/audio?path=https://evil.com/a.mp3`),
    new URL(`${base}/api/myinstants/audio?path=https://evil.com/a.mp3`)
  );
  assert.equal(badAudio?.status, 400);

  // Bad region -> 400
  const badRegion = await handleMyInstantsRequest(
    new Request(`${base}/api/myinstants/trending?region=mars`),
    new URL(`${base}/api/myinstants/trending?region=mars`)
  );
  assert.equal(badRegion?.status, 400);

  // Empty search -> []
  const emptySearch = await handleMyInstantsRequest(
    new Request(`${base}/api/myinstants/search?q=`),
    new URL(`${base}/api/myinstants/search?q=`)
  );
  assert.equal(emptySearch?.status, 200);
  assert.deepEqual(await emptySearch?.json(), []);

  // Valid audio stream -> 200 audio/mpeg + 24h cache
  const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
  const okAudio = await handleMyInstantsRequest(
    new Request(`${base}/api/myinstants/audio?path=${encodeURIComponent('/media/sounds/vine-boom.mp3')}`),
    new URL(`${base}/api/myinstants/audio?path=${encodeURIComponent('/media/sounds/vine-boom.mp3')}`),
    undefined,
    async (u) => {
      assert.equal(String(u), 'https://www.myinstants.com/media/sounds/vine-boom.mp3');
      return new Response(mp3Bytes, {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(mp3Bytes.byteLength) },
      });
    }
  );
  assert.equal(okAudio?.status, 200);
  assert.equal(okAudio?.headers.get('Content-Type'), 'audio/mpeg');
  assert.equal(okAudio?.headers.get('Cache-Control'), 'public, max-age=86400');
  assert.equal(okAudio?.headers.get('X-Content-Type-Options'), 'nosniff');

  // Oversized audio (> 2 MB) -> 413
  const hugeAudio = await handleMyInstantsRequest(
    new Request(`${base}/api/myinstants/audio?path=/media/sounds/huge.mp3`),
    new URL(`${base}/api/myinstants/audio?path=/media/sounds/huge.mp3`),
    undefined,
    async () =>
      new Response('x', {
        status: 200,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Length': String(MAX_MYINSTANTS_AUDIO_BYTES + 10),
        },
      })
  );
  assert.equal(hugeAudio?.status, 413);

  // Upstream 3xx redirect -> blocked (502) to prevent off-origin SSRF
  const redirAudio = await handleMyInstantsRequest(
    new Request(`${base}/api/myinstants/audio?path=/media/sounds/redir.mp3`),
    new URL(`${base}/api/myinstants/audio?path=/media/sounds/redir.mp3`),
    undefined,
    async (_u, init) => {
      assert.equal(init?.redirect, 'manual');
      return new Response(null, { status: 302, headers: { Location: 'https://evil.com/x.mp3' } });
    }
  );
  assert.equal(redirAudio?.status, 502);

  // HTML returned for audio -> 502
  const htmlAudio = await handleMyInstantsRequest(
    new Request(`${base}/api/myinstants/audio?path=/media/sounds/oops.mp3`),
    new URL(`${base}/api/myinstants/audio?path=/media/sounds/oops.mp3`),
    undefined,
    async () => new Response('<html>404</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
  );
  assert.equal(htmlAudio?.status, 502);

  // Trending success -> 1h cache
  const okTrending = await handleMyInstantsRequest(
    new Request(`${base}/api/myinstants/trending?region=in`),
    new URL(`${base}/api/myinstants/trending?region=in`),
    undefined,
    async (u) => {
      assert.equal(String(u), 'https://www.myinstants.com/en/index/in/');
      return new Response(
        `<div class="instant"><button onclick="play('/media/sounds/faaah.mp3', 'l', 'faaah')"></button><a class="instant-link">FAAAH</a></div>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
  );
  assert.equal(okTrending?.status, 200);
  assert.equal(okTrending?.headers.get('Cache-Control'), 'public, max-age=3600');
  const trendingList = await okTrending?.json();
  assert.equal(trendingList.length, 1);
  assert.equal(trendingList[0].audioPath, '/media/sounds/faaah.mp3');

  // Upstream timeout/error -> graceful 502 JSON
  const failTrending = await handleMyInstantsRequest(
    new Request(`${base}/api/myinstants/search?q=vine`),
    new URL(`${base}/api/myinstants/search?q=vine`),
    undefined,
    async () => {
      throw new Error('AbortError');
    }
  );
  assert.equal(failTrending?.status, 502);
  const failJson = await failTrending?.json();
  assert.equal(typeof failJson.error, 'string');
});
