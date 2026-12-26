export const ASH_POS_STORAGE_KEY = 'janga_ai_pos';
export const DRAG_THRESHOLD_PX = 6;
export const VIEWPORT_MARGIN_PX = 12;

export interface FloatingCoords {
  x: number;
  y: number;
}

export interface NormalizedPos {
  xRatio: number;
  yRatio: number;
}

export function isDragGesture(startX: number, startY: number, curX: number, curY: number): boolean {
  return Math.hypot(curX - startX, curY - startY) >= DRAG_THRESHOLD_PX;
}

export function clampFloatingPos(
  x: number,
  y: number,
  elWidth: number,
  elHeight: number,
  viewportW: number,
  viewportH: number,
  margin = VIEWPORT_MARGIN_PX,
  bottomSafeExtra = 0
): FloatingCoords {
  const maxX = Math.max(margin, viewportW - elWidth - margin);
  const maxY = Math.max(margin, viewportH - elHeight - margin - bottomSafeExtra);
  return {
    x: Math.round(Math.max(margin, Math.min(maxX, x))),
    y: Math.round(Math.max(margin, Math.min(maxY, y))),
  };
}

export function toNormalizedPos(
  coords: FloatingCoords,
  viewportW: number,
  viewportH: number
): NormalizedPos {
  return {
    xRatio: Math.max(0, Math.min(1, viewportW > 0 ? coords.x / viewportW : 0.9)),
    yRatio: Math.max(0, Math.min(1, viewportH > 0 ? coords.y / viewportH : 0.8)),
  };
}

export function fromNormalizedPos(
  norm: NormalizedPos | null,
  elWidth: number,
  elHeight: number,
  viewportW: number,
  viewportH: number
): FloatingCoords {
  if (!norm || !Number.isFinite(norm.xRatio) || !Number.isFinite(norm.yRatio)) {
    // Default start position: bottom-right cleanly above main dock (never overlapping Leave)
    return clampFloatingPos(
      viewportW - elWidth - 18,
      viewportH - elHeight - 96,
      elWidth,
      elHeight,
      viewportW,
      viewportH
    );
  }
  return clampFloatingPos(
    norm.xRatio * viewportW,
    norm.yRatio * viewportH,
    elWidth,
    elHeight,
    viewportW,
    viewportH
  );
}

export function computePanelAnchor(
  orb: FloatingCoords,
  orbW: number,
  orbH: number,
  panelW: number,
  panelH: number,
  viewportW: number,
  viewportH: number
): FloatingCoords {
  // Prefer anchoring above and aligned to the right edge of the orb
  let x = orb.x + orbW - panelW;
  let y = orb.y - panelH - 12;
  if (y < VIEWPORT_MARGIN_PX) {
    // Not enough space above -> place below orb
    y = orb.y + orbH + 12;
  }
  if (x < VIEWPORT_MARGIN_PX) {
    x = orb.x;
  }
  return clampFloatingPos(x, y, panelW, panelH, viewportW, viewportH, VIEWPORT_MARGIN_PX);
}

export function loadSavedAshPos(): NormalizedPos | null {
  try {
    const raw = localStorage.getItem(ASH_POS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<NormalizedPos>;
    if (typeof parsed.xRatio === 'number' && typeof parsed.yRatio === 'number') {
      return {
        xRatio: Math.max(0, Math.min(1, parsed.xRatio)),
        yRatio: Math.max(0, Math.min(1, parsed.yRatio)),
      };
    }
  } catch {}
  return null;
}

export function saveAshPos(norm: NormalizedPos): void {
  try {
    localStorage.setItem(ASH_POS_STORAGE_KEY, JSON.stringify(norm));
  } catch {}
}

/**
 * Attaches Pointer Events drag-anywhere behavior to a fixed floating orb/pill:
 * - Movement < 6px triggers `onTap()`
 * - Movement >= 6px repositions cleanly without triggering `onTap()`
 * - Clamps strictly inside viewport on drag & window.resize
 * - Persists normalized coordinates in localStorage (`janga_ai_pos`)
 */
export function makeDraggableOrb(
  orbEl: HTMLElement,
  opts: {
    onTap: () => void;
    onMove?: (coords: FloatingCoords) => void;
  }
): { getPos: () => FloatingCoords; reposition: () => void } {
  let coords: FloatingCoords = { x: 0, y: 0 };
  let norm: NormalizedPos | null = loadSavedAshPos();

  const apply = (next: FloatingCoords) => {
    coords = next;
    orbEl.style.left = `${next.x}px`;
    orbEl.style.top = `${next.y}px`;
    orbEl.style.right = 'auto';
    orbEl.style.bottom = 'auto';
    opts.onMove?.(next);
  };

  const reposition = () => {
    const rect = orbEl.getBoundingClientRect();
    const w = rect.width || 68;
    const h = rect.height || 44;
    const next = fromNormalizedPos(norm, w, h, window.innerWidth, window.innerHeight);
    apply(next);
  };

  reposition();

  let pointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let originX = 0;
  let originY = 0;
  let dragged = false;
  let lastPointerTapTs = -Infinity;

  orbEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    pointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    const rect = orbEl.getBoundingClientRect();
    originX = rect.left;
    originY = rect.top;
    dragged = false;
    try {
      orbEl.setPointerCapture?.(e.pointerId);
    } catch {}
    orbEl.classList.add('is-dragging');
  });

  orbEl.addEventListener('pointermove', (e) => {
    if (pointerId !== e.pointerId) return;
    if (!dragged && isDragGesture(startX, startY, e.clientX, e.clientY)) {
      dragged = true;
    }
    if (!dragged) return;
    const rect = orbEl.getBoundingClientRect();
    const next = clampFloatingPos(
      originX + (e.clientX - startX),
      originY + (e.clientY - startY),
      rect.width || 68,
      rect.height || 44,
      window.innerWidth,
      window.innerHeight
    );
    apply(next);
  });

  const endPointer = (e: PointerEvent, cancelled = false) => {
    if (pointerId !== e.pointerId) return;
    pointerId = null;
    orbEl.classList.remove('is-dragging');
    if (dragged) {
      norm = toNormalizedPos(coords, window.innerWidth, window.innerHeight);
      saveAshPos(norm);
    } else if (!cancelled) {
      lastPointerTapTs = performance.now();
      opts.onTap();
    }
    dragged = false;
  };

  orbEl.addEventListener('pointerup', (e) => endPointer(e, false));
  orbEl.addEventListener('pointercancel', (e) => endPointer(e, true));

  // Suppress duplicate synthetic click after pointerup; allow keyboard Enter/Space (detail===0)
  orbEl.addEventListener('click', (e) => {
    if (performance.now() - lastPointerTapTs < 350) {
      e.preventDefault();
      return;
    }
    if (e.detail === 0) {
      opts.onTap();
    } else {
      e.preventDefault();
    }
  });

  window.addEventListener('resize', reposition);

  return {
    getPos: () => coords,
    reposition,
  };
}

/**
 * Allows dragging an expanded floating panel by its header bar on desktop/touch,
 * ignoring interactive controls inside the header.
 */
export function makeDraggablePanelHandle(panelEl: HTMLElement, handleEl: HTMLElement): void {
  let pointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let originX = 0;
  let originY = 0;

  handleEl.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('button, a, input, select, textarea')) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    pointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    const rect = panelEl.getBoundingClientRect();
    originX = rect.left;
    originY = rect.top;
    try {
      handleEl.setPointerCapture?.(e.pointerId);
    } catch {}
    panelEl.classList.add('is-dragging');
  });

  handleEl.addEventListener('pointermove', (e) => {
    if (pointerId !== e.pointerId) return;
    const rect = panelEl.getBoundingClientRect();
    const clamped = clampFloatingPos(
      originX + (e.clientX - startX),
      originY + (e.clientY - startY),
      rect.width || 340,
      rect.height || 440,
      window.innerWidth,
      window.innerHeight
    );
    panelEl.style.left = `${clamped.x}px`;
    panelEl.style.top = `${clamped.y}px`;
    panelEl.style.right = 'auto';
    panelEl.style.bottom = 'auto';
  });

  const end = (e: PointerEvent) => {
    if (pointerId !== e.pointerId) return;
    pointerId = null;
    panelEl.classList.remove('is-dragging');
  };
  handleEl.addEventListener('pointerup', end);
  handleEl.addEventListener('pointercancel', end);

  window.addEventListener('resize', () => {
    if (panelEl.classList.contains('hidden')) return;
    const rect = panelEl.getBoundingClientRect();
    const clamped = clampFloatingPos(
      rect.left,
      rect.top,
      rect.width || 340,
      rect.height || 440,
      window.innerWidth,
      window.innerHeight
    );
    panelEl.style.left = `${clamped.x}px`;
    panelEl.style.top = `${clamped.y}px`;
  });
}
