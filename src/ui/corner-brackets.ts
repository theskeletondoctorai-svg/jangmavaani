/**
 * Reusable 10px technical corner brackets (`M0 0.5H10V10.5`) rotated at the 4 corners.
 * Pure SVG overlays for HUD cards (Room Console, Empty-Stage Invite Card, etc.).
 */

const BRACKET_PATH = 'M0 0.5H10V10.5';
const CORNERS = ['tl', 'tr', 'br', 'bl'] as const;

export function createCornerBrackets(): HTMLDivElement {
  const wrap = document.createElement('div');
  wrap.className = 'corner-brackets';
  wrap.setAttribute('aria-hidden', 'true');

  for (const pos of CORNERS) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 11 11');
    svg.setAttribute('width', '10');
    svg.setAttribute('height', '10');
    svg.setAttribute('class', `cb-mark cb-${pos}`);
    svg.setAttribute('fill', 'none');

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', BRACKET_PATH);
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1');
    svg.appendChild(path);
    wrap.appendChild(svg);
  }
  return wrap;
}

export function mountCornerBrackets(selector: string): void {
  document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
    if (el.querySelector(':scope > .corner-brackets')) return;
    el.classList.add('has-corner-brackets');
    el.appendChild(createCornerBrackets());
  });
}
