#!/usr/bin/env node
/**
 * Jangamavaani Signal Studio — Automated 9:16 Vertical Shorts/Reels Engine
 * Produces 4 crisp 1080x1920 H.264/AAC .mp4 Shorts + start/mid/end preview PNGs.
 * Run via: npm run reels
 */

import { chromium } from 'playwright-core';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(__dirname, 'output');
const PREVIEW_DIR = path.join(OUT_DIR, 'previews');
const TMP_DIR = path.join(__dirname, '.tmp');
const BASE_URL = process.env.REELS_BASE_URL || 'https://jangamavaani.theskeletondoctorai.workers.dev';
const FONT_UI = path.join(ROOT, 'node_modules/@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-wght-normal.woff2');

const SYSTEM_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CHROME_EXEC = fs.existsSync(SYSTEM_CHROME) ? SYSTEM_CHROME : undefined;

const W = 1080;
const H = 1920;
const VIEW_W = 390;
const VIEW_H = 844;
const REC_W = VIEW_W * 2; // 780
const REC_H = VIEW_H * 2; // 1688
const FRAME_X = Math.round((W - REC_W) / 2); // 150
const FRAME_Y = 108; // 108..1796, leaving 124px bottom clear, 150px left/right clear
const SAMPLE_RATE = 48000;

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(PREVIEW_DIR, { recursive: true });
fs.rmSync(TMP_DIR, { recursive: true, force: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

function assertFfmpeg() {
  const r = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error('FFmpeg not found. Install via `brew install ffmpeg`.');
  }
}

function runFfmpeg(args, label) {
  const res = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(`FFmpeg failed (${label}):\n${res.stderr || res.stdout}`);
  }
}

function fontDataUrl(filePath) {
  return `data:font/woff2;base64,${fs.readFileSync(filePath).toString('base64')}`;
}

/**
 * Pure Node 48kHz stereo WAV synthesizer: mechanical ticks, bass drops, sonar rings,
 * Winter Chime celesta, radar blips, static hiss, and subtle dark Obsidian bed.
 */
function buildSoundtrackWav(outPath, durationSec, events) {
  const numFrames = Math.ceil(durationSec * SAMPLE_RATE);
  const left = new Float32Array(numFrames);
  const right = new Float32Array(numFrames);

  const addSample = (i, l, r = l) => {
    if (i >= 0 && i < numFrames) {
      left[i] += l;
      right[i] += r;
    }
  };

  // Subtle dark ambient pulse bed (very quiet so SFX pop cleanly)
  for (let i = 0; i < numFrames; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.min(1, t / 0.35) * Math.min(1, (durationSec - t) / 0.6);
    const beat = Math.pow(Math.max(0, Math.sin(Math.PI * t * 1.4)), 4);
    const sub = Math.sin(2 * Math.PI * 52 * t) * (0.045 + 0.028 * beat);
    const air = Math.sin(2 * Math.PI * 104 * t + 0.3 * Math.sin(t * 2)) * 0.012;
    const pad = (sub + air) * env;
    left[i] += pad;
    right[i] += pad * 0.96;
  }

  for (const ev of events) {
    const start = Math.floor(ev.at * SAMPLE_RATE);
    if (ev.type === 'tick') {
      const len = Math.floor(0.032 * SAMPLE_RATE);
      for (let k = 0; k < len; k++) {
        const t = k / SAMPLE_RATE;
        const env = Math.exp(-t * 140);
        const s = (Math.sin(2 * Math.PI * 1450 * t) * 0.6 + (Math.random() * 2 - 1) * 0.35) * env * 0.28;
        addSample(start + k, s, s * 0.92);
      }
    } else if (ev.type === 'boom') {
      const len = Math.floor(0.82 * SAMPLE_RATE);
      let phase = 0;
      for (let k = 0; k < len; k++) {
        const t = k / SAMPLE_RATE;
        const freq = 135 * Math.exp(-t * 4.2) + 34;
        phase += (2 * Math.PI * freq) / SAMPLE_RATE;
        const env = Math.min(1, t / 0.008) * Math.exp(-t * 4.1);
        const sat = Math.tanh(Math.sin(phase) * 2.2) * 0.42 * env;
        addSample(start + k, sat, sat);
      }
    } else if (ev.type === 'sonar') {
      const len = Math.floor(0.95 * SAMPLE_RATE);
      for (let k = 0; k < len; k++) {
        const t = k / SAMPLE_RATE;
        const env = Math.min(1, t / 0.01) * Math.exp(-t * 3.1);
        const ping = Math.sin(2 * Math.PI * (820 - t * 240) * t) * 0.22;
        const sub = Math.sin(2 * Math.PI * (96 * Math.exp(-t * 2.5) + 38) * t) * 0.35;
        addSample(start + k, (ping + sub) * env, (ping * 0.85 + sub) * env);
      }
    } else if (ev.type === 'beep' || ev.type === 'beep-high') {
      const f = ev.type === 'beep-high' ? 1480 : 960;
      const dur = ev.type === 'beep-high' ? 0.34 : 0.13;
      const len = Math.floor(dur * SAMPLE_RATE);
      for (let k = 0; k < len; k++) {
        const t = k / SAMPLE_RATE;
        const env = Math.min(1, t / 0.006) * Math.exp(-t * (ev.type === 'beep-high' ? 6 : 18));
        const s = Math.sin(2 * Math.PI * f * t) * env * 0.28;
        addSample(start + k, s, s);
      }
    } else if (ev.type === 'static') {
      const len = Math.floor((ev.dur || 0.9) * SAMPLE_RATE);
      let lp = 0;
      for (let k = 0; k < len; k++) {
        const t = k / SAMPLE_RATE;
        const env = Math.sin((Math.PI * k) / len);
        const white = Math.random() * 2 - 1;
        lp = lp * 0.65 + white * 0.35;
        const s = lp * env * 0.22;
        addSample(start + k, s, -s * 0.85);
      }
    } else if (ev.type === 'chime') {
      const notes = [1046.5, 1318.51, 1567.98, 1975.53, 2093.0];
      notes.forEach((f, idx) => {
        const offset = Math.floor(idx * 0.095 * SAMPLE_RATE);
        const len = Math.floor(0.95 * SAMPLE_RATE);
        for (let k = 0; k < len; k++) {
          const t = k / SAMPLE_RATE;
          const env = Math.min(1, t / 0.01) * Math.exp(-t * 3.8);
          const s = (Math.sin(2 * Math.PI * f * t) + 0.2 * Math.sin(2 * Math.PI * f * 2 * t)) * env * 0.14;
          const pan = idx % 2 === 0 ? 0.8 : 1.0;
          addSample(start + offset + k, s * pan, s * (1.8 - pan));
        }
      });
    } else if (ev.type === 'whoosh') {
      const len = Math.floor(0.28 * SAMPLE_RATE);
      let lp = 0;
      for (let k = 0; k < len; k++) {
        const p = k / len;
        const env = Math.sin(Math.PI * p);
        lp = lp * (0.94 - p * 0.4) + (Math.random() * 2 - 1) * (0.06 + p * 0.4);
        const s = lp * env * 0.18;
        addSample(start + k, s * (1 - p * 0.4), s * (0.6 + p * 0.4));
      }
    }
  }

  // Write 16-bit PCM WAV
  const buf = Buffer.alloc(44 + numFrames * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + numFrames * 4, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(numFrames * 4, 40);
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-0.98, Math.min(0.98, left[i]));
    const r = Math.max(-0.98, Math.min(0.98, right[i]));
    buf.writeInt16LE(Math.round(l * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(r * 32767), 44 + i * 4 + 2);
  }
  fs.writeFileSync(outPath, buf);
}

/**
 * Generates crisp transparent RGBA 1080x1920 overlay PNGs (device bezel + safe-zone pill caption y:190..340)
 * and solid 1080x1920 end cards using bundled Plus Jakarta Sans fonts inside Chrome.
 */
async function renderGraphicAssets(browser, overlaySpecs) {
  const uiFontUrl = fontDataUrl(FONT_UI);

  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();

  const fontFaceCss = `
    @font-face { font-family: 'Plus Jakarta Sans'; src: url('${uiFontUrl}') format('woff2'); font-weight: 200 800; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: ${W}px; height: ${H}px; background: transparent; overflow: hidden; font-family: 'Plus Jakarta Sans', -apple-system, 'Apple Color Emoji', sans-serif; }
  `;

  // Device frame mask overlay (transparent inside FRAME_X/FRAME_Y so crisp 780x1688 video shines through)
  const framePng = path.join(TMP_DIR, 'frame-overlay.png');
  await page.setContent(`
    <html><head><style>${fontFaceCss}
      .frame {
        position: absolute;
        left: ${FRAME_X - 2}px;
        top: ${FRAME_Y - 2}px;
        width: ${REC_W + 4}px;
        height: ${REC_H + 4}px;
        border-radius: 38px;
        border: 2px solid rgba(56, 189, 248, 0.38);
        box-shadow: 0 0 0 2px rgba(5, 7, 10, 0.85), 0 0 42px rgba(56, 189, 248, 0.14);
        pointer-events: none;
      }
      .cb { position: absolute; width: 16px; height: 16px; border: 2px solid #38BDF8; opacity: 0.72; }
      .tl { left: ${FRAME_X - 18}px; top: ${FRAME_Y - 18}px; border-right: 0; border-bottom: 0; }
      .tr { left: ${FRAME_X + REC_W + 2}px; top: ${FRAME_Y - 18}px; border-left: 0; border-bottom: 0; }
      .bl { left: ${FRAME_X - 18}px; top: ${FRAME_Y + REC_H + 2}px; border-right: 0; border-top: 0; }
      .br { left: ${FRAME_X + REC_W + 2}px; top: ${FRAME_Y + REC_H + 2}px; border-left: 0; border-top: 0; }
      .wm {
        position: absolute; left: 0; right: 0; bottom: 48px; text-align: center;
        font: 700 20px 'Plus Jakarta Sans', sans-serif; letter-spacing: 0.22em; color: rgba(161, 176, 194, 0.58);
      }
    </style></head><body>
      <div class="frame"></div>
      <div class="cb tl"></div><div class="cb tr"></div><div class="cb bl"></div><div class="cb br"></div>
      <div class="wm">JANGAMAVAANI · @JANGAMAVAANI_ASH</div>
    </body></html>
  `);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: framePng, omitBackground: true });

  const captionPaths = {};
  for (const spec of overlaySpecs.captions) {
    const out = path.join(TMP_DIR, `cap-${spec.id}.png`);
    const parts = spec.accent
      ? spec.text.replace(spec.accent, `<span class="acc">${spec.accent}</span>`)
      : spec.text;
    await page.setContent(`
      <html><head><style>${fontFaceCss}
        .wrap {
          position: absolute;
          left: 60px;
          right: 170px; /* Keep right 160px+ clear of YouTube Shorts/Reels buttons */
          top: 196px;   /* Strictly inside y: 190px-340px safe zone */
          max-height: 140px;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .pill {
          display: inline-block;
          padding: 16px 28px;
          border-radius: 16px;
          background: rgba(5, 7, 10, 0.84);
          border: 1.5px solid rgba(56, 189, 248, 0.42);
          box-shadow: 0 14px 40px rgba(0, 0, 0, 0.72);
          color: #F3F6FA;
          font: 700 40px/1.18 'Plus Jakarta Sans', 'Apple Color Emoji', sans-serif;
          letter-spacing: -0.02em;
          text-align: center;
        }
        .acc { color: #38BDF8; }
      </style></head><body>
        <div class="wrap"><div class="pill">${parts}</div></div>
      </body></html>
    `);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: out, omitBackground: true });
    captionPaths[spec.id] = out;
  }

  const endCardPaths = {};
  for (const card of overlaySpecs.endCards) {
    const out = path.join(TMP_DIR, `end-${card.id}.png`);
    await page.setContent(`
      <html><head><style>${fontFaceCss}
        body {
          background: radial-gradient(circle at 50% 38%, #0a1824 0%, #05070A 68%);
          display: flex; align-items: center; justify-content: center;
        }
        .card {
          width: 820px;
          padding: 72px 58px;
          background: rgba(10, 14, 20, 0.94);
          border: 2px solid #38BDF8;
          clip-path: polygon(0 0, 100% 0, 100% calc(100% - 30px), calc(100% - 30px) 100%, 0 100%);
          box-shadow: 0 0 80px rgba(56, 189, 248, 0.2);
          text-align: center;
          position: relative;
        }
        .kicker {
          font: 500 22px 'Plus Jakarta Sans', sans-serif;
          letter-spacing: 0.28em;
          color: #00F0A0;
          text-transform: uppercase;
          margin-bottom: 24px;
        }
        .title {
          font: 700 84px/1.02 'Plus Jakarta Sans', sans-serif;
          letter-spacing: 0.04em;
          color: #F3F6FA;
          margin-bottom: 26px;
        }
        .sub {
          font: 700 38px/1.25 'Plus Jakarta Sans', sans-serif;
          color: #38BDF8;
          margin-bottom: 22px;
        }
        .foot {
          display: inline-block;
          margin-top: 16px;
          padding: 14px 28px;
          background: rgba(56, 189, 248, 0.14);
          border: 1px solid rgba(56, 189, 248, 0.4);
          color: #F3F6FA;
          font: 700 28px 'Plus Jakarta Sans', sans-serif;
          letter-spacing: 0.04em;
        }
        .handle {
          margin-top: 32px;
          font: 500 24px 'Plus Jakarta Sans', sans-serif;
          letter-spacing: 0.12em;
          color: #A1B0C2;
        }
      </style></head><body>
        <div class="card">
          <div class="kicker">${card.kicker}</div>
          <div class="title">${card.title}</div>
          <div class="sub">${card.sub}</div>
          <div class="foot">${card.cta}</div>
          <div class="handle">@jangamavaani_ash</div>
        </div>
      </body></html>
    `);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: out });
    endCardPaths[card.id] = out;
  }

  await ctx.close();
  return { framePng, captionPaths, endCardPaths };
}

function launchArgs() {
  return [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-dev-shm-usage',
    '--no-sandbox',
  ];
}

async function createMobileCtx(browser, _name) {
  const ctx = await browser.newContext({
    viewport: { width: VIEW_W, height: VIEW_H },
    deviceScaleFactor: 2,
    permissions: ['camera', 'microphone'],
  });
  return { ctx };
}

/**
 * Zero-dependency CDP screencast recorder feeding system FFmpeg directly.
 * Uses exact wall-clock timestamps per painted frame for crisp, smooth 30fps MP4 segments
 * without requiring Playwright's separate ffmpeg download.
 */
async function startRecorder(page, tag) {
  const dir = path.join(TMP_DIR, `rec-${tag}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  let active = true;
  const startedAt = Date.now();

  cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
    const ts = metadata?.timestamp ? metadata.timestamp * 1000 : Date.now();
    if (active) {
      const file = path.join(dir, `f-${String(frames.length).padStart(5, '0')}.jpg`);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      frames.push({ file, wallMs: Date.now() - startedAt, metaTs: ts });
    }
    try {
      await cdp.send('Page.screencastFrameAck', { sessionId });
    } catch {}
  });

  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 92,
    maxWidth: REC_W,
    maxHeight: REC_H,
    everyNthFrame: 1,
  });

  return {
    elapsedSec: () => (Date.now() - startedAt) / 1000,
    async stop(outVideoPath) {
      active = false;
      const endMs = Date.now() - startedAt;
      try {
        await cdp.send('Page.stopScreencast');
        await cdp.detach();
      } catch {}
      if (frames.length === 0) {
        // Fallback single frame if page had zero repaints during window
        const f = path.join(dir, 'f-00000.jpg');
        await page.screenshot({ path: f, type: 'jpeg', quality: 92 });
        frames.push({ file: f, wallMs: 0 });
      }
      // Build FFmpeg concat demuxer with exact frame durations
      const lines = [];
      for (let i = 0; i < frames.length; i++) {
        const nextMs = i + 1 < frames.length ? frames[i + 1].wallMs : Math.max(frames[i].wallMs + 40, endMs);
        const durSec = Math.max(0.016, Math.min(2.0, (nextMs - frames[i].wallMs) / 1000));
        lines.push(`file '${frames[i].file}'`);
        lines.push(`duration ${durSec.toFixed(4)}`);
      }
      lines.push(`file '${frames[frames.length - 1].file}'`);
      const listFile = path.join(dir, 'frames.txt');
      fs.writeFileSync(listFile, lines.join('\n') + '\n');

      runFfmpeg(
        [
          '-f', 'concat', '-safe', '0', '-i', listFile,
          '-vsync', 'cfr', '-r', '30',
          '-vf', `scale=${REC_W}:${REC_H}:flags=lanczos,setsar=1`,
          '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '16', '-pix_fmt', 'yuv420p',
          outVideoPath,
        ],
        `rec-${tag}`
      );
      return outVideoPath;
    },
  };
}

async function createAndJoin(page, name) {
  await page.fill('#name', name);
  await page.click('#createRoomBtn');
  await page.waitForFunction(() => /^\d{4}$/.test(document.getElementById('lobbyShareCode')?.textContent?.trim() || ''), { timeout: 15000 });
  const code = (await page.locator('#lobbyShareCode').textContent())?.trim() || '';
  if (!(await page.locator('body.in-room').count())) {
    await page.click('#join').catch(() => {});
  }
  await page.waitForSelector('body.in-room #floatingCallDock', { timeout: 20000 });
  return code;
}

async function fillAndJoin(page, name, code) {
  await page.fill('#name', name);
  const boxes = page.locator('#otpGroup .otp-box');
  for (let i = 0; i < 4; i++) {
    await boxes.nth(i).fill(code[i]);
    await page.waitForTimeout(140);
  }
  await page.waitForTimeout(250);
  if (!(await page.locator('body.in-room').count())) {
    const joinBtn = page.locator('#join');
    if (await joinBtn.isEnabled().catch(() => false)) {
      await joinBtn.click().catch(() => {});
    }
  }
  await page.waitForSelector('body.in-room #floatingCallDock', { timeout: 20000 });
}

async function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function randRoomCode() {
  return String(2200 + Math.floor(Math.random() * 6400));
}

function composeFinalShort({
  rawWebm,
  trimStartSec,
  bodyDurationSec,
  endCardPng,
  endCardDurSec,
  framePng,
  captionLayers,
  wavPath,
  outMp4,
  previewPrefix,
}) {
  const inputs = [
    '-ss', trimStartSec.toFixed(2),
    '-t', bodyDurationSec.toFixed(2),
    '-i', rawWebm,
    '-loop', '1', '-t', endCardDurSec.toFixed(2), '-i', endCardPng,
    '-i', framePng,
    ...captionLayers.flatMap((c) => ['-i', c.path]),
    '-i', wavPath,
  ];
  const audioIdx = 3 + captionLayers.length;

  let fc = '';
  // Scale live capture strictly 1:1 (780x1688) with lanczos, place on Obsidian #05070A 1080x1920 canvas
  fc += `[0:v]fps=30,scale=${REC_W}:${REC_H}:flags=lanczos,pad=${W}:${H}:${FRAME_X}:${FRAME_Y}:color=#05070A,setsar=1[bg];`;
  fc += `[bg][2:v]overlay=0:0:format=auto[framed0];`;
  let prev = 'framed0';
  captionLayers.forEach((c, idx) => {
    const inp = 3 + idx;
    const out = `cap${idx}`;
    fc += `[${prev}][${inp}:v]overlay=0:0:enable='between(t,${c.start.toFixed(2)},${c.end.toFixed(2)})'[${out}];`;
    prev = out;
  });
  fc += `[1:v]fps=30,scale=${W}:${H}:flags=lanczos,setsar=1[endcard];`;
  fc += `[${prev}][endcard]concat=n=2:v=1:a=0[vout]`;

  runFfmpeg(
    [
      ...inputs,
      '-filter_complex', fc,
      '-map', '[vout]',
      '-map', `${audioIdx}:a`,
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', '20',
      '-r', '30',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '160k',
      '-ar', '48000',
      '-shortest',
      '-movflags', '+faststart',
      outMp4,
    ],
    path.basename(outMp4)
  );

  // Extract 3 preview PNG keyframes (start, mid, end)
  const total = bodyDurationSec + endCardDurSec;
  const stamps = [
    ['start', 0.9],
    ['mid', Math.max(1.5, bodyDurationSec * 0.52)],
    ['end', Math.max(1.0, total - 1.2)],
  ];
  for (const [label, sec] of stamps) {
    runFfmpeg(
      ['-ss', sec.toFixed(2), '-i', outMp4, '-frames:v', '1', path.join(PREVIEW_DIR, `${previewPrefix}-${label}.png`)],
      `${previewPrefix}-${label}`
    );
  }
}

async function captureShort01(browser, assets) {
  console.log('Recording short-01-free-soundboard...');
  const { ctx } = await createMobileCtx(browser, 's1');
  const page = await ctx.newPage();
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#otpGroup .otp-box', { timeout: 15000 });
  const rec = await startRecorder(page, 's1');
  const mark = () => rec.elapsedSec();
  const sfx = [];
  const trimStart = 0;

  await wait(800);
  sfx.push({ at: 0.4, type: 'tick' }, { at: 0.7, type: 'tick' }, { at: 1.0, type: 'tick' }, { at: 1.3, type: 'tick' });
  await createAndJoin(page, 'ASH');
  sfx.push({ at: mark(), type: 'whoosh' });
  await wait(900);

  // 3-8s: Open Sounds, tap Vine Boom + Winter Chime + STOP SFX choke
  await page.click('#dockSoundboard');
  await page.waitForSelector('#dockSoundbarTray:not(.hidden)', { timeout: 10000 });
  await wait(650);
  const boomPad = page.locator('.dst-pad', { hasText: 'Vine Boom' }).first();
  if (await boomPad.count()) {
    await boomPad.click();
    sfx.push({ at: mark(), type: 'boom' });
    await wait(900);
  }
  const chimePad = page.locator('.dst-pad', { hasText: 'Winter Chime' }).first();
  if (await chimePad.count()) {
    await chimePad.click();
    sfx.push({ at: mark(), type: 'chime' });
    await wait(1150);
  }
  const violinPad = page.locator('.dst-pad', { hasText: 'Sad Violin' }).first();
  if (await violinPad.count()) {
    await violinPad.click();
    await wait(600);
    const stopBtn = page.locator('#trayStopSfx');
    if (await stopBtn.isVisible()) {
      await stopBtn.click();
      sfx.push({ at: mark(), type: 'beep' });
    }
    await wait(450);
  }

  // 8-13s: Switch to Voice FX tab and toggle Chipmunk -> Pirate -> Robot
  await page.click('#audioSegVoiceFx');
  sfx.push({ at: mark(), type: 'whoosh' });
  await wait(650);
  for (const label of ['Chipmunk', 'Pirate', 'Robot']) {
    const card = page.locator('.dst-fx-card', { hasText: label }).first();
    if (await card.count()) {
      await card.click();
      sfx.push({ at: mark(), type: 'tick' });
      await wait(950);
    }
  }
  await wait(600);
  const bodyDur = Math.min(13.2, Math.max(11.0, mark()));
  const rawWebm = await rec.stop(path.join(TMP_DIR, 's1-raw.mp4'));
  await ctx.close();

  const endDur = 2.8;
  sfx.push({ at: bodyDur + 0.05, type: 'sonar' });
  const wav = path.join(TMP_DIR, 's1.wav');
  buildSoundtrackWav(wav, bodyDur + endDur, sfx);

  composeFinalShort({
    rawWebm,
    trimStartSec: trimStart,
    bodyDurationSec: bodyDur,
    endCardPng: assets.endCardPaths.s1,
    endCardDurSec: endDur,
    framePng: assets.framePng,
    captionLayers: [
      { path: assets.captionPaths.s1a, start: 0.1, end: 3.1 },
      { path: assets.captionPaths.s1b, start: 3.1, end: 8.0 },
      { path: assets.captionPaths.s1c, start: 8.0, end: bodyDur },
    ],
    wavPath: wav,
    outMp4: path.join(OUT_DIR, 'short-01-free-soundboard.mp4'),
    previewPrefix: 'short-01',
  });
}

async function captureShort02(browser, assets) {
  console.log('Recording short-02-8-secret-easter-eggs...');
  const { ctx } = await createMobileCtx(browser, 's2');
  const ctx2 = await browser.newContext({
    viewport: { width: VIEW_W, height: VIEW_H },
    permissions: ['camera', 'microphone'],
  });
  const p1 = await ctx.newPage();
  const p2 = await ctx2.newPage();
  const sfx = [];
  const code = randRoomCode();

  await p1.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await p2.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await p1.waitForSelector('#otpGroup .otp-box', { timeout: 15000 });
  const liveCode = await createAndJoin(p1, 'ASH');
  await fillAndJoin(p2, 'Scout', liveCode);
  await wait(800);
  const rec = await startRecorder(p1, 's2');
  const mark = () => rec.elapsedSec();
  const trimStart = 0;

  // Trigger Dual-Ping Shockwave (two peers within 500ms)
  await wait(500);
  const ping1 = p1.locator('#pingButton');
  const ping2 = p2.locator('#pingButton');
  await Promise.all([ping1.click(), ping2.click()]);
  sfx.push({ at: mark(), type: 'sonar' });
  await wait(2400);

  // Open Chat, send /selfdestruct
  await p1.click('#dockChat');
  await p1.waitForSelector('#msg', { timeout: 8000 });
  await wait(350);
  await p1.fill('#msg', '/selfdestruct');
  await wait(250);
  await p1.click('#send');
  const sdAt = mark();
  sfx.push(
    { at: sdAt, type: 'beep' },
    { at: sdAt + 1, type: 'beep' },
    { at: sdAt + 2, type: 'beep' },
    { at: sdAt + 3, type: 'beep' },
    { at: sdAt + 4, type: 'beep-high' },
    { at: sdAt + 5, type: 'static', dur: 0.95 }
  );
  await wait(6600);

  // Leave and dial 1225 Holiday Frequency
  await p1.click('#dockLeave');
  await p1.waitForSelector('#otpGroup .otp-box', { timeout: 10000 });
  await wait(350);
  await fillAndJoin(p1, 'ASH', '1225');
  sfx.push({ at: mark(), type: 'chime' });
  await wait(1400);
  await p1.click('#roomTopBar .rt-more-btn');
  await wait(1500);

  const bodyDur = Math.min(16.4, Math.max(13.5, mark()));
  const rawWebm = await rec.stop(path.join(TMP_DIR, 's2-raw.mp4'));
  await ctx2.close();
  await ctx.close();

  const endDur = 2.8;
  sfx.push({ at: bodyDur + 0.05, type: 'chime' });
  const wav = path.join(TMP_DIR, 's2.wav');
  buildSoundtrackWav(wav, bodyDur + endDur, sfx);

  composeFinalShort({
    rawWebm,
    trimStartSec: trimStart,
    bodyDurationSec: bodyDur,
    endCardPng: assets.endCardPaths.s2,
    endCardDurSec: endDur,
    framePng: assets.framePng,
    captionLayers: [
      { path: assets.captionPaths.s2a, start: 0.1, end: 3.4 },
      { path: assets.captionPaths.s2b, start: 3.4, end: 10.6 },
      { path: assets.captionPaths.s2c, start: 10.6, end: bodyDur },
    ],
    wavPath: wav,
    outMp4: path.join(OUT_DIR, 'short-02-8-secret-easter-eggs.mp4'),
    previewPrefix: 'short-02',
  });
}

async function captureShort03(browser, assets) {
  console.log('Recording short-03-4-digit-hardware-dial...');
  const { ctx } = await createMobileCtx(browser, 's3');
  const page = await ctx.newPage();
  const sfx = [];

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#otpGroup .otp-box', { timeout: 15000 });
  // Pre-unlock Frost Pine in this preview session so the theme cycle showcases all 4 signature dark themes
  await page.evaluate(() => {
    try { localStorage.setItem('janga_signals_found', JSON.stringify(['holiday_frequency'])); } catch {}
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#otpGroup .otp-box', { timeout: 15000 });
  const rec = await startRecorder(page, 's3');
  const mark = () => rec.elapsedSec();
  const trimStart = 0;

  // Spin / interact with lobby landing + contour backdrop
  await wait(1100);
  await page.click('#createRoomBtn');
  sfx.push({ at: mark(), type: 'tick' });
  await wait(700);
  await page.click('#createRoomBtn');
  sfx.push({ at: mark(), type: 'tick' });
  await wait(700);
  await page.fill('#name', 'ASH');
  await wait(450);

  // Join allocated room immediately
  await page.click('#join').catch(() => {});
  await page.waitForSelector('body.in-room #floatingCallDock', { timeout: 20000 });
  sfx.push({ at: mark(), type: 'whoosh' });
  await wait(2400);

  // Open overflow menu and rapidly cycle dark themes
  await page.click('#roomTopBar .rt-more-btn');
  await wait(550);
  for (const tid of ['obsidian-cyan', 'oled-stealth', 'void-emerald', 'frost-pine']) {
    const sw = page.locator(`#rtOverflowSheet [data-janga-theme="${tid}"]`).first();
    if (await sw.isVisible().catch(() => false)) {
      await sw.click();
      sfx.push({ at: mark(), type: 'tick' });
      await wait(780);
    }
  }
  await wait(550);
  const bodyDur = Math.min(11.4, Math.max(9.2, mark()));
  const rawWebm = await rec.stop(path.join(TMP_DIR, 's3-raw.mp4'));
  await ctx.close();

  const endDur = 2.6;
  sfx.push({ at: bodyDur + 0.05, type: 'sonar' });
  const wav = path.join(TMP_DIR, 's3.wav');
  buildSoundtrackWav(wav, bodyDur + endDur, sfx);

  composeFinalShort({
    rawWebm,
    trimStartSec: trimStart,
    bodyDurationSec: bodyDur,
    endCardPng: assets.endCardPaths.s3,
    endCardDurSec: endDur,
    framePng: assets.framePng,
    captionLayers: [
      { path: assets.captionPaths.s3a, start: 0.1, end: 3.4 },
      { path: assets.captionPaths.s3b, start: 3.4, end: 6.8 },
      { path: assets.captionPaths.s3c, start: 6.8, end: bodyDur },
    ],
    wavPath: wav,
    outMp4: path.join(OUT_DIR, 'short-03-4-digit-hardware-dial.mp4'),
    previewPrefix: 'short-03',
  });
}

async function captureShort04(browser, assets) {
  console.log('Recording short-04-zero-rupee-stack...');
  const { ctx } = await createMobileCtx(browser, 's4');
  const page = await ctx.newPage();
  const sfx = [];

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#otpGroup .otp-box', { timeout: 15000 });
  await createAndJoin(page, 'ASH');
  await wait(600);
  const rec = await startRecorder(page, 's4');
  const mark = () => rec.elapsedSec();
  const trimStart = 0;

  // 0-4s: Watch Party from main dock
  await page.click('#dockWatch');
  sfx.push({ at: mark(), type: 'whoosh' });
  await wait(2900);

  // 4-9s: Open Apps (+) showing 3D Chess, Impostor, Draw & Guess, Camera Filters
  await page.click('#dockApps');
  sfx.push({ at: mark(), type: 'tick' });
  await wait(2600);
  const chessCard = page.locator('#dockAppsSheet .das-card', { hasText: 'Chess' }).first();
  if (await chessCard.count()) {
    await chessCard.click();
    sfx.push({ at: mark(), type: 'whoosh' });
    await wait(1600);
    await page.keyboard.press('Escape');
    await wait(300);
  } else {
    await page.click('#dockApps');
  }

  // 9-15s: Smoothly drag floating ASH orb and open dark-glass panel
  const fab = page.locator('#ashFab');
  if (await fab.isVisible()) {
    const box = await fab.boundingBox();
    if (box) {
      const sx = box.x + box.width / 2;
      const sy = box.y + box.height / 2;
      await page.mouse.move(sx, sy);
      await page.mouse.down();
      await page.mouse.move(Math.max(70, sx - 130), Math.max(220, sy - 120), { steps: 14 });
      await page.mouse.up();
      sfx.push({ at: mark(), type: 'tick' });
      await wait(450);
    }
    await fab.click();
    sfx.push({ at: mark(), type: 'chime' });
    await wait(2500);
    await page.keyboard.press('Escape');
  } else {
    await wait(2000);
  }

  // 15-18.5s: Navigate to /ash creator profile
  await page.goto(`${BASE_URL}/ash`, { waitUntil: 'domcontentloaded' });
  sfx.push({ at: mark(), type: 'sonar' });
  await wait(2900);

  const bodyDur = Math.min(18.2, Math.max(13.5, mark()));
  const rawWebm = await rec.stop(path.join(TMP_DIR, 's4-raw.mp4'));
  await ctx.close();

  const endDur = 2.8;
  sfx.push({ at: bodyDur + 0.05, type: 'boom' });
  const wav = path.join(TMP_DIR, 's4.wav');
  buildSoundtrackWav(wav, bodyDur + endDur, sfx);

  composeFinalShort({
    rawWebm,
    trimStartSec: trimStart,
    bodyDurationSec: bodyDur,
    endCardPng: assets.endCardPaths.s4,
    endCardDurSec: endDur,
    framePng: assets.framePng,
    captionLayers: [
      { path: assets.captionPaths.s4a, start: 0.1, end: 3.4 },
      { path: assets.captionPaths.s4b, start: 3.4, end: 8.2 },
      { path: assets.captionPaths.s4c, start: 8.2, end: 13.0 },
      { path: assets.captionPaths.s4d, start: 13.0, end: bodyDur },
    ],
    wavPath: wav,
    outMp4: path.join(OUT_DIR, 'short-04-zero-rupee-stack.mp4'),
    previewPrefix: 'short-04',
  });
}

async function main() {
  assertFfmpeg();
  console.log(`Launching Chrome (${CHROME_EXEC || 'playwright bundled'}) against ${BASE_URL}...`);
  const browser = await chromium.launch({
    executablePath: CHROME_EXEC,
    headless: true,
    args: launchArgs(),
  });

  try {
    const assets = await renderGraphicAssets(browser, {
      captions: [
        { id: 's1a', text: 'Discord charges for soundboards...', accent: 'charges' },
        { id: 's1b', text: 'So I built a FREE browser one.', accent: 'FREE' },
        { id: 's1c', text: '10 live Voice FX. Zero sign-up.', accent: '10 live Voice FX.' },

        { id: 's2a', text: 'I hid 8 secret Easter eggs in my app.', accent: '8 secret Easter eggs' },
        { id: 's2b', text: 'Prank your friends mid-call 💀', accent: 'mid-call' },
        { id: 's2c', text: 'Secret 4-digit codes unlock themes.', accent: 'unlock themes.' },

        { id: 's3a', text: 'Got tired of logins & dead links.', accent: 'logins & dead links.' },
        { id: 's3b', text: 'Tune 4 digits. Drop straight in.', accent: '4 digits.' },
        { id: 's3c', text: 'Ultra-dark UI. 6+ stealth themes.', accent: '6+ stealth themes.' },

        { id: 's4a', text: 'How I built this for ₹0/month.', accent: '₹0/month.' },
        { id: 's4b', text: 'Watch Party. 3D Chess. Party Games.', accent: '3D Chess.' },
        { id: 's4c', text: 'Floating AI + WebRTC + TURN relays.', accent: 'Floating AI' },
        { id: 's4d', text: 'Solo built by Aadil SH (ASH).', accent: 'Aadil SH (ASH).' },
      ],
      endCards: [
        {
          id: 's1',
          kicker: 'PRIVATE 4-DIGIT ROOMS',
          title: 'JANGAMAVAANI',
          sub: '4 digits. Instant room.',
          cta: 'Link in pinned comment',
        },
        {
          id: 's2',
          kicker: 'SECRET FREQUENCIES',
          title: 'CAN YOU FIND ALL 8?',
          sub: 'Try dialing 1225 first.',
          cta: 'Zero login · Open in browser',
        },
        {
          id: 's3',
          kicker: 'SIGNAL STUDIO TX–04',
          title: 'JANGAMAVAANI',
          sub: 'Zero login. Zero install.',
          cta: 'Built by Aadil SH (ASH)',
        },
        {
          id: 's4',
          kicker: 'CLOUDFLARE WORKERS · ₹0 STACK',
          title: 'JANGAMAVAANI',
          sub: 'Solo built by Aadil SH (ASH)',
          cta: 'Link in pinned comment',
        },
      ],
    });

    const only = (process.env.REELS_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
    const shouldRun = (id) => only.length === 0 || only.includes(id);
    if (shouldRun('s1')) await captureShort01(browser, assets);
    if (shouldRun('s2')) await captureShort02(browser, assets);
    if (shouldRun('s3')) await captureShort03(browser, assets);
    if (shouldRun('s4')) await captureShort04(browser, assets);
  } finally {
    await browser.close();
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }

  console.log('\nDone! Rendered outputs:');
  for (const f of fs.readdirSync(OUT_DIR).filter((x) => x.endsWith('.mp4')).sort()) {
    const full = path.join(OUT_DIR, f);
    const mb = (fs.statSync(full).size / (1024 * 1024)).toFixed(2);
    const probe = spawnSync('ffprobe', [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height,pix_fmt,duration',
      '-of', 'default=noprint_wrappers=1',
      full,
    ], { encoding: 'utf8' });
    console.log(`- ${f} (${mb} MB) :: ${probe.stdout.trim().replace(/\n/g, ', ')}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
