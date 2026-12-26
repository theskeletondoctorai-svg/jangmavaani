export type PaperStock =
  | 'SILVER-HALIDE'
  | 'NOIR-DITHER'
  | 'NEWSPRINT'
  | 'CHARCOAL-EDGE'
  | 'XRAY-NEGATIVE'
  | 'SCANLINE-CRT'
  | 'CYAN-THERMAL'
  | 'MINT-PHOSPHOR'
  | 'CAD-WIREFRAME';

export const PAPER_STOCKS: ReadonlyArray<{
  id: PaperStock;
  label: string;
  desc: string;
  ink: string;
}> = [
  { id: 'SILVER-HALIDE', label: 'Silver Noir', desc: 'Leica B&W duotone', ink: '#EEF2F6' },
  { id: 'NOIR-DITHER', label: 'Ink Dither', desc: '1-bit B&W Atkinson', ink: '#EEF2F6' },
  { id: 'NEWSPRINT', label: 'Halftone Press', desc: 'B&W 4×4 dot matrix', ink: '#EEF2F6' },
  { id: 'CHARCOAL-EDGE', label: 'Pencil Sketch', desc: 'B&W Sobel contour', ink: '#EEF2F6' },
  { id: 'XRAY-NEGATIVE', label: 'Film Negative', desc: 'Inverted mono X-ray', ink: '#EEF2F6' },
  { id: 'SCANLINE-CRT', label: 'CRT Mono', desc: 'B&W scanline grain', ink: '#EEF2F6' },
];

const BG_RGB: readonly [number, number, number] = [6, 8, 11];
const STOCK_RGB: Record<PaperStock, readonly [number, number, number]> = {
  'SILVER-HALIDE': [238, 242, 246],
  'NOIR-DITHER': [238, 242, 246],
  NEWSPRINT: [238, 242, 246],
  'CHARCOAL-EDGE': [238, 242, 246],
  'XRAY-NEGATIVE': [238, 242, 246],
  'SCANLINE-CRT': [238, 242, 246],
  'CYAN-THERMAL': [56, 189, 248],
  'MINT-PHOSPHOR': [0, 240, 160],
  'CAD-WIREFRAME': [56, 189, 248],
};

const BAYER_4X4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

const FRAME_W = 320;
const FRAME_H = 240;

function drawCoverSource(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  mirror: boolean
): void {
  const sw =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
        ? source.naturalWidth
        : source.width;
  const sh =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
        ? source.naturalHeight
        : source.height;
  if (!sw || !sh) return;

  const targetRatio = w / h;
  const srcRatio = sw / sh;
  let sx = 0;
  let sy = 0;
  let cropW = sw;
  let cropH = sh;

  if (srcRatio > targetRatio) {
    cropW = sh * targetRatio;
    sx = (sw - cropW) * 0.5;
  } else {
    cropH = sw / targetRatio;
    sy = (sh - cropH) * 0.5;
  }

  ctx.save();
  if (mirror) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(source, sx, sy, cropW, cropH, 0, 0, w, h);
  ctx.restore();
}

export function renderDitheredFrame(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  outCanvas: HTMLCanvasElement,
  stock: PaperStock,
  mirror: boolean
): void {
  if (outCanvas.width !== FRAME_W) outCanvas.width = FRAME_W;
  if (outCanvas.height !== FRAME_H) outCanvas.height = FRAME_H;
  const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  drawCoverSource(source, ctx, FRAME_W, FRAME_H, mirror);
  const img = ctx.getImageData(0, 0, FRAME_W, FRAME_H);
  const data = img.data;
  const luma = new Float32Array(FRAME_W * FRAME_H);

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    luma[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }

  const [ir, ig, ib] = STOCK_RGB[stock];
  const [br, bg, bb] = BG_RGB;

  if (stock === 'CYAN-THERMAL' || stock === 'NOIR-DITHER') {
    // 1-bit Atkinson error diffusion
    for (let y = 0; y < FRAME_H; y++) {
      for (let x = 0; x < FRAME_W; x++) {
        const idx = y * FRAME_W + x;
        const oldVal = luma[idx];
        const newVal = oldVal >= 124 ? 255 : 0;
        const err = (oldVal - newVal) / 8;
        luma[idx] = newVal;
        if (x + 1 < FRAME_W) luma[idx + 1] += err;
        if (x + 2 < FRAME_W) luma[idx + 2] += err;
        if (y + 1 < FRAME_H) {
          if (x - 1 >= 0) luma[idx + FRAME_W - 1] += err;
          luma[idx + FRAME_W] += err;
          if (x + 1 < FRAME_W) luma[idx + FRAME_W + 1] += err;
        }
        if (y + 2 < FRAME_H) luma[idx + FRAME_W * 2] += err;
      }
    }
    for (let p = 0, i = 0; p < luma.length; p++, i += 4) {
      const on = luma[p] > 127;
      data[i] = on ? ir : br;
      data[i + 1] = on ? ig : bg;
      data[i + 2] = on ? ib : bb;
      data[i + 3] = 255;
    }
  } else if (stock === 'MINT-PHOSPHOR' || stock === 'NEWSPRINT') {
    // Ordered 4x4 Bayer halftone dot matrix
    for (let y = 0; y < FRAME_H; y++) {
      for (let x = 0; x < FRAME_W; x++) {
        const p = y * FRAME_W + x;
        const i = p * 4;
        const threshold = ((BAYER_4X4[y & 3][x & 3] + 0.5) / 16) * 255;
        const on = luma[p] > threshold;
        data[i] = on ? ir : br;
        data[i + 1] = on ? ig : bg;
        data[i + 2] = on ? ib : bb;
        data[i + 3] = 255;
      }
    }
  } else if (stock === 'SILVER-HALIDE') {
    // High-contrast Leica monochrome duotone with crisp S-curve + optical vignette
    const cx = FRAME_W * 0.5;
    const cy = FRAME_H * 0.5;
    const maxDist = Math.hypot(cx, cy);
    for (let y = 0; y < FRAME_H; y++) {
      for (let x = 0; x < FRAME_W; x++) {
        const p = y * FRAME_W + x;
        const i = p * 4;
        const norm = Math.max(0, Math.min(1, luma[p] / 255));
        const scurve = norm < 0.5 ? 2 * norm * norm : 1 - Math.pow(-2 * norm + 2, 2) / 2;
        const dist = Math.hypot(x - cx, y - cy) / maxDist;
        const vignette = 1 - Math.max(0, dist - 0.35) * 0.45;
        const contrast = Math.max(0, Math.min(1, scurve * vignette));
        data[i] = Math.round(br + (ir - br) * contrast);
        data[i + 1] = Math.round(bg + (ig - bg) * contrast);
        data[i + 2] = Math.round(bb + (ib - bb) * contrast);
        data[i + 3] = 255;
      }
    }
  } else if (stock === 'XRAY-NEGATIVE') {
    // High-contrast inverted monochrome silver negative
    for (let p = 0, i = 0; p < luma.length; p++, i += 4) {
      const inv = 1 - Math.max(0, Math.min(1, luma[p] / 255));
      const contrast = Math.pow(inv, 1.35);
      data[i] = Math.round(br + (ir - br) * contrast);
      data[i + 1] = Math.round(bg + (ig - bg) * contrast);
      data[i + 2] = Math.round(bb + (ib - bb) * contrast);
      data[i + 3] = 255;
    }
  } else if (stock === 'SCANLINE-CRT') {
    // B&W CRT raster scanlines + deterministic analog silver grain
    for (let y = 0; y < FRAME_H; y++) {
      const scanGain = y % 3 === 0 ? 0.62 : 1.06;
      for (let x = 0; x < FRAME_W; x++) {
        const p = y * FRAME_W + x;
        const i = p * 4;
        const noise = (((x * 374761393 + y * 668265263) ^ (x * y)) & 31) - 16;
        const norm = Math.max(0, Math.min(1, ((luma[p] + noise) / 255) * scanGain));
        const val = norm < 0.5 ? 2 * norm * norm : 1 - Math.pow(-2 * norm + 2, 2) / 2;
        data[i] = Math.round(br + (ir - br) * val);
        data[i + 1] = Math.round(bg + (ig - bg) * val);
        data[i + 2] = Math.round(bb + (ib - bb) * val);
        data[i + 3] = 255;
      }
    }
  } else {
    // CAD-WIREFRAME & CHARCOAL-EDGE: Sobel edge-detection contour portrait
    const isSketch = stock === 'CHARCOAL-EDGE';
    for (let y = 0; y < FRAME_H; y++) {
      for (let x = 0; x < FRAME_W; x++) {
        const p = y * FRAME_W + x;
        const i = p * 4;
        if (x === 0 || y === 0 || x === FRAME_W - 1 || y === FRAME_H - 1) {
          data[i] = br;
          data[i + 1] = bg;
          data[i + 2] = bb;
          data[i + 3] = 255;
          continue;
        }
        const tl = luma[(y - 1) * FRAME_W + (x - 1)];
        const tc = luma[(y - 1) * FRAME_W + x];
        const tr = luma[(y - 1) * FRAME_W + (x + 1)];
        const ml = luma[y * FRAME_W + (x - 1)];
        const mr = luma[y * FRAME_W + (x + 1)];
        const bl = luma[(y + 1) * FRAME_W + (x - 1)];
        const bc = luma[(y + 1) * FRAME_W + x];
        const brp = luma[(y + 1) * FRAME_W + (x + 1)];

        const gx = -tl + tr - 2 * ml + 2 * mr - bl + brp;
        const gy = -tl - 2 * tc - tr + bl + 2 * bc + brp;
        const mag = Math.min(1, Math.hypot(gx, gy) / 240);
        const aux = isSketch
          ? (luma[p] / 255) * 0.24
          : x % 32 === 0 || y % 32 === 0
            ? 0.12
            : 0;
        const mix = Math.min(1, Math.max(mag > 0.16 ? mag : 0, aux));

        data[i] = Math.round(br + (ir - br) * mix);
        data[i + 1] = Math.round(bg + (ig - bg) * mix);
        data[i + 2] = Math.round(bb + (ib - bb) * mix);
        data[i + 3] = 255;
      }
    }
  }

  ctx.putImageData(img, 0, 0);
}

export function composeThermalReceipt(
  frames: HTMLCanvasElement[],
  stock: PaperStock | string,
  rawCaption: string
): HTMLCanvasElement {
  const caption = rawCaption.trim().slice(0, 32);
  const shots = frames.slice(0, 3);
  const w = 440;
  const padX = 24;
  const tooth = 10;
  const headerH = 82;
  const frameDrawW = w - padX * 2;
  const frameDrawH = Math.round((frameDrawW * FRAME_H) / FRAME_W);
  const gap = 14;
  const footerH = caption ? 132 : 104;
  const totalH = tooth * 2 + headerH + shots.length * frameDrawH + Math.max(0, shots.length - 1) * gap + footerH;

  const out = document.createElement('canvas');
  out.width = w;
  out.height = totalH;
  const ctx = out.getContext('2d')!;

  const ink =
    stock === 'MINT-PHOSPHOR' || stock === 'NIGHT-VISION'
      ? '#00F0A0'
      : stock === 'CYAN-THERMAL' || stock === 'CAD-WIREFRAME' || stock === 'THERMAL' || stock === 'CYBER-GLITCH'
        ? '#38BDF8'
        : '#EEF2F6';

  // Serrated receipt silhouette
  ctx.clearRect(0, 0, w, totalH);
  ctx.beginPath();
  ctx.moveTo(0, tooth);
  for (let x = 0; x < w; x += 20) {
    ctx.lineTo(x + 10, 0);
    ctx.lineTo(x + 20, tooth);
  }
  ctx.lineTo(w, totalH - tooth);
  for (let x = w; x > 0; x -= 20) {
    ctx.lineTo(x - 10, totalH);
    ctx.lineTo(x - 20, totalH - tooth);
  }
  ctx.closePath();
  ctx.fillStyle = '#06080B';
  ctx.fill();
  ctx.clip();

  // Subtle side hairline border
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, tooth, w - 2, totalH - tooth * 2);

  // Header metadata
  ctx.fillStyle = ink;
  ctx.font = '700 15px "JetBrains Mono Variable", ui-monospace, monospace';
  ctx.textAlign = 'left';
  ctx.fillText('JANGAMAVAANI // THERMAL UNIT', padX, tooth + 30);

  const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  ctx.fillStyle = '#8A909E';
  ctx.font = '400 11px "JetBrains Mono Variable", ui-monospace, monospace';
  ctx.fillText(`${stock} · ${stamp}`, padX, tooth + 50);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(padX, tooth + 64);
  ctx.lineTo(w - padX, tooth + 64);
  ctx.stroke();
  ctx.setLineDash([]);

  // Render snapped frames
  let curY = tooth + headerH;
  shots.forEach((frame, idx) => {
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(padX - 1, curY - 1, frameDrawW + 2, frameDrawH + 2);
    ctx.drawImage(frame, padX, curY, frameDrawW, frameDrawH);

    // Frame index stamp
    ctx.fillStyle = '#06080B';
    ctx.fillRect(padX + 6, curY + 6, 46, 18);
    ctx.fillStyle = ink;
    ctx.font = '700 10px "JetBrains Mono Variable", ui-monospace, monospace';
    ctx.fillText(`0${idx + 1}/${shots.length}`, padX + 12, curY + 19);

    curY += frameDrawH + gap;
  });

  // Caption (strictly rendered via fillText)
  let footerY = curY + 10;
  if (caption) {
    ctx.fillStyle = '#F2F1ED';
    ctx.font = '600 15px "Plus Jakarta Sans Variable", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(caption, w / 2, footerY + 14, frameDrawW);
    footerY += 30;
  }

  // Barcode stripes
  const barY = footerY + 8;
  const seedStr = `${stamp}-${stock}-${shots.length}`;
  let bx = padX;
  let si = 0;
  ctx.fillStyle = ink;
  while (bx < w - padX - 4) {
    const code = seedStr.charCodeAt(si % seedStr.length);
    const bw = (code % 3) + 1;
    const gapW = ((code >> 2) % 3) + 2;
    ctx.fillRect(bx, barY, bw, 28);
    bx += bw + gapW;
    si++;
  }

  // Footer stamp
  ctx.fillStyle = '#38BDF8';
  ctx.font = '700 11px "JetBrains Mono Variable", ui-monospace, monospace';
  ctx.textAlign = 'left';
  ctx.fillText('EPHEMERAL CONTACT PRINT', padX, barY + 46);
  ctx.textAlign = 'right';
  ctx.fillText('BY ASH', w - padX, barY + 46);

  return out;
}

export function compressWallStrip(receiptCanvas: HTMLCanvasElement): string {
  const targetW = 240;
  const targetH = Math.round((receiptCanvas.height * targetW) / receiptCanvas.width);
  const scaled = document.createElement('canvas');
  scaled.width = targetW;
  scaled.height = targetH;
  const ctx = scaled.getContext('2d')!;
  ctx.drawImage(receiptCanvas, 0, 0, targetW, targetH);

  for (const q of [0.72, 0.56, 0.42, 0.3]) {
    const url = scaled.toDataURL('image/webp', q);
    if (url.startsWith('data:image/webp;base64,') && url.length <= 28_672) {
      return url;
    }
  }
  const pngUrl = scaled.toDataURL('image/png');
  if (pngUrl.length <= 28_672) return pngUrl;

  // Ultra-compact fallback dimensions if browser lacks WebP encoding
  const tiny = document.createElement('canvas');
  tiny.width = 160;
  tiny.height = Math.round((receiptCanvas.height * 160) / receiptCanvas.width);
  tiny.getContext('2d')!.drawImage(receiptCanvas, 0, 0, tiny.width, tiny.height);
  return tiny.toDataURL('image/png');
}
