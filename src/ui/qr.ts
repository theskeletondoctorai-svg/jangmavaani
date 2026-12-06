import qrcode from 'qrcode-generator';

/**
 * Generates a crisp, high-contrast inline SVG QR code element (lazy-loaded chunk).
 */
export function renderQrSvg(url: string): SVGSVGElement {
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();

  const count = qr.getModuleCount();
  const pad = 4;
  const viewBoxSize = count + pad * 2;
  const ns = 'http://www.w3.org/2000/svg';

  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${viewBoxSize} ${viewBoxSize}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Room invite QR code');
  svg.classList.add('qr-svg');

  const bg = document.createElementNS(ns, 'rect');
  bg.setAttribute('width', String(viewBoxSize));
  bg.setAttribute('height', String(viewBoxSize));
  bg.setAttribute('rx', '1.5');
  bg.setAttribute('fill', '#F1F3F5');
  svg.appendChild(bg);

  let d = '';
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) {
        d += `M${c + pad},${r + pad}h1v1h-1z`;
      }
    }
  }
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#090A0D');
  svg.appendChild(path);

  return svg;
}

export async function createPass(code: string): Promise<File> {
  if (!/^\d{4}$/.test(code))
    throw new Error('A four-digit room code is required.');
  await document.fonts.load('500 120px "JetBrains Mono Variable"');
  const url = new URL('/', location.origin);
  url.searchParams.set('code', code);
  const qr = qrcode(0, 'M');
  qr.addData(url.href);
  qr.make();
  const c = document.createElement('canvas');
  c.width = 1080;
  c.height = 1350;
  const g = c.getContext('2d');
  if (!g) throw new Error('Canvas is unavailable.');
  const text = (
    value: string,
    x: number,
    y: number,
    size: number,
    color: string,
    weight = 500
  ) => {
    g.font = weight + ' ' + size + 'px "JetBrains Mono Variable",monospace';
    g.fillStyle = color;
    g.fillText(value, x, y);
  };
  g.fillStyle = '#06080b';
  g.fillRect(0, 0, 1080, 1350);
  g.fillStyle = '#293139';
  for (let y = 32; y < 1320; y += 20)
    for (let x = 32; x < 1050; x += 20) g.fillRect(x, y, 2, 2);
  g.strokeStyle = '#52636d';
  g.lineWidth = 2;
  g.strokeRect(36, 36, 1008, 1278);
  for (const [x, y] of [
    [36, 36],
    [1044, 36],
    [36, 1314],
    [1044, 1314],
  ]) {
    g.fillStyle = '#58d9ef';
    g.fillRect(x - 10, y - 1, 20, 2);
    g.fillRect(x - 1, y - 10, 2, 20);
  }
  text('JANGAMAVAANI', 82, 121, 36, '#edf2f6', 700);
  text('TX–04 / TELEMETRY', 731, 114, 19, '#9aaeb8');
  g.fillStyle = '#56d9ef';
  g.fillRect(82, 172, 916, 3);
  text('PRIVATE ROOM  /  SYNC PASS', 82, 264, 26, '#62d8eb');
  text(code.split('').join(' '), 75, 472, 141, '#eef2f6', 600);
  text('SCAN TO CONNECT', 82, 576, 23, '#bdccd5');
  const count = qr.getModuleCount(),
    unit = Math.floor(480 / (count + 8)),
    side = (count + 8) * unit;
  const x = 82,
    y = 624;
  g.fillStyle = '#ffffff';
  g.fillRect(x, y, side, side);
  g.fillStyle = '#05080a';
  for (let row = 0; row < count; row++)
    for (let col = 0; col < count; col++)
      if (qr.isDark(row, col))
        g.fillRect(x + (col + 4) * unit, y + (row + 4) * unit, unit, unit);
  text('SIGNAL STUDIO BY ASH', 610, 721, 23, '#eef2f6');
  text('P2P / WEBRTC', 610, 774, 22, '#93a6b0');
  text('15 MIN IDLE TTL', 610, 819, 22, '#93a6b0');
  for (let i = 0; i < 46; i++) {
    g.fillStyle = i % 3 ? '#4d8090' : '#56d9ef';
    g.fillRect(610 + i * 7, 934, 3, 18 + ((i * 29) % 67));
  }
  g.fillStyle = '#394951';
  g.fillRect(82, 1162, 916, 2);
  text(
    'ISSUED  ' +
      new Date().toISOString().replace('T', ' ').slice(0, 19) +
      ' UTC',
    82,
    1238,
    21,
    '#a9bac4'
  );
  const blob = await new Promise<Blob>((resolve, reject) =>
    c.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('PNG export failed.'))),
      'image/png'
    )
  );
  return new File([blob], 'jangamavaani-' + code + '-sync-pass.png', {
    type: 'image/png',
  });
}

export async function sharePass(file: File) {
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Jangamavaani Sync Pass' });
      return;
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file),
    a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
