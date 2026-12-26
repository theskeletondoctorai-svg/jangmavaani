import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function serviceWorker() {
  const handlers = {};
  const cache = new Map();
  const deleted = [];
  const origin = 'https://studio.example';
  let current = new Response('fresh', { headers: { 'Content-Type': 'text/html' } });
  const key = r => typeof r === 'string' ? r : new URL(r.url).pathname;
  const context = {
    self: {
      location: { origin }, addEventListener: (type, handler) => { handlers[type] = handler; },
      clients: { claim() {} },
    },
    URL, Response, caches: {
      keys: async () => ['jangamavaani-studio-2026-v12', 'jangamavaani-studio-2026-v13', 'unrelated'],
      delete: name => deleted.push(name),
      open: async () => ({
        put: async (r, res) => cache.set(key(r), res),
        match: r => cache.get(key(r))?.clone(),
      }),
    },
    async fetch() {
      if (!current) throw Error('offline');
      return current.clone();
    },
  };
  runInNewContext(readFileSync('public/sw.js', 'utf8'), context);
  async function visit(path, mode = 'cors') {
    const request = { url: origin + path, method: 'GET', headers: new Headers(), mode };
    let result;
    const background = [];
    handlers.fetch({ request, respondWith(response) { result = response; }, waitUntil(p) { background.push(p); } });
    const res = await result;
    await Promise.all(background);
    return res;
  }
  return { visit, cache, handlers, deleted, context, network: res => { current = res; } };
}

test('service worker isolates its cache, prefers live HTML and never saves invitations as the offline shell', async () => {
  const { visit, cache, handlers, deleted, context, network } = serviceWorker();
  let work;
  handlers.activate({ waitUntil(p) { work = p; } });
  await work;
  assert.deepEqual(deleted, ['jangamavaani-studio-2026-v12']);
  cache.set('/', new Response('stale'));
  assert.equal(await (await visit('/', 'navigate')).text(), 'fresh');
  network(new Response('invite', { headers: { 'content-type': 'text/html' } }));
  assert.equal(await (await visit('/?code=1225', 'navigate')).text(), 'invite');
  network(null);
  assert.equal(await (await visit('/', 'navigate')).text(), 'fresh');
  assert.equal((await visit('/ash', 'navigate')).type, 'error');
  assert.equal(context.safeTarget('//example.org'), '/?open=comms');
  assert.equal(context.safeTarget('/\\example.org'), '/?open=comms');
  assert.equal(context.safeTarget('/?open=comms'), 'https://studio.example/?open=comms');
});

test('service worker skips unhashed JS, API calls, 404/5xx and HTML fallback responses', async () => {
  const { visit, cache, network } = serviceWorker();
  for (const path of ['/api/ice', '/ash/ash-fx.js', '/sw.js', '/assets/main.js', '/index.html']) {
    assert.equal(await visit(path), undefined);
  }
  const file = '/assets/index-Gabc1234.js';
  for (const status of [404, 500, 200]) {
    network(new Response('fallback', { status, headers: { 'Content-Type': 'text/html' } }));
    await visit(file);
    assert.ok(!cache.has(file));
  }
  network(new Response('module', { headers: { 'Content-Type': 'text/javascript' } }));
  await visit(file);
  assert.ok(cache.has(file));
  network(null);
  assert.equal(await (await visit(file)).text(), 'module');
});

test('cache failures cannot strand the online app without its modules', async () => {
  const { visit, context, network } = serviceWorker();
  context.caches.open = async () => { throw Error('unavailable'); };
  network(new Response('module', { headers: { 'Content-Type': 'text/javascript' } }));
  assert.equal(await (await visit('/assets/app-Gabc1234.js')).text(), 'module');
  assert.equal(await visit('/assets/doc-Gabc1234.html'), undefined);
});

test('source has no embedded signing credentials or generated private inputs', () => {
  const gradle = readFileSync('android/app/build.gradle.kts', 'utf8');
  assert.doesNotMatch(gradle, /(?:storePassword|keyPassword)\s*=(?:.*\?:)?\s*["']/);
  assert.match(gradle, /System.getenv\("JV_KS_PATH"\)/);
  for (const path of ['.dev.vars', '.env', 'reels/output/', '*.jks', '*.keystore']) {
    assert.ok(readFileSync('.gitignore', 'utf8').split('\n').includes(path));
  }
  assert.ok(!existsSync('android/app/jangamavaani-release.jks'));
});

test('all shipped styles and source tokens honor the dark palette and heading families', () => {
  const files = ['index.html', ...['src','public'].flatMap(dir =>
    readdirSync(dir, { recursive: true }).filter(p => /\.(?:ts|js|html|css|svg|json)$/.test(p)).map(p => dir + '/' + p))];
  for (const file of files) {
    assert.doesNotMatch(readFileSync(file, 'utf8'),
      /#(?:f29f3d|f6b05b|ff6b00|fb923c|facc15|ffdb9b|ffdba6|ff00ff|ec4899|f43f5e)\b|(?:orange|amber)-|color-scheme:\s*light/i, file);
  }
  assert.ok(!existsSync('public/hardware/gold.webp'));
  assert.match(readFileSync('src/ui/studio.ts','utf8'), /finish === 'stealth-chrome' \? 'carbon' : finish === 'gold' \? 'titanium'/);
  assert.doesNotMatch(readFileSync('src/three/chess-3d.ts','utf8'), /0xef4444/i);
  const css = readFileSync('src/styles/fonts.css','utf8');
  assert.match(css, /h1, h2, h3, h4\s*\{\s*font-family: 'Plus Jakarta Sans Variable'/);
  assert.match(css, /\.chess-clock[^}]*JetBrains Mono Variable[^}]*tabular-nums/);
  const dependencies = Object.keys(JSON.parse(readFileSync('package.json','utf8')).dependencies);
  assert.deepEqual(dependencies.filter(d => d.startsWith('@fontsource')).sort(),
    ['@fontsource-variable/jetbrains-mono', '@fontsource-variable/plus-jakarta-sans']);
});

// The normal suite also works on a clean checkout before the first build.
if (existsSync('dist/index.html')) test('built font preloads resolve exactly once and no output fonts are duplicated', () => {
  const html = readFileSync('dist/index.html', 'utf8');
  const files = readdirSync('dist/assets');
  const css = files.filter(f => f.endsWith('.css')).map(f => readFileSync('dist/assets/' + f,'utf8')).join('\n');
  const fonts = files.filter(f => f.endsWith('.woff2'));
  const unique = new Set(fonts.map(f => readFileSync('dist/assets/' + f,'base64')));
  assert.equal(unique.size, fonts.length);
  assert.equal(readdirSync('dist', { recursive: true }).filter(f => f.endsWith('.woff2')).length, fonts.length);
  const urls = [...html.matchAll(/<link rel="preload" as="font"[^>]*crossorigin[^>]*href="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(urls).size, 2);
  assert.equal(urls.length, 2);
  for (const url of urls) {
    assert.match(url, /^\/assets\/(plus-jakarta-sans|jetbrains-mono)-latin-wght-normal-[\w-]+\.woff2$/);
    assert.ok(existsSync('dist' + url));
    assert.equal([...css.matchAll(/@font-face\s*\{[^}]*\}/g)].filter(m => m[0].includes(url)).length, 1);
  }
  const entry = html.match(/href="(\/assets\/fonts-[\w-]+\.css)"/)[1];
  for (const page of ['ash','rooms','chess','german']) {
    assert.ok(readFileSync('dist/' + page + '/index.html','utf8').includes(entry));
  }
});
