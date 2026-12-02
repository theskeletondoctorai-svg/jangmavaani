import qrcode from 'qrcode-generator';

/**
 * Generates a crisp, high-contrast inline SVG QR code element for a 4-digit room deep link.
 */
export function renderQrSvg(url: string): SVGSVGElement {
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();

  const count = qr.getModuleCount();
  const pad = 2;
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
  bg.setAttribute('fill', '#f4f6fb');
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
  path.setAttribute('fill', '#0A0B0E');
  svg.appendChild(path);

  return svg;
}

export function buildRoomShareUrl(code: string): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('code', code);
  return url.toString();
}

export function parseDeepLinkCode(): string {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('code') ?? params.get('room') ?? '';
  const digits = raw.replace(/\D/g, '');
  return digits.length === 4 ? digits : '';
}
