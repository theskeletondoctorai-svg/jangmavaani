import { synth } from '../audio/synth';
import type { RoomRtcEngine } from '../net/rtc';
import type { RoomMember } from '../types';

export type SoundId =
  | 'chime'
  | 'applause'
  | 'rimshot'
  | 'drumroll'
  | 'fanfare'
  | 'gavel'
  | 'mystery'
  | 'ping';

interface SoundPadSpec {
  id: SoundId;
  label: string;
  hint: string;
}

const SOUND_PADS: SoundPadSpec[] = [
  { id: 'chime', label: 'Studio Chime', hint: 'Warm triad' },
  { id: 'applause', label: 'Applause', hint: 'Room clap' },
  { id: 'rimshot', label: 'Rimshot', hint: 'Ba-dum-tss' },
  { id: 'drumroll', label: 'Drumroll', hint: 'Build tension' },
  { id: 'fanfare', label: 'Fanfare', hint: 'Victory brass' },
  { id: 'gavel', label: 'Case Closed', hint: 'Double gavel' },
  { id: 'mystery', label: 'Plot Twist', hint: 'Dark chord' },
  { id: 'ping', label: 'Radar Ping', hint: 'Sonar sweep' },
];

/**
 * Synthesized Live Spatial Soundboard using Web Audio StereoPannerNode + room echo tail.
 * Zero external audio files.
 */
export class SpatialSoundboardController {
  private rtc: RoomRtcEngine;
  private onToast: (msg: string) => void;
  private dialog: HTMLDialogElement;
  private gridEl: HTMLElement;
  private stageEl: HTMLElement;
  private puckEl: HTMLElement;
  private panLabelEl: HTMLElement;
  private volInput: HTMLInputElement;
  private muteToggle: HTMLInputElement;
  private feedEl: HTMLElement;

  private pan = 0; // -1 (left) .. +1 (right)
  private depth = 0.25; // 0 (dry/close) .. 1 (wet/far)
  private masterVolume = 0.85;
  private muted = false;
  private lastLocalTrigger = 0;
  private peerLastTrigger = new Map<string, number>();

  constructor(rtc: RoomRtcEngine, onToast: (msg: string) => void) {
    this.rtc = rtc;
    this.onToast = onToast;

    this.dialog = document.getElementById('soundboardDialog') as HTMLDialogElement;
    this.gridEl = document.getElementById('sbPadGrid')!;
    this.stageEl = document.getElementById('sbSpatialStage')!;
    this.puckEl = document.getElementById('sbSpatialPuck')!;
    this.panLabelEl = document.getElementById('sbPanLabel')!;
    this.volInput = document.getElementById('sbVolume') as HTMLInputElement;
    this.muteToggle = document.getElementById('sbMute') as HTMLInputElement;
    this.feedEl = document.getElementById('sbLiveFeed')!;

    this.restorePrefs();
    this.buildPads();
    this.wireSpatialPad();
    this.wireControls();
    this.updatePuck();
  }

  private restorePrefs(): void {
    try {
      this.muted = localStorage.getItem('jv.sb.muted') === '1';
      this.muteToggle.checked = this.muted;
      const savedVol = Number(localStorage.getItem('jv.sb.vol') ?? '85');
      if (!Number.isNaN(savedVol)) {
        this.volInput.value = String(Math.max(0, Math.min(100, savedVol)));
        this.masterVolume = Number(this.volInput.value) / 100;
      }
    } catch {
      // Ignore
    }
  }

  private buildPads(): void {
    this.gridEl.replaceChildren();
    for (const pad of SOUND_PADS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sb-pad';
      btn.dataset.soundId = pad.id;

      const title = document.createElement('strong');
      title.textContent = pad.label;
      const hint = document.createElement('small');
      hint.textContent = pad.hint;
      btn.append(title, hint);

      btn.addEventListener('click', () => {
        void this.triggerLocal(pad.id);
      });
      this.gridEl.appendChild(btn);
    }
  }

  private wireSpatialPad(): void {
    let dragging = false;

    const updateFromPointer = (e: PointerEvent) => {
      const rect = this.stageEl.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      this.pan = Number((nx * 2 - 1).toFixed(2));
      this.depth = Number(ny.toFixed(2));
      this.updatePuck();
    };

    this.stageEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      dragging = true;
      this.stageEl.setPointerCapture?.(e.pointerId);
      updateFromPointer(e);
    });
    this.stageEl.addEventListener('pointermove', (e) => {
      if (dragging) updateFromPointer(e);
    });
    const endDrag = () => {
      dragging = false;
    };
    this.stageEl.addEventListener('pointerup', endDrag);
    this.stageEl.addEventListener('pointercancel', endDrag);
  }

  private wireControls(): void {
    this.volInput.addEventListener('input', () => {
      this.masterVolume = Number(this.volInput.value) / 100;
      try {
        localStorage.setItem('jv.sb.vol', this.volInput.value);
      } catch {}
    });
    this.muteToggle.addEventListener('change', () => {
      this.muted = this.muteToggle.checked;
      try {
        localStorage.setItem('jv.sb.muted', this.muted ? '1' : '0');
      } catch {}
    });
    document.getElementById('sbCenterPan')?.addEventListener('click', () => {
      synth.tap();
      this.pan = 0;
      this.depth = 0.25;
      this.updatePuck();
    });
  }

  private updatePuck(): void {
    const xPct = (this.pan + 1) * 50;
    const yPct = this.depth * 100;
    this.puckEl.style.left = `${xPct}%`;
    this.puckEl.style.top = `${yPct}%`;
    const lr =
      Math.abs(this.pan) < 0.08
        ? 'Center'
        : this.pan < 0
          ? `${Math.round(Math.abs(this.pan) * 100)}% Left`
          : `${Math.round(this.pan * 100)}% Right`;
    const room = `${Math.round(this.depth * 100)}% Room`;
    this.panLabelEl.textContent = `${lr} · ${room}`;
  }

  open(): void {
    if (!this.dialog.open) this.dialog.showModal();
  }

  async triggerLocal(soundId: SoundId): Promise<void> {
    const now = Date.now();
    if (now - this.lastLocalTrigger < 550) return;
    this.lastLocalTrigger = now;

    await synth.unlock();
    this.playSpatialSound(soundId, this.pan, this.depth);
    this.emitSpatialRipple(this.pan, this.depth, soundId);
    this.logTrigger('You', soundId, this.pan);

    if (this.rtc.joined) {
      this.rtc.broadcast({
        t: 'sb',
        soundId,
        pan: this.pan,
        depth: this.depth,
      });
    }
  }

  handlePacket(member: RoomMember, d: Record<string, unknown>): boolean {
    if (d.t !== 'sb') return false;
    const soundId = String(d.soundId ?? '') as SoundId;
    if (!SOUND_PADS.some((p) => p.id === soundId)) return true;

    const now = Date.now();
    const last = this.peerLastTrigger.get(member.peerId) ?? 0;
    if (now - last < 550) return true;
    this.peerLastTrigger.set(member.peerId, now);

    // Derive default stereo placement from peer slot if pan not provided
    const slotPan = ((member.slot - 1) / 5) * 1.5 - 0.75;
    const pan =
      typeof d.pan === 'number' && Number.isFinite(d.pan)
        ? Math.max(-1, Math.min(1, d.pan))
        : slotPan;
    const depth =
      typeof d.depth === 'number' && Number.isFinite(d.depth)
        ? Math.max(0, Math.min(1, d.depth))
        : 0.25;

    this.playSpatialSound(soundId, pan, depth);
    this.emitSpatialRipple(pan, depth, soundId);
    this.logTrigger(member.name, soundId, pan);
    return true;
  }

  private emitSpatialRipple(pan: number, depth: number, soundId: SoundId): void {
    const ring = document.createElement('span');
    ring.className = 'sb-pulse-ring';
    ring.style.left = `${(pan + 1) * 50}%`;
    ring.style.top = `${depth * 100}%`;
    this.stageEl.appendChild(ring);
    window.setTimeout(() => ring.remove(), 750);

    const pad = this.gridEl.querySelector<HTMLElement>(`[data-sound-id="${soundId}"]`);
    if (pad) {
      pad.classList.remove('is-firing');
      void pad.offsetWidth;
      pad.classList.add('is-firing');
      window.setTimeout(() => pad.classList.remove('is-firing'), 420);
    }
  }

  private logTrigger(who: string, soundId: SoundId, pan: number): void {
    const spec = SOUND_PADS.find((p) => p.id === soundId);
    const side = Math.abs(pan) < 0.12 ? 'Center' : pan < 0 ? 'Left' : 'Right';
    const text = `${who} triggered ${spec?.label ?? soundId} (${side})`;
    this.feedEl.textContent = text;
    if (who !== 'You' && !this.dialog.open) {
      this.onToast(text);
    }
  }

  private playSpatialSound(soundId: SoundId, pan: number, depth: number): void {
    if (this.muted || this.masterVolume <= 0.01) return;
    const ctx = synth.getContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const t = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = this.masterVolume * (1 - depth * 0.28);

    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), t);

    // Subtle spatial room delay tail controlled by depth
    const dry = ctx.createGain();
    dry.gain.value = 1;
    const wet = ctx.createGain();
    wet.gain.value = 0.08 + depth * 0.42;
    const delay = ctx.createDelay(0.4);
    delay.delayTime.value = 0.045 + depth * 0.095;
    const fb = ctx.createGain();
    fb.gain.value = 0.25 + depth * 0.28;

    master.connect(panner);
    panner.connect(dry);
    dry.connect(ctx.destination);

    panner.connect(delay);
    delay.connect(fb);
    fb.connect(delay);
    delay.connect(wet);
    wet.connect(ctx.destination);

    switch (soundId) {
      case 'chime':
        this.playChime(ctx, master, t);
        break;
      case 'applause':
        this.playApplause(ctx, master, t);
        break;
      case 'rimshot':
        this.playRimshot(ctx, master, t);
        break;
      case 'drumroll':
        this.playDrumroll(ctx, master, t);
        break;
      case 'fanfare':
        this.playFanfare(ctx, master, t);
        break;
      case 'gavel':
        this.playGavel(ctx, master, t);
        break;
      case 'mystery':
        this.playMystery(ctx, master, t);
        break;
      case 'ping':
        this.playPing(ctx, master, t);
        break;
    }
  }

  private noiseBurst(ctx: AudioContext, dest: AudioNode, start: number, dur: number, freq: number, q: number, vol: number): void {
    const len = Math.max(64, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.35));
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(freq, start);
    filter.Q.setValueAtTime(q, start);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, start);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(dest);
    src.start(start);
    src.stop(start + dur + 0.01);
  }

  private tone(ctx: AudioContext, dest: AudioNode, type: OscillatorType, freq: number, endFreq: number, start: number, dur: number, vol: number): void {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (endFreq !== freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), start + dur);
    }
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(vol, start + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(g);
    g.connect(dest);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  private playChime(ctx: AudioContext, dest: AudioNode, t: number): void {
    [587.33, 880, 1174.66].forEach((f, idx) => {
      this.tone(ctx, dest, 'sine', f, f, t + idx * 0.04, 0.55, 0.14);
    });
  }

  private playApplause(ctx: AudioContext, dest: AudioNode, t: number): void {
    for (let i = 0; i < 16; i++) {
      const off = i * 0.065 + Math.random() * 0.03;
      const env = Math.sin((i / 15) * Math.PI);
      this.noiseBurst(ctx, dest, t + off, 0.08, 1200 + Math.random() * 1400, 1.8, 0.07 + env * 0.12);
    }
  }

  private playRimshot(ctx: AudioContext, dest: AudioNode, t: number): void {
    this.tone(ctx, dest, 'triangle', 220, 110, t, 0.12, 0.24);
    this.noiseBurst(ctx, dest, t + 0.15, 0.1, 1800, 2.2, 0.22);
    this.tone(ctx, dest, 'triangle', 195, 95, t + 0.15, 0.11, 0.2);
    this.noiseBurst(ctx, dest, t + 0.32, 0.42, 4800, 1.1, 0.26);
  }

  private playDrumroll(ctx: AudioContext, dest: AudioNode, t: number): void {
    for (let i = 0; i < 14; i++) {
      const off = i * 0.055;
      const vol = 0.06 + (i / 14) * 0.18;
      this.noiseBurst(ctx, dest, t + off, 0.06, 1700 + i * 50, 2.4, vol);
    }
    this.tone(ctx, dest, 'sine', 160, 75, t + 0.8, 0.26, 0.28);
  }

  private playFanfare(ctx: AudioContext, dest: AudioNode, t: number): void {
    const notes = [
      [523.25, 0, 0.14],
      [659.25, 0.13, 0.14],
      [783.99, 0.26, 0.14],
      [1046.5, 0.4, 0.5],
    ] as const;
    for (const [f, off, dur] of notes) {
      this.tone(ctx, dest, 'sawtooth', f, f, t + off, dur, 0.09);
      this.tone(ctx, dest, 'triangle', f * 0.5, f * 0.5, t + off, dur, 0.11);
    }
  }

  private playGavel(ctx: AudioContext, dest: AudioNode, t: number): void {
    [0, 0.22].forEach((off) => {
      this.tone(ctx, dest, 'sine', 340, 140, t + off, 0.14, 0.3);
      this.noiseBurst(ctx, dest, t + off, 0.05, 900, 3.0, 0.2);
    });
  }

  private playMystery(ctx: AudioContext, dest: AudioNode, t: number): void {
    [220, 261.63, 329.63, 493.88].forEach((f) => {
      this.tone(ctx, dest, 'triangle', f, f * 0.99, t, 0.9, 0.085);
    });
  }

  private playPing(ctx: AudioContext, dest: AudioNode, t: number): void {
    this.tone(ctx, dest, 'sine', 1320, 1310, t, 0.55, 0.18);
    this.tone(ctx, dest, 'sine', 1320, 1310, t + 0.28, 0.45, 0.08);
  }
}
