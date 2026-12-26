import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

function walkFiles(dir, exts) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

test('Zero jangamavani (single a) typos remain across src, public, worker, index.html, and package.json', () => {
  const files = [
    ...walkFiles('src', ['.ts', '.js', '.css']),
    ...walkFiles('public', ['.html', '.txt', '.xml', '.json']),
    ...walkFiles('worker', ['.ts']),
    'index.html',
    'package.json',
  ];
  const hits = [];
  for (const file of files) {
    const txt = readFileSync(file, 'utf8');
    if (/jangamavani/i.test(txt)) {
      hits.push(file);
    }
  }
  assert.deepEqual(hits, []);
});

test('Homepage and /ash SEO metadata, creator link, sitemap.xml, and robots.txt are properly configured', () => {
  const home = readFileSync('index.html', 'utf8');
  assert.match(home, /<title>Jangamavaani Signal Studio/);
  assert.match(home, /<meta name="description" content="[^"]+"/);
  assert.match(home, /<a href="\/ash"[^>]*>[\s\S]*?Aadil SH[\s\S]*?<\/a>/);
  assert.match(home, /"@type": "WebApplication"/);
  assert.match(home, /"name": "Aadil SH"/);
  assert.match(home, /"alternateName": \["ASH", "Aadil SH \(ASH\)"\]/);
  assert.match(home, /https:\/\/jangamavaani\.theskeletondoctorai\.workers\.dev\/ash/);

  const ash = readFileSync('public/ash/index.html', 'utf8');
  assert.match(ash, /<title>Aadil SH \(ASH\) · Creator of Jangamavaani Signal Studio<\/title>/);
  assert.match(ash, /<link rel="canonical" href="https:\/\/jangamavaani\.theskeletondoctorai\.workers\.dev\/ash"/);
  assert.doesNotMatch(ash, /noindex/i);
  assert.match(ash, /"@type": "Person"/);

  const sitemap = readFileSync('public/sitemap.xml', 'utf8');
  assert.match(sitemap, /<loc>https:\/\/jangamavaani\.theskeletondoctorai\.workers\.dev\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/jangamavaani\.theskeletondoctorai\.workers\.dev\/ash<\/loc>/);

  const robots = readFileSync('public/robots.txt', 'utf8');
  assert.match(robots, /Allow: \//);
  assert.match(robots, /Sitemap: https:\/\/jangamavaani\.theskeletondoctorai\.workers\.dev\/sitemap\.xml/);
});

test('Ultra-dark Obsidian Cyan default theme replaces all amber/orange/gold/pink tokens', () => {
  const files = [...walkFiles('src/styles', ['.css']), 'public/ash/index.html'];
  for (const file of files) {
    const txt = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(
      txt,
      /#(f29f3d|f6b05b|d4a359|e6bc75|d48a45|f0cb89|f59e0b|fbbf24|fb923c|b45309|e5c991|aa783c|b2915e|ff00ff|ec4899|f43f5e)\b|--amber|magenta|hotpink|deeppink/i,
      `Found banned warm/amber/pink color in ${file}`
    );
  }
  const carbon = readFileSync('src/styles/carbon-hardware.css', 'utf8');
  for (const token of ['#05070a', '#0a0e14', '#111722', '#38bdf8', '#00f0a0', '#e5484d']) {
    assert.ok(carbon.toLowerCase().includes(token), `Missing token ${token} in carbon-hardware.css`);
  }
});

test('Unified Active Call floating dock exposes Watch Party and core essentials with zero capacity labels', () => {
  const shell = readFileSync('src/ui/mobile-room-shell.ts', 'utf8');
  for (const id of ['dockMic', 'dockCam', 'dockWatch', 'dockShare', 'dockSoundboard', 'dockChat', 'dockApps', 'dockLeave']) {
    assert.ok(shell.includes(`'${id}'`), `Missing dock control ${id}`);
  }
  assert.ok(shell.includes('dockSoundbarTray'));
  assert.ok(shell.includes('dockAppsSheet'));
  assert.doesNotMatch(shell, /6 members|10 members|\b1 \/ 10\b|\b1\/10\b/i);
});
