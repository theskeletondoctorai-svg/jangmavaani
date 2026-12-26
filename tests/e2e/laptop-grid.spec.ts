/**
 * Dedicated Playwright verification spec for 3-peer and 4-peer laptop video layouts.
 * Run with: npx playwright test tests/e2e/laptop-grid.spec.ts
 * (Requires Playwright installed locally: npm i -D @playwright/test && npx playwright install chromium)
 */
import { test, expect, type Page } from '@playwright/test';

const BASE_URL = process.env.BASE_URL ?? 'https://jangamavaani.theskeletondoctorai.workers.dev';

async function joinRoom(page: Page, name: string, code: string) {
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.fill('#name', name);
  const digits = code.split('');
  const boxes = page.locator('#otpGroup .otp-box');
  for (let i = 0; i < 4; i++) {
    await boxes.nth(i).fill(digits[i]);
  }
  await page.click('#join');
  await page.waitForSelector('body.in-room #grid', { timeout: 15_000 });
}

async function assertAllTilesContainedAboveDock(page: Page, expectedPeers: number) {
  await page.waitForFunction(
    (n) => document.querySelectorAll('#grid .tile').length === n,
    expectedPeers,
    { timeout: 15_000 }
  );

  const metrics = await page.evaluate(() => {
    const dock = document.getElementById('floatingCallDock')!.getBoundingClientRect();
    const stage = document.getElementById('stage')!.getBoundingClientRect();
    const tiles = Array.from(document.querySelectorAll<HTMLElement>('#grid .tile')).map((el) => {
      const r = el.getBoundingClientRect();
      return {
        id: el.dataset.id ?? '',
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      };
    });
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
      dockTop: dock.top,
      stageBottom: stage.bottom,
      contourState: document.getElementById('contourBackdrop')?.dataset.contourState ?? '',
      snowState: document.getElementById('holidaySnowCanvas')?.dataset.snowState ?? '',
      tiles,
    };
  });

  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth);
  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight);
  expect(metrics.stageBottom).toBeLessThanOrEqual(metrics.dockTop);
  expect(metrics.contourState).toBe('paused');
  expect(metrics.snowState).not.toBe('running');
  expect(metrics.tiles).toHaveLength(expectedPeers);

  for (const tile of metrics.tiles) {
    expect(tile.bottom, `tile ${tile.id} clipped behind dock`).toBeLessThanOrEqual(metrics.dockTop);
    expect(tile.height, `tile ${tile.id} height`).toBeGreaterThanOrEqual(120);
    expect(tile.width, `tile ${tile.id} width`).toBeGreaterThanOrEqual(200);
    expect(tile.top, `tile ${tile.id} top`).toBeGreaterThanOrEqual(0);
    expect(tile.right, `tile ${tile.id} right`).toBeLessThanOrEqual(metrics.innerWidth);
  }
}

test('3 peers fit cleanly above dock on 1280×720 and 1440×900', async ({ browser }) => {
  const code = String(2000 + Math.floor(Math.random() * 6999));
  const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const ctx3 = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  try {
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();
    const p3 = await ctx3.newPage();
    await joinRoom(p1, 'Peer One', code);
    await joinRoom(p2, 'Peer Two', code);
    await joinRoom(p3, 'Peer Three', code);

    await assertAllTilesContainedAboveDock(p1, 3);

    await p1.setViewportSize({ width: 1440, height: 900 });
    await assertAllTilesContainedAboveDock(p1, 3);
  } finally {
    await Promise.all([ctx1.close(), ctx2.close(), ctx3.close()]);
  }
});

test('4 peers fit cleanly above dock in 2×2 on 1280×720', async ({ browser }) => {
  const code = String(2000 + Math.floor(Math.random() * 6999));
  const ctxs = await Promise.all(
    Array.from({ length: 4 }, () => browser.newContext({ viewport: { width: 1280, height: 720 } }))
  );
  try {
    const pages = await Promise.all(ctxs.map((c) => c.newPage()));
    for (let i = 0; i < pages.length; i++) {
      await joinRoom(pages[i], `Peer ${i + 1}`, code);
    }
    await assertAllTilesContainedAboveDock(pages[0], 4);
  } finally {
    await Promise.all(ctxs.map((c) => c.close()));
  }
});
