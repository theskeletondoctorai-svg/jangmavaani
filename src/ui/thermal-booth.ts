import '../styles/thermal-booth.css';
import { synth } from '../audio/synth';
import type { RoomRtcEngine } from '../net/rtc';
import type { ThermalStrip } from '../../worker/room-protocol';
import {
  PAPER_STOCKS,
  composeThermalReceipt,
  compressWallStrip,
  renderDitheredFrame,
  type PaperStock,
} from './thermal-dither';

interface LocalStrip {
  id: string;
  dataUrl: string;
  blob: Blob;
  caption: string;
  stock: PaperStock;
  wallDataUrl: string;
}

export class ThermalBoothController {
  private rtc: RoomRtcEngine;
  private toast: (msg: string) => void;
  private dialog: HTMLDialogElement;

  private previewCanvas!: HTMLCanvasElement;
  private placeholderEl!: HTMLElement;
  private flashEl!: HTMLElement;
  private countdownEl!: HTMLElement;
  private viewfinderEl!: HTMLElement;
  private fileInput!: HTMLInputElement;
  private lensBtn!: HTMLButtonElement;
  private flipLensBtn!: HTMLButtonElement;
  private snapBtn!: HTMLButtonElement;
  private burstBtn!: HTMLButtonElement;
  private groupSnapBtn!: HTMLButtonElement;
  private captionInput!: HTMLInputElement;
  private stockButtons = new Map<PaperStock, HTMLButtonElement>();

  private extrudeViewport!: HTMLElement;
  private extrudeWrap!: HTMLElement;
  private extrudeImg!: HTMLImageElement;
  private tearBar!: HTMLButtonElement;
  private stripActionsRow!: HTMLElement;
  private liveDownloadBtn!: HTMLButtonElement;
  private liveShareBtn!: HTMLButtonElement;
  private livePostBtn!: HTMLButtonElement;
  private printerStatusEl!: HTMLElement;
  private traySection!: HTMLElement;
  private trayGrid!: HTMLElement;
  private wallSection!: HTMLElement;
  private wallGrid!: HTMLElement;
  private wallCountBadge!: HTMLElement;
  private tearing = false;

  private stream: MediaStream | null = null;
  private video: HTMLVideoElement;
  private loadedImg: HTMLImageElement | null = null;
  private raf = 0;
  private stock: PaperStock = 'SILVER-HALIDE';
  private facing: 'user' | 'environment' = 'user';
  private burstMode = false;
  private busy = false;
  private stopPrintAudio: (() => void) | null = null;

  private pendingStrip: LocalStrip | null = null;
  private localTray: LocalStrip[] = [];
  private roomWall: ThermalStrip[] = [];

  constructor(rtc: RoomRtcEngine, toast: (msg: string) => void) {
    this.rtc = rtc;
    this.toast = toast;
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;

    this.dialog = this.createDialog();
    document.body.appendChild(this.dialog);

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.stopLens();
      }
    });
    this.syncRoomState();
  }

  private el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string
  ): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  private createDialog(): HTMLDialogElement {
    const existing = document.getElementById('thermalDialog');
    if (existing instanceof HTMLDialogElement) existing.replaceChildren();
    const dialog =
      existing instanceof HTMLDialogElement ? existing : document.createElement('dialog');
    dialog.id = 'thermalDialog';
    dialog.setAttribute('aria-labelledby', 'thermalTitle');

    // Header
    const head = this.el('div', 'th-head');
    const headLeft = this.el('div');
    const kicker = this.el('div', 'th-kicker');
    kicker.append(
      this.el('span', 'th-badge', 'THERMAL SNAP-STRIP'),
      this.el('span', 'th-badge is-mint', '6 B&W CAMERA FX')
    );
    const title = this.el('h2', 'th-title', 'B&W Thermal Photo Booth');
    title.id = 'thermalTitle';
    headLeft.append(kicker, title);

    const closeBtn = this.el('button', 'btn-glass icon-btn', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close Thermal Snap-Strip');
    closeBtn.addEventListener('click', () => this.close());
    head.append(headLeft, closeBtn);

    // Main 2-column grid
    const grid = this.el('div', 'th-grid');

    // Left: Viewfinder & Controls
    const leftCol = this.el('div');
    this.viewfinderEl = this.el('div', 'th-viewfinder');
    this.previewCanvas = this.el('canvas', 'th-preview-canvas');
    this.previewCanvas.width = 320;
    this.previewCanvas.height = 240;

    this.placeholderEl = this.el('div', 'th-placeholder');
    this.placeholderEl.append(
      this.el('span', 'th-badge', 'PRIVACY-FIRST LENS'),
      this.el(
        'p',
        '',
        'Camera stays off until you tap Power On Lens — or drop/pick any photo below.'
      )
    );
    this.flashEl = this.el('div', 'th-flash');
    this.countdownEl = this.el('div', 'th-countdown hidden', '3');
    this.viewfinderEl.append(
      this.previewCanvas,
      this.placeholderEl,
      this.flashEl,
      this.countdownEl
    );

    // Drag-and-drop image support
    this.viewfinderEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.viewfinderEl.classList.add('is-dragover');
    });
    this.viewfinderEl.addEventListener('dragleave', () => {
      this.viewfinderEl.classList.remove('is-dragover');
    });
    this.viewfinderEl.addEventListener('drop', (e) => {
      e.preventDefault();
      this.viewfinderEl.classList.remove('is-dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) void this.loadImageFile(file);
    });

    const controls = this.el('div', 'th-controls');

    // Source Row
    const sourceRow = this.el('div', 'th-row');
    this.lensBtn = this.el('button', 'btn-glass', 'Power On Lens');
    this.lensBtn.type = 'button';
    this.lensBtn.addEventListener('click', () => {
      synth.tap();
      if (this.stream) this.stopLens();
      else void this.startLens();
    });

    this.flipLensBtn = this.el('button', 'btn-glass', 'Flip Lens');
    this.flipLensBtn.type = 'button';
    this.flipLensBtn.hidden = true;
    this.flipLensBtn.addEventListener('click', () => {
      synth.tap();
      this.facing = this.facing === 'user' ? 'environment' : 'user';
      if (this.stream) {
        this.stopLens();
        void this.startLens();
      }
    });

    this.fileInput = this.el('input');
    this.fileInput.type = 'file';
    this.fileInput.accept = 'image/*';
    this.fileInput.hidden = true;
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      if (file) void this.loadImageFile(file);
      this.fileInput.value = '';
    });

    const pickBtn = this.el('button', 'btn-glass', 'Pick Photo');
    pickBtn.type = 'button';
    pickBtn.addEventListener('click', () => {
      synth.tap();
      this.fileInput.click();
    });

    this.burstBtn = this.el('button', 'btn-glass', 'Mode: 1-Shot');
    this.burstBtn.type = 'button';
    this.burstBtn.setAttribute('aria-pressed', 'false');
    this.burstBtn.addEventListener('click', () => {
      synth.tap();
      this.burstMode = !this.burstMode;
      this.burstBtn.setAttribute('aria-pressed', String(this.burstMode));
      this.burstBtn.textContent = this.burstMode ? 'Mode: 3-Shot Burst' : 'Mode: 1-Shot';
    });

    sourceRow.append(this.lensBtn, this.flipLensBtn, pickBtn, this.burstBtn, this.fileInput);

    // Paper Stocks
    const stockGrid = this.el('div', 'th-stocks');
    for (const st of PAPER_STOCKS) {
      const btn = this.el('button', 'th-stock-btn');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(st.id === this.stock));
      btn.append(this.el('strong', '', st.id), this.el('small', '', st.desc));
      btn.addEventListener('click', () => {
        synth.tap();
        this.stock = st.id;
        for (const [k, b] of this.stockButtons.entries()) {
          b.setAttribute('aria-pressed', String(k === this.stock));
        }
        this.renderStaticPreview();
      });
      this.stockButtons.set(st.id, btn);
      stockGrid.appendChild(btn);
    }

    // Caption + Capture Row
    this.captionInput = this.el('input', 'dark-input th-caption-input');
    this.captionInput.maxLength = 32;
    this.captionInput.placeholder = 'Optional receipt caption (max 32 chars)';
    this.captionInput.setAttribute('aria-label', 'Receipt caption');

    const capRow = this.el('div', 'th-row');
    this.snapBtn = this.el('button', 'btn-accent', 'Snap & Print');
    this.snapBtn.type = 'button';
    this.snapBtn.addEventListener('click', () => void this.captureFlow());

    this.groupSnapBtn = this.el('button', 'btn-glass hidden', 'Synced 3-2-1 Group Snap');
    this.groupSnapBtn.type = 'button';
    this.groupSnapBtn.addEventListener('click', () => this.triggerGroupSnap());

    capRow.append(this.snapBtn, this.groupSnapBtn);
    controls.append(sourceRow, stockGrid, this.captionInput, capRow);
    leftCol.append(this.viewfinderEl, controls);

    // Right: Physical Printer Slot & Extrusion
    const rightCol = this.el('div', 'th-printer-panel');
    const slotHead = this.el('div', 'th-kicker');
    this.printerStatusEl = this.el('span', 'th-badge', 'PRINTER IDLE');
    slotHead.append(this.printerStatusEl);

    const slotLip = this.el('div', 'th-slot-lip');
    slotLip.setAttribute('aria-hidden', 'true');

    this.extrudeViewport = this.el('div', 'th-extrude-viewport');
    this.extrudeWrap = this.el('div', 'th-strip-wrap hidden');
    this.extrudeImg = this.el('img', 'th-strip-img');
    this.extrudeImg.alt = 'Extruded thermal receipt strip';
    this.extrudeImg.draggable = false;
    this.extrudeWrap.appendChild(this.extrudeImg);
    this.wireSwipeTear(this.extrudeWrap);

    this.tearBar = this.el(
      'button',
      'th-tear-bar hidden',
      '✂ SWIPE LEFT/RIGHT OR TAP TO TEAR & SAVE'
    );
    this.tearBar.type = 'button';
    this.wireSwipeTear(this.tearBar);

    this.stripActionsRow = this.el('div', 'th-row th-strip-actions hidden');
    this.liveDownloadBtn = this.el('button', 'btn-accent th-dl-btn', 'Download PNG');
    this.liveDownloadBtn.type = 'button';
    this.liveDownloadBtn.addEventListener('click', () => {
      if (!this.pendingStrip) return;
      this.downloadStrip(this.pendingStrip);
    });

    this.liveShareBtn = this.el('button', 'btn-glass', 'Share');
    this.liveShareBtn.type = 'button';
    this.liveShareBtn.hidden = !(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
    this.liveShareBtn.addEventListener('click', () => {
      if (!this.pendingStrip) return;
      this.shareStrip(this.pendingStrip);
    });

    this.livePostBtn = this.el('button', 'btn-glass hidden', 'Post to Wall');
    this.livePostBtn.type = 'button';
    this.livePostBtn.addEventListener('click', () => {
      if (!this.pendingStrip) return;
      this.postStripToWall(this.pendingStrip);
    });

    this.stripActionsRow.append(this.liveDownloadBtn, this.liveShareBtn, this.livePostBtn);

    const idleHint = this.el(
      'p',
      'th-slot-hint',
      'Snap a photo to print. Swipe the strip left or right to tear & auto-download, or tap Download PNG.'
    );
    this.extrudeViewport.append(this.extrudeWrap, idleHint);
    rightCol.append(slotHead, slotLip, this.extrudeViewport, this.tearBar, this.stripActionsRow);

    grid.append(leftCol, rightCol);

    // Local Strip Tray
    this.traySection = this.el('section', 'th-wall-section hidden');
    this.traySection.appendChild(this.el('span', 'th-badge', 'TORN STRIP TRAY (LOCAL)'));
    this.trayGrid = this.el('div', 'th-wall-grid');
    this.traySection.appendChild(this.trayGrid);

    // Ephemeral Room Contact Sheet
    this.wallSection = this.el('section', 'th-wall-section hidden');
    const wallHead = this.el('div', 'th-kicker');
    this.wallCountBadge = this.el('span', 'th-badge is-mint', 'EPHEMERAL ROOM WALL · 0/12');
    wallHead.append(this.wallCountBadge);
    this.wallGrid = this.el('div', 'th-wall-grid');
    this.wallSection.append(wallHead, this.wallGrid);

    dialog.append(head, grid, this.traySection, this.wallSection);

    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) this.close();
    });
    dialog.addEventListener('close', () => {
      this.stopLens();
      this.stopPrintAudio?.();
      this.stopPrintAudio = null;
    });

    return dialog;
  }

  private downloadStrip(item: LocalStrip): void {
    const filename = `jangamavaani-strip-${item.id}.png`;
    try {
      const objectUrl = URL.createObjectURL(item.blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = filename;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      window.setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(objectUrl);
      }, 2500);
      synth.tap();
      this.toast(`Saved ${filename}`);
    } catch {
      const a = document.createElement('a');
      a.href = item.dataUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      this.toast(`Saved ${filename}`);
    }
  }

  private shareStrip(item: LocalStrip): void {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
      this.downloadStrip(item);
      return;
    }
    const file = new File([item.blob], `jangamavaani-strip-${item.id}.png`, { type: 'image/png' });
    void navigator
      .share({ title: 'Jangamavaani Thermal Strip', files: [file] })
      .catch(() => {});
  }

  private wireSwipeTear(target: HTMLElement): void {
    let startX = 0;
    let startY = 0;
    let active = false;
    let decided: 'none' | 'horiz' | 'vert' = 'none';

    target.addEventListener('pointerdown', (e) => {
      if (!this.pendingStrip || this.tearing || this.busy) return;
      active = true;
      decided = 'none';
      startX = e.clientX;
      startY = e.clientY;
    });

    target.addEventListener('pointermove', (e) => {
      if (!active || !this.pendingStrip || this.tearing) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      if (decided === 'none' && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
        decided = Math.abs(dx) >= Math.abs(dy) ? 'horiz' : 'vert';
        if (decided === 'horiz') {
          try {
            target.setPointerCapture?.(e.pointerId);
          } catch {
            // Ignore capture errors on synthetic pointers
          }
        }
      }
      if (decided !== 'horiz') return;

      this.extrudeWrap.classList.add('is-dragging');
      const clampedDx = Math.max(-140, Math.min(140, dx));
      const tilt = clampedDx * 0.09;
      this.extrudeWrap.style.transform = `translate3d(${Math.round(clampedDx)}px, ${Math.round(Math.abs(clampedDx) * 0.14)}px, 0) rotate(${tilt.toFixed(1)}deg)`;
      this.extrudeWrap.style.opacity = String(Math.max(0.45, 1 - Math.abs(clampedDx) / 240));

      if (Math.abs(dx) >= 56) {
        active = false;
        this.extrudeWrap.classList.remove('is-dragging');
        this.tearStrip(dx >= 0 ? 'right' : 'left', true);
      }
    });

    const resetDrag = () => {
      if (!active) return;
      active = false;
      this.extrudeWrap.classList.remove('is-dragging');
      if (!this.tearing) {
        this.extrudeWrap.style.transform = '';
        this.extrudeWrap.style.opacity = '';
      }
    };

    target.addEventListener('pointerup', (e) => {
      if (!active) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const isTap = Math.hypot(dx, dy) < 12;
      resetDrag();
      if (isTap && target === this.tearBar) {
        this.tearStrip('right', true);
      }
    });

    target.addEventListener('pointercancel', resetDrag);

    target.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.tearStrip('right', true);
      }
    });
  }

  private async startLens(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.toast('Live camera unavailable — use Pick Photo instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: this.facing }, width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      if (!this.dialog.open) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      this.loadedImg = null;
      this.video.srcObject = stream;
      await this.video.play();
      this.placeholderEl.classList.add('hidden');
      this.lensBtn.textContent = 'Stop Lens';
      this.lensBtn.setAttribute('aria-pressed', 'true');
      this.flipLensBtn.hidden = false;
      this.startPreviewLoop();
    } catch {
      this.toast('Camera permission denied. Pick or drop a photo instead.');
    }
  }

  stopLens(): void {
    window.cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    this.video.srcObject = null;
    if (this.lensBtn) {
      this.lensBtn.textContent = 'Power On Lens';
      this.lensBtn.setAttribute('aria-pressed', 'false');
    }
    if (this.flipLensBtn) this.flipLensBtn.hidden = true;
    if (!this.loadedImg && this.placeholderEl) {
      this.placeholderEl.classList.remove('hidden');
    }
  }

  private startPreviewLoop(): void {
    window.cancelAnimationFrame(this.raf);
    const loop = () => {
      if (!this.stream || !this.dialog.open) return;
      if (this.video.readyState >= 2) {
        renderDitheredFrame(this.video, this.previewCanvas, this.stock, this.facing === 'user');
      }
      this.raf = window.requestAnimationFrame(loop);
    };
    loop();
  }

  private async loadImageFile(file: File): Promise<void> {
    if (!file.type.startsWith('image/')) {
      this.toast('Please choose an image file.');
      return;
    }
    this.stopLens();
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      this.loadedImg = img;
      this.placeholderEl.classList.add('hidden');
      this.renderStaticPreview();
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      this.toast('Could not decode image file.');
    };
    img.src = url;
  }

  private renderStaticPreview(): void {
    if (this.stream && this.video.readyState >= 2) {
      renderDitheredFrame(this.video, this.previewCanvas, this.stock, this.facing === 'user');
    } else if (this.loadedImg) {
      renderDitheredFrame(this.loadedImg, this.previewCanvas, this.stock, false);
    }
  }

  private hasActiveSource(): boolean {
    return Boolean((this.stream && this.video.readyState >= 2) || this.loadedImg);
  }

  private async runCountdown(ms: number): Promise<void> {
    const steps = Math.max(1, Math.round(ms / 1000));
    this.countdownEl.classList.remove('hidden');
    for (let i = steps; i >= 1; i--) {
      this.countdownEl.textContent = String(i);
      synth.tick(1 + (steps - i) * 0.15);
      await new Promise((r) => window.setTimeout(r, 750));
    }
    this.countdownEl.classList.add('hidden');
  }

  private triggerFlash(): void {
    this.flashEl.classList.add('is-active');
    window.setTimeout(() => this.flashEl.classList.remove('is-active'), 140);
  }

  private captureSingleFrame(): HTMLCanvasElement {
    const frame = document.createElement('canvas');
    if (this.stream && this.video.readyState >= 2) {
      renderDitheredFrame(this.video, frame, this.stock, this.facing === 'user');
    } else if (this.loadedImg) {
      renderDitheredFrame(this.loadedImg, frame, this.stock, false);
    } else {
      // Fallback capture from preview canvas if already rendered
      frame.width = 320;
      frame.height = 240;
      frame.getContext('2d')!.drawImage(this.previewCanvas, 0, 0);
    }
    return frame;
  }

  async captureFlow(autoPost = false, countdownMs = 0): Promise<void> {
    if (this.busy) return;
    if (!this.hasActiveSource()) {
      this.toast('Power On Lens or pick a photo first.');
      return;
    }
    this.busy = true;
    this.snapBtn.disabled = true;

    try {
      if (countdownMs > 0) {
        await this.runCountdown(countdownMs);
      }

      const shots: HTMLCanvasElement[] = [];
      const count = this.burstMode ? 3 : 1;
      for (let i = 0; i < count; i++) {
        if (this.burstMode) {
          this.countdownEl.classList.remove('hidden');
          this.countdownEl.textContent = String(count - i);
          await new Promise((r) => window.setTimeout(r, 420));
          this.countdownEl.classList.add('hidden');
        }
        this.triggerFlash();
        synth.shutterClick();
        shots.push(this.captureSingleFrame());
        if (i < count - 1) await new Promise((r) => window.setTimeout(r, 380));
      }

      const caption = this.captionInput.value.trim().slice(0, 32);
      const receipt = composeThermalReceipt(shots, this.stock, caption);
      const blob = await new Promise<Blob>((resolve) =>
        receipt.toBlob((b) => resolve(b ?? new Blob()), 'image/png')
      );
      const dataUrl = receipt.toDataURL('image/png');
      const wallDataUrl = compressWallStrip(receipt);

      this.pendingStrip = {
        id: crypto.randomUUID().slice(0, 10),
        dataUrl,
        blob,
        caption,
        stock: this.stock,
        wallDataUrl,
      };

      // Physical extrusion animation + stepper audio
      this.printerStatusEl.textContent = 'EXTRUDING STRIP…';
      this.extrudeImg.src = dataUrl;
      this.extrudeViewport.classList.add('has-strip');
      this.extrudeWrap.classList.remove('hidden', 'is-printing', 'is-tearing-left', 'is-tearing-right', 'is-dragging');
      this.extrudeWrap.style.transform = '';
      this.extrudeWrap.style.opacity = '';
      void this.extrudeWrap.offsetWidth;
      this.extrudeWrap.classList.add('is-printing');
      this.tearBar.classList.add('hidden');
      this.stripActionsRow.classList.add('hidden');

      this.stopPrintAudio?.();
      this.stopPrintAudio = synth.thermalPrint(1350);

      if (typeof window !== 'undefined' && window.innerWidth <= 780) {
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        this.extrudeViewport.scrollIntoView({
          behavior: reduced ? 'auto' : 'smooth',
          block: 'center',
        });
      }

      await new Promise((r) => window.setTimeout(r, 1380));
      this.extrudeWrap.classList.remove('is-printing');
      this.printerStatusEl.textContent = 'SWIPE TO TEAR & SAVE';
      this.tearBar.classList.remove('hidden');
      this.stripActionsRow.classList.remove('hidden');
      this.livePostBtn.classList.toggle('hidden', !this.rtc.joined);

      if (autoPost && this.rtc.joined) {
        this.postStripToWall(this.pendingStrip);
      }
    } finally {
      this.busy = false;
      this.snapBtn.disabled = false;
    }
  }

  private tearStrip(direction: 'left' | 'right' = 'right', autoDownload = true): void {
    if (!this.pendingStrip || this.tearing) return;
    this.tearing = true;
    synth.paperTear();
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(14);
      } catch {
        // Ignore haptic failure
      }
    }

    const finished = this.pendingStrip;
    this.pendingStrip = null;
    this.printerStatusEl.textContent = 'TEARING & SAVING…';
    this.tearBar.classList.add('hidden');
    this.stripActionsRow.classList.add('hidden');

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const animClass = direction === 'left' ? 'is-tearing-left' : 'is-tearing-right';
    this.extrudeWrap.classList.remove('is-printing', 'is-dragging', 'is-tearing-left', 'is-tearing-right');
    this.extrudeWrap.style.transform = '';
    this.extrudeWrap.style.opacity = '';
    this.extrudeViewport.classList.add('is-tearing');

    const finalize = () => {
      this.localTray = [finished, ...this.localTray].slice(0, 8);
      this.extrudeWrap.classList.add('hidden');
      this.extrudeWrap.classList.remove('is-tearing-left', 'is-tearing-right');
      this.extrudeViewport.classList.remove('has-strip', 'is-tearing');
      this.printerStatusEl.textContent = 'SAVED & READY';
      this.renderTray();
      this.tearing = false;
      if (autoDownload) {
        this.downloadStrip(finished);
      } else {
        this.toast('Strip detached into tray.');
      }
    };

    if (prefersReduced) {
      finalize();
      return;
    }

    void this.extrudeWrap.offsetWidth;
    this.extrudeWrap.classList.add(animClass);
    window.setTimeout(finalize, 420);
  }

  private renderTray(): void {
    this.traySection.classList.toggle('hidden', this.localTray.length === 0);
    this.trayGrid.replaceChildren(
      ...this.localTray.map((item) => {
        const card = this.el('div', 'th-wall-card');
        const img = this.el('img');
        img.src = item.dataUrl;
        img.alt = item.caption || 'Thermal strip';

        const meta = this.el('div', 'th-wall-meta');
        meta.appendChild(this.el('strong', '', item.stock));
        if (item.caption) meta.appendChild(this.el('span', '', item.caption));

        const actions = this.el('div', 'th-row');
        const dlBtn = this.el('button', 'btn-accent', 'Download PNG');
        dlBtn.type = 'button';
        dlBtn.style.minHeight = '48px';
        dlBtn.style.padding = '0 12px';
        dlBtn.addEventListener('click', () => this.downloadStrip(item));

        const dm = this.el('button', 'btn-glass', 'Send to @friend');
        dm.onclick = () => { void import('./send-print').then(m => m.sendPrint(item.blob)); };
        actions.append(dlBtn, dm);

        if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
          const shareBtn = this.el('button', 'btn-glass', 'Share');
          shareBtn.type = 'button';
          shareBtn.style.minHeight = '48px';
          shareBtn.style.padding = '0 12px';
          shareBtn.addEventListener('click', () => this.shareStrip(item));
          actions.appendChild(shareBtn);
        }

        if (this.rtc.joined) {
          const postBtn = this.el('button', 'btn-accent', 'Post to Wall');
          postBtn.type = 'button';
          postBtn.style.minHeight = '48px';
          postBtn.style.padding = '0 12px';
          postBtn.addEventListener('click', () => this.postStripToWall(item));
          actions.appendChild(postBtn);
        }

        card.append(img, meta, actions);
        return card;
      })
    );
  }

  private postStripToWall(item: LocalStrip): void {
    if (!this.rtc.joined) return;
    if (item.wallDataUrl.length > 36_864) {
      this.toast('Strip too large for room relay.');
      return;
    }
    const ok = this.rtc.sendWs({
      type: 'thermal',
      action: 'post-strip',
      stock: item.stock,
      caption: item.caption,
      dataUrl: item.wallDataUrl,
    });
    if (ok) this.toast('Posted strip to Ephemeral Room Wall.');
    else this.toast('Room socket offline.');
  }

  private triggerGroupSnap(): void {
    if (!this.rtc.joined) return;
    this.rtc.sendWs({ type: 'thermal', action: 'group-snap', countdownMs: 3000 });
    this.toast('Synced 3-2-1 Group Snap started!');
    if (this.hasActiveSource()) {
      void this.captureFlow(true, 3000);
    }
  }

  handleRoomPacket(msg: Record<string, unknown>): void {
    if (msg.type === 'thermal-wall' && Array.isArray(msg.strips)) {
      this.roomWall = (msg.strips as ThermalStrip[]).slice(-12);
      this.renderRoomWall();
      return;
    }
    if (msg.type === 'thermal') {
      if (msg.action === 'post-strip' && msg.strip && typeof msg.strip === 'object') {
        const strip = msg.strip as ThermalStrip;
        this.roomWall = [...this.roomWall, strip].slice(-12);
        this.renderRoomWall();
        if (strip.peerId !== this.rtc.myPeerId) {
          this.toast(`${strip.name} posted a thermal strip!`);
        }
      } else if (msg.action === 'group-snap') {
        const fromName = typeof msg.fromName === 'string' ? msg.fromName : 'Peer';
        const ms = typeof msg.countdownMs === 'number' ? msg.countdownMs : 3000;
        this.toast(`${fromName} triggered a Synced 3-2-1 Group Snap!`);
        if (this.dialog.open && this.hasActiveSource()) {
          void this.captureFlow(true, ms);
        }
      }
    }
  }

  private renderRoomWall(): void {
    this.wallCountBadge.textContent = `EPHEMERAL ROOM WALL · ${this.roomWall.length}/12`;
    this.wallGrid.replaceChildren(
      ...this.roomWall.map((s) => {
        const card = this.el('div', 'th-wall-card');
        const img = this.el('img');
        img.src = s.dataUrl;
        img.alt = s.caption || `${s.name} thermal strip`;
        const meta = this.el('div', 'th-wall-meta');
        meta.appendChild(this.el('strong', '', `${s.name} · ${s.stock}`));
        if (s.caption) meta.appendChild(this.el('span', '', s.caption));
        card.append(img, meta);
        return card;
      })
    );
  }

  syncRoomState(): void {
    const inRoom = this.rtc.joined;
    this.groupSnapBtn.classList.toggle('hidden', !inRoom);
    this.wallSection.classList.toggle('hidden', !inRoom);
    if (!inRoom) {
      this.roomWall = [];
      this.renderRoomWall();
    }
    if (this.livePostBtn) {
      this.livePostBtn.classList.toggle('hidden', !inRoom);
    }
    this.renderTray();
  }

  open(): void {
    this.syncRoomState();
    if (!this.dialog.open) this.dialog.showModal();
  }

  close(): void {
    this.stopLens();
    this.stopPrintAudio?.();
    this.stopPrintAudio = null;
    if (this.dialog.open) this.dialog.close();
  }
}
