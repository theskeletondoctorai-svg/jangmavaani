import { ALL_SIGNALS } from '../config/easterEggs.ts';

const CYAN = '#38BDF8';
const WHITE = '#F1F7FC';
const MUTED = '#99AFC2';
const UI = '"Plus Jakarta Sans Variable", sans-serif';
const MONO = '"JetBrains Mono Variable", monospace';
const TAU = Math.PI * 2;
type Pen = CanvasRenderingContext2D;

// Keep titles, hints, rewards, codes and discovery order out of the card data.
export function passportSlots(found: ReadonlySet<string>) {
  return ALL_SIGNALS.map(({ id }, index) => ({
    number: String(index + 1).padStart(2, '0'),
    unlocked: found.has(id),
  }));
}

export function passportCallsign(raw: string): string {
  const clean = raw.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  return Array.from(clean).slice(0, 24).join('').replace(/[0-9]{4,}/g, '••••') || 'Operator';
}

function line(g: Pen, x: number, y: number, endX: number, endY: number, color: string, width = 2) {
  g.strokeStyle = color;
  g.lineWidth = width;
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(endX, endY);
  g.stroke();
}

function ring(g: Pen, r: number, color: string, width = 2) {
  g.beginPath();
  g.arc(0, 0, r, 0, TAU);
  g.strokeStyle = color;
  g.lineWidth = width;
  g.stroke();
}

function lettering(g: Pen, text: string, x: number, y: number, font: string, color: string, max = 928) {
  g.font = font;
  g.fillStyle = color;
  g.fillText(text, x, y, max);
}

function cornerBrackets(g: Pen) {
  for (const x of [36, 1044]) {
    for (const y of [36, 1314]) {
      line(g, x, y, x + (x === 36 ? 40 : -40), y, CYAN, 4);
      line(g, x, y, x, y + (y === 36 ? 40 : -40), CYAN, 4);
    }
  }
}

// The same pulse mark as the studio wordmark, traced entirely in Canvas.
function signalMark(g: Pen, x: number, y: number, scale: number) {
  g.save();
  g.translate(x, y);
  g.scale(scale, scale);
  g.strokeStyle = CYAN;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.lineWidth = 2.6;
  g.beginPath();
  g.moveTo(-19, -3);
  for (const [dx, dy] of [[-14,-3],[-9,-12],[-9,12],[-2,-16],[-2,16],[5,-11],[5,10],[10,-3],[19,-3]]) {
    g.lineTo(dx, dy);
  }
  g.stroke();
  g.restore();
}

function dial(g: Pen) {
  g.save();
  g.translate(823, 329);
  ring(g, 180, '#1E4056');
  ring(g, 137, '#294D62');
  for (let i = 0; i < 100; i++) {
    const major = i % 10 === 0;
    const y = major ? -143 : i % 5 === 0 ? -153 : -160;
    line(g, 0, -170, 0, y, major ? WHITE : '#45758F', major ? 4 : 2);
    g.rotate(TAU / 100);
  }
  const anodized = g.createLinearGradient(-80, -120, 80, 120);
  anodized.addColorStop(0, '#28485D');
  anodized.addColorStop(0.45, '#0F2130');
  anodized.addColorStop(1, '#08121E');
  ring(g, 124, '#4A7995');
  g.fillStyle = anodized;
  g.fill();
  for (let r = 114; r > 78; r -= 5) ring(g, r, '#466A804F', 1.5);
  ring(g, 77, '#477893');
  g.fillStyle = '#06121D';
  g.fill();
  g.shadowColor = CYAN;
  g.shadowBlur = 14;
  signalMark(g, 0, 0, 2.35);
  g.rotate(TAU / 10);
  line(g, 0, -88, 0, -121, CYAN, 9);
  g.restore();
}

function stamp(g: Pen, x: number, y: number, slot: ReturnType<typeof passportSlots>[number]) {
  const { unlocked, number } = slot;
  g.save();
  g.translate(x, y);
  g.beginPath();
  if (g.roundRect) g.roundRect(-108, -86, 216, 172, 18);
  else g.rect(-108, -86, 216, 172);
  g.fillStyle = unlocked ? '#0A2131' : '#0B111A';
  g.fill();
  g.strokeStyle = unlocked ? '#2C89B5' : '#20303E';
  g.lineWidth = 2;
  g.stroke();
  g.translate(0, -20);
  if (unlocked) {
    ring(g, 40, CYAN, 3);
    g.beginPath();
    g.moveTo(-18, 0);
    g.lineTo(-5, 13);
    g.lineTo(19, -14);
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.lineWidth = 6;
    g.stroke();
  } else {
    g.setLineDash([5, 6]);
    ring(g, 40, '#425668');
    g.setLineDash([]);
    g.beginPath();
    g.arc(0, -8, 11, Math.PI, TAU);
    g.lineTo(11, -2);
    g.moveTo(-11, -8);
    g.lineTo(-11, -2);
    if (g.roundRect) g.roundRect(-17, -3, 34, 24, 5);
    else g.rect(-17, -3, 34, 24);
    g.strokeStyle = '#7990A4';
    g.lineWidth = 3.5;
    g.stroke();
  }
  g.textAlign = 'center';
  lettering(g, number + (unlocked ? '  FOUND' : '  LOCKED'), 0, 79, '600 22px ' + MONO, unlocked ? CYAN : MUTED);
  g.restore();
}

export function drawPassport(g: Pen, found: ReadonlySet<string>, callsign: string, site: string) {
  const slots = passportSlots(found);
  const count = slots.filter(s => s.unlocked).length;
  g.save();
  g.fillStyle = '#05070A';
  g.fillRect(0, 0, 1080, 1350);
  const glow = g.createRadialGradient(823, 329, 40, 823, 329, 600);
  glow.addColorStop(0, '#0C334A');
  glow.addColorStop(1, '#05070A00');
  g.fillStyle = glow;
  g.fillRect(0, 0, 1080, 1350);
  cornerBrackets(g);
  signalMark(g, 103, 95, 1.35);
  lettering(g, 'Jangamavaani', 147, 106, '800 34px ' + UI, WHITE);
  g.textAlign = 'right';
  lettering(g, 'TX–04  /  SIGNAL STUDIO', 1004, 103, '600 23px ' + MONO, CYAN);
  g.textAlign = 'left';
  line(g, 76, 138, 1004, 138, '#223747');
  lettering(g, 'Signal', 72, 278, '800 106px ' + UI, WHITE, 550);
  lettering(g, 'Passport', 72, 398, '800 106px ' + UI, CYAN, 550);
  dial(g);
  lettering(g, 'CALLSIGN', 78, 488, '600 24px ' + MONO, MUTED);
  const name = passportCallsign(callsign);
  g.font = '800 58px ' + UI;
  const size = Math.min(58, Math.floor(58 * 924 / Math.max(1, g.measureText(name).width)));
  lettering(g, name, 76, 557, '800 ' + size + 'px ' + UI, WHITE);
  line(g, 76, 604, 1004, 604, '#223747');
  lettering(g, count + ' / ' + slots.length + ' SIGNALS UNLOCKED', 76, 675, '600 35px ' + MONO, WHITE);
  slots.forEach((slot, i) => {
    const start = 712 + i * 37;
    line(g, start, 663, start + 27, 663, slot.unlocked ? CYAN : '#233747', 10);
    stamp(g, 186 + (i % 4) * 236, 809 + Math.floor(i / 4) * 194, slot);
  });
  line(g, 76, 1140, 1004, 1140, '#223747');
  lettering(g, 'Built by Aadil SH (ASH)', 76, 1209, '700 32px ' + UI, WHITE);
  lettering(g, new URL(site).origin, 76, 1268, '600 26px ' + MONO, CYAN);
  g.restore();
}

export async function createPassportPng(found: ReadonlySet<string>, callsign: string): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href;
  if (document.fonts) {
    await Promise.allSettled([
      document.fonts.load('800 58px ' + UI, 'Signal Passport ' + passportCallsign(callsign)),
      document.fonts.load('600 24px ' + MONO, 'TX–04 / SIGNALS UNLOCKED'),
    ]);
  }
  drawPassport(ctx, found, callsign, canonical || location.origin);
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG export failed')), 'image/png');
  });
}

export async function sharePassport(png: Blob): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const filename = 'jangamavaani-signal-passport.png';
  if (navigator.share && navigator.canShare && typeof File !== 'undefined') {
    try {
      const file = new File([png], filename, { type: 'image/png' });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Jangamavaani Signal Passport' });
        return 'shared';
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return 'cancelled';
    }
  }
  const url = URL.createObjectURL(png);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
  return 'downloaded';
}
