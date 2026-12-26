import { element, button, panel } from './instrument-panel';
import { composeThermalReceipt, renderDitheredFrame } from './thermal-dither';
import { sendPrint } from './send-print';
import { synth } from '../audio/synth';
import type { BlueprintShape, BlueprintTemplate, Pen, ShapeKind } from '../../worker/stage-protocol';
import type { RoomRtcEngine } from '../net/rtc';

const colors = {
  cyan: '#38BDF8',
  mint: '#00F0A0',
  chalk: '#EEF2F6',
  eraser: '#06080B',
};

type ToolKind = 'pen' | ShapeKind | 'eraser';

const TOOL_SPECS: ReadonlyArray<{ id: ToolKind; label: string; key: string }> = [
  { id: 'pen', label: 'Pen', key: 'P' },
  { id: 'line', label: 'Line', key: 'L' },
  { id: 'arrow', label: 'Arrow', key: 'A' },
  { id: 'rect', label: 'Rect', key: 'R' },
  { id: 'circle', label: 'Circle', key: 'O' },
  { id: 'text', label: 'Text', key: 'T' },
  { id: 'sticky', label: 'Sticky', key: 'S' },
  { id: 'eraser', label: 'Eraser', key: 'E' },
];

export interface BlueprintBoardOptions {
  secretBanner?: string;
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    const candidate = current ? `${current} ${w}` : w;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 6);
}

function drawShapePrimitive(ctx: CanvasRenderingContext2D, sh: Omit<BlueprintShape, 'owner'>): void {
  const color = colors[sh.pen] ?? colors.cyan;
  const x1 = (sh.x1 * 800) / 1024;
  const y1 = (sh.y1 * 600) / 1024;
  const x2 = (sh.x2 * 800) / 1024;
  const y2 = (sh.y2 * 600) / 1024;

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (sh.kind === 'line') {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  } else if (sh.kind === 'arrow') {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = 14;
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.stroke();
  } else if (sh.kind === 'rect') {
    const left = Math.min(x1, x2);
    const top = Math.min(y1, y2);
    ctx.strokeRect(left, top, Math.abs(x2 - x1), Math.abs(y2 - y1));
  } else if (sh.kind === 'circle') {
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const rx = Math.max(4, Math.abs(x2 - x1) / 2);
    const ry = Math.max(4, Math.abs(y2 - y1) / 2);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (sh.kind === 'text' && sh.text) {
    ctx.font = '600 18px "Plus Jakarta Sans Variable", system-ui, sans-serif';
    ctx.textBaseline = 'top';
    const lines = wrapTextLines(ctx, sh.text, 280);
    lines.forEach((line, idx) => ctx.fillText(line, x1, y1 + idx * 23));
  } else if (sh.kind === 'sticky' && sh.text) {
    const cardW = 196;
    ctx.font = '500 15px "Plus Jakarta Sans Variable", system-ui, sans-serif';
    const lines = wrapTextLines(ctx, sh.text, cardW - 24);
    const cardH = Math.max(76, 30 + lines.length * 20);
    const left = Math.min(x1, 800 - cardW - 10);
    const top = Math.min(y1, 600 - cardH - 10);

    ctx.fillStyle = '#0d1520';
    ctx.fillRect(left, top, cardW, cardH);
    ctx.fillStyle = color;
    ctx.fillRect(left, top, cardW, 6);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(left, top, cardW, cardH);

    ctx.fillStyle = '#EEF2F6';
    ctx.textBaseline = 'top';
    lines.forEach((line, idx) => ctx.fillText(line, left + 12, top + 16 + idx * 20));
  }
  ctx.restore();
}

function drawTemplateGuides(ctx: CanvasRenderingContext2D, template: BlueprintTemplate): void {
  ctx.fillStyle = '#06080B';
  ctx.fillRect(0, 0, 800, 600);
  ctx.lineWidth = 1;
  for (let i = 0; i <= 800; i += 10) {
    ctx.strokeStyle = i % 50 === 0 ? '#253747' : '#12212B';
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 600);
    if (i <= 600) {
      ctx.moveTo(0, i);
      ctx.lineTo(800, i);
    }
    ctx.stroke();
  }

  ctx.save();
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.36)';
  ctx.fillStyle = 'rgba(56, 189, 248, 0.65)';
  ctx.font = '600 13px "JetBrains Mono Variable", monospace';
  if (template === 'mindmap') {
    ctx.lineWidth = 1.5;
    ctx.strokeRect(320, 255, 160, 90);
    ctx.fillText('CORE IDEA', 362, 304);
    for (const [bx, by] of [[150, 120], [650, 120], [150, 480], [650, 480]] as const) {
      ctx.beginPath();
      ctx.moveTo(400, 300);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.strokeRect(bx - 75, by - 28, 150, 56);
    }
  } else if (template === 'compare') {
    ctx.beginPath();
    ctx.moveTo(400, 20);
    ctx.lineTo(400, 580);
    ctx.moveTo(20, 68);
    ctx.lineTo(780, 68);
    ctx.stroke();
    ctx.fillText('OPTION A · PROS', 120, 48);
    ctx.fillText('OPTION B · CONS', 520, 48);
  } else if (template === 'pictionary') {
    ctx.strokeStyle = 'rgba(0, 240, 160, 0.42)';
    ctx.lineWidth = 2;
    ctx.strokeRect(18, 18, 764, 564);
    ctx.fillStyle = 'rgba(0, 240, 160, 0.72)';
    ctx.fillText('DRAW & GUESS CANVAS', 30, 42);
  }
  ctx.restore();
}

export function openBoard(rtc: RoomRtcEngine, options?: BlueprintBoardOptions): void {
  const existing = document.querySelector<HTMLDialogElement>('dialog.blueprint-dialog');
  if (existing) {
    if (!existing.open) existing.showModal();
    return;
  }

  const dialog = panel('Vector Blueprint');
  dialog.classList.add('blueprint-dialog');

  const secretEl = element('div');
  secretEl.className = 'bp-secret-banner hidden';
  if (options?.secretBanner) {
    secretEl.textContent = options.secretBanner;
    secretEl.classList.remove('hidden');
  }

  const canvasWrap = element('div');
  canvasWrap.className = 'bp-canvas-wrap';
  const surface = element('canvas');
  surface.width = 800;
  surface.height = 600;
  surface.setAttribute('aria-label', 'Shared blueprint drawing area');
  canvasWrap.append(surface);

  // Floating inline composer for Text Box (T) & Sticky Note (S)
  const textPopover = element('div');
  textPopover.className = 'bp-text-popover hidden';
  const textArea = element('textarea') as HTMLTextAreaElement;
  textArea.rows = 2;
  textArea.maxLength = 140;
  textArea.placeholder = 'Type label or sticky note (Enter to place)…';
  const textPlaceBtn = button('Place', () => commitTextBox());
  const textCancelBtn = button('Cancel', () => closeTextPopover());
  textPopover.append(textArea, textPlaceBtn, textCancelBtn);
  canvasWrap.append(textPopover);

  const ctx = surface.getContext('2d')!;
  const ink = element('canvas');
  ink.width = 800;
  ink.height = 600;
  const g = ink.getContext('2d')!;

  let activeTool: ToolKind = 'pen';
  let activeColor: Exclude<Pen, 'eraser'> = 'cyan';
  let penMode: Pen = 'cyan';
  let previewShape: Omit<BlueprintShape, 'owner'> | null = null;
  let livePoints: number[] = [];
  let cursorPos: { x: number; y: number } | null = null;
  let pendingTextPoint: { x: number; y: number; kind: 'text' | 'sticky' } | null = null;
  const redoStack: Array<{ kind: 'shape'; data: Omit<BlueprintShape, 'owner'> } | { kind: 'stroke'; pen: Pen; points: number[] }> = [];

  const tools = element('div');
  tools.className = 'panel-tools bp-toolbar';
  const toolBtns = new Map<ToolKind, HTMLButtonElement>();
  const colorBtns = new Map<Exclude<Pen, 'eraser'>, HTMLButtonElement>();

  const setActiveTool = (tool: ToolKind) => {
    activeTool = tool;
    penMode = tool === 'eraser' ? 'eraser' : activeColor;
    for (const [k, b] of toolBtns.entries()) b.setAttribute('aria-pressed', String(k === tool));
    surface.style.cursor = tool === 'text' || tool === 'sticky' ? 'text' : 'crosshair';
  };

  for (const spec of TOOL_SPECS) {
    const toolBtn = button(`${spec.label} (${spec.key})`, () => {
      synth.tap();
      setActiveTool(spec.id);
    });
    toolBtn.setAttribute('aria-pressed', String(spec.id === activeTool));
    toolBtns.set(spec.id, toolBtn);
    tools.append(toolBtn);
  }

  const colorBar = element('div');
  colorBar.className = 'panel-tools bp-subbar';
  for (const [cKey, label] of Object.entries({ cyan: 'Cyan', mint: 'Mint', chalk: 'Chalk' })) {
    const key = cKey as Exclude<Pen, 'eraser'>;
    const cBtn = button(label, () => {
      synth.tap();
      activeColor = key;
      if (activeTool === 'eraser') setActiveTool('pen');
      else penMode = activeColor;
      for (const [k, b] of colorBtns.entries()) b.setAttribute('aria-pressed', String(k === activeColor));
    });
    cBtn.setAttribute('aria-pressed', String(key === activeColor));
    colorBtns.set(key, cBtn);
    colorBar.append(cBtn);
  }

  const tplSelect = element('select') as HTMLSelectElement;
  tplSelect.setAttribute('aria-label', 'Canvas template');
  for (const [val, label] of [
    ['grid', 'Template: Millimeter Grid'],
    ['mindmap', 'Template: Study Mind-Map'],
    ['compare', 'Template: 2-Column Compare'],
    ['pictionary', 'Template: Draw & Guess'],
  ]) {
    tplSelect.add(new Option(label, val));
  }
  tplSelect.value = rtc.stage.state.template ?? 'grid';
  tplSelect.onchange = () => {
    rtc.sendWs({ type: 'blueprint:template', template: tplSelect.value });
  };

  const doUndo = () => {
    // Save top item owned by us to local redo stack before server removes it
    const myLastShape = [...(rtc.stage.state.shapes ?? [])].reverse().find((s) => s.owner === rtc.myPeerId);
    const myLastSeg = [...rtc.stage.state.segments].reverse().find((s) => s.owner === rtc.myPeerId);
    if (myLastShape && (!myLastSeg || (myLastShape.seq ?? 0) > (myLastSeg.seq ?? 0))) {
      redoStack.push({ kind: 'shape', data: { ...myLastShape } });
    } else if (myLastSeg) {
      redoStack.push({ kind: 'stroke', pen: myLastSeg.pen, points: [...myLastSeg.points] });
    }
    rtc.sendWs({ type: 'blueprint:undo' });
  };

  const doRedo = () => {
    const item = redoStack.pop();
    if (!item) return;
    if (item.kind === 'shape') {
      rtc.sendWs({ ...item.data, id: crypto.randomUUID().slice(0, 16), type: 'blueprint:shape' });
    } else {
      rtc.sendWs({ id: crypto.randomUUID().slice(0, 16), pen: item.pen, points: item.points, type: 'blueprint:stroke' });
    }
  };

  colorBar.append(
    tplSelect,
    button('Undo', doUndo),
    button('Redo', doRedo),
    button('Clear', () => {
      redoStack.length = 0;
      rtc.sendWs({ type: 'blueprint:clear' });
    })
  );

  function closeTextPopover() {
    pendingTextPoint = null;
    textArea.value = '';
    textPopover.classList.add('hidden');
  }

  function commitTextBox() {
    if (!pendingTextPoint) return;
    const text = textArea.value.trim().slice(0, 140);
    if (text) {
      redoStack.length = 0;
      rtc.sendWs({
        type: 'blueprint:shape',
        id: crypto.randomUUID().slice(0, 16),
        kind: pendingTextPoint.kind,
        pen: activeColor,
        x1: pendingTextPoint.x,
        y1: pendingTextPoint.y,
        x2: pendingTextPoint.x,
        y2: pendingTextPoint.y,
        text,
      });
    }
    closeTextPopover();
  }

  textArea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      commitTextBox();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeTextPopover();
    }
  });

  function renderSmoothPoints(pts: number[], pen: Pen): void {
    if (pts.length < 4) return;
    g.globalCompositeOperation = pen === 'eraser' ? 'destination-out' : 'source-over';
    g.strokeStyle = colors[pen];
    g.lineWidth = pen === 'eraser' ? 24 : 3;
    g.lineCap = g.lineJoin = 'round';
    g.beginPath();
    const x0 = (pts[0] * 800) / 1024;
    const y0 = (pts[1] * 600) / 1024;
    g.moveTo(x0, y0);
    if (pts.length === 4) {
      g.lineTo((pts[2] * 800) / 1024, (pts[3] * 600) / 1024);
    } else {
      for (let i = 2; i < pts.length - 2; i += 2) {
        const cx = (pts[i] * 800) / 1024;
        const cy = (pts[i + 1] * 600) / 1024;
        const nx = (pts[i + 2] * 800) / 1024;
        const ny = (pts[i + 3] * 600) / 1024;
        g.quadraticCurveTo(cx, cy, (cx + nx) / 2, (cy + ny) / 2);
      }
      g.lineTo((pts[pts.length - 2] * 800) / 1024, (pts[pts.length - 1] * 600) / 1024);
    }
    g.stroke();
  }

  function draw() {
    const tpl = rtc.stage.state.template ?? 'grid';
    if (tplSelect.value !== tpl) tplSelect.value = tpl;
    drawTemplateGuides(ctx, tpl);

    g.clearRect(0, 0, 800, 600);
    for (const s of rtc.stage.state.segments) {
      renderSmoothPoints(s.points, s.pen);
    }
    if (livePoints.length >= 4) {
      renderSmoothPoints(livePoints, penMode);
    }
    ctx.drawImage(ink, 0, 0);

    for (const sh of rtc.stage.state.shapes ?? []) {
      drawShapePrimitive(ctx, sh);
    }
    if (previewShape) {
      drawShapePrimitive(ctx, previewShape);
    }

    if (cursorPos) {
      ctx.save();
      ctx.strokeStyle = activeTool === 'eraser' ? '#00F0A0' : 'rgba(56, 189, 248, 0.7)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(cursorPos.x, cursorPos.y, activeTool === 'eraser' ? 12 : 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  let id = '';
  let points: number[] = [];
  let startPt: [number, number] | null = null;
  let pointer = -1;
  let timer = 0;

  function point(e: PointerEvent): [number, number] {
    const r = surface.getBoundingClientRect();
    return [
      Math.round(1024 * Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))),
      Math.round(1024 * Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))),
    ];
  }

  function flush() {
    if (points.length < 4) return;
    rtc.sendWs({ type: 'blueprint:stroke', id, pen: penMode, points });
    points = points.slice(-2);
  }

  surface.onpointerdown = (e) => {
    if (pointer !== -1) return;
    const pt = point(e);
    if (activeTool === 'text' || activeTool === 'sticky') {
      e.preventDefault();
      pendingTextPoint = { x: pt[0], y: pt[1], kind: activeTool };
      textPopover.style.left = `${Math.min(54, Math.max(3, (pt[0] / 1024) * 100))}%`;
      textPopover.style.top = `${Math.min(62, Math.max(4, (pt[1] / 1024) * 100))}%`;
      textPopover.classList.remove('hidden');
      textArea.focus();
      return;
    }

    pointer = e.pointerId;
    surface.setPointerCapture(pointer);
    id = crypto.randomUUID().slice(0, 16);
    redoStack.length = 0;
    startPt = pt;

    if (activeTool === 'pen' || activeTool === 'eraser') {
      if (e.shiftKey && activeTool === 'pen') {
        previewShape = { id, kind: 'line', pen: activeColor, x1: pt[0], y1: pt[1], x2: pt[0], y2: pt[1] };
      } else {
        points = [...pt];
        livePoints = [...pt];
        timer = window.setInterval(flush, 90);
      }
    } else {
      previewShape = { id, kind: activeTool, pen: activeColor, x1: pt[0], y1: pt[1], x2: pt[0], y2: pt[1] };
    }
    draw();
  };

  surface.onpointermove = (e) => {
    const r = surface.getBoundingClientRect();
    cursorPos = {
      x: ((e.clientX - r.left) / Math.max(1, r.width)) * 800,
      y: ((e.clientY - r.top) / Math.max(1, r.height)) * 600,
    };
    if (e.pointerId !== pointer) {
      draw();
      return;
    }
    const pt = point(e);
    if (previewShape && startPt) {
      previewShape.x2 = pt[0];
      previewShape.y2 = pt[1];
    } else {
      if (points.length >= 46) {
        flush();
      }
      points.push(...pt);
      livePoints.push(...pt);
    }
    draw();
  };

  surface.onpointerleave = () => {
    cursorPos = null;
    draw();
  };

  surface.onlostpointercapture = () => {
    clearInterval(timer);
    if (previewShape) {
      const dist = Math.hypot(previewShape.x2 - previewShape.x1, previewShape.y2 - previewShape.y1);
      if (dist >= 8) {
        rtc.sendWs({ ...previewShape, type: 'blueprint:shape' });
      }
      previewShape = null;
    } else {
      flush();
    }
    livePoints = [];
    points = [];
    startPt = null;
    pointer = -1;
    draw();
  };

  surface.onpointerup = (e) => {
    if (e.pointerId === pointer) {
      const pt = point(e);
      if (previewShape) {
        previewShape.x2 = pt[0];
        previewShape.y2 = pt[1];
      } else {
        points.push(...pt);
        livePoints.push(...pt);
      }
      surface.releasePointerCapture(pointer);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (document.activeElement === textArea || document.activeElement === tplSelect) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) doRedo();
      else doUndo();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      doRedo();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const match = TOOL_SPECS.find((t) => t.key.toLowerCase() === e.key.toLowerCase());
    if (match) {
      e.preventDefault();
      setActiveTool(match.id);
    }
  };

  const receipt = element('section');
  const print = button('Print to Thermal Strip', () => {
    cursorPos = null;
    draw();
    const frame = element('canvas');
    renderDitheredFrame(surface, frame, 'SILVER-HALIDE', false);
    const strip = composeThermalReceipt([frame], 'SILVER-HALIDE', 'Vector Blueprint');
    const download = element('a', 'Download PNG');
    download.className = 'btn-glass';
    download.href = strip.toDataURL();
    download.download = 'blueprint-strip.png';
    receipt.replaceChildren(
      strip,
      download,
      button('Send to @friend', () =>
        strip.toBlob((blob) => {
          if (blob) sendPrint(blob);
        })
      )
    );
    receipt.scrollIntoView({ block: 'nearest' });
  });

  const onDrawGuessEvt = (ev: Event) => {
    const detail = (ev as CustomEvent<{ banner?: string }>).detail;
    if (detail?.banner) {
      secretEl.textContent = detail.banner;
      secretEl.classList.remove('hidden');
    } else {
      secretEl.textContent = '';
      secretEl.classList.add('hidden');
    }
  };

  const close = () => dialog.close();
  rtc.stage.addEventListener('change', draw);
  rtc.stage.addEventListener('leave', close);
  rtc.stage.addEventListener('drawguess-banner', onDrawGuessEvt);
  document.addEventListener('keydown', onKeyDown);
  dialog.addEventListener('close', () => {
    clearInterval(timer);
    closeTextPopover();
    rtc.stage.removeEventListener('change', draw);
    rtc.stage.removeEventListener('leave', close);
    rtc.stage.removeEventListener('drawguess-banner', onDrawGuessEvt);
    document.removeEventListener('keydown', onKeyDown);
  });

  dialog.append(secretEl, tools, colorBar, canvasWrap, print, receipt);
  dialog.showModal();
  draw();
}
