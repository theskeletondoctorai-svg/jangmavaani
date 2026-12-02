import qrcode from 'qrcode-generator';

/**
 * Generates a crisp, high-contrast inline SVG QR code element (lazy-loaded chunk).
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
