import { synth } from '../audio/synth';
import type { RoomRtcEngine } from '../net/rtc';
import type { RoomMember } from '../types';

export interface MemePadSpec {
  id: string;
  label: string;
  emoji: string;
  key: string;
  file?: string;
  custom?: {
    mime: string;
    base64: string;
  };
}

const DEFAULT_MEME_PADS: MemePadSpec[] = [
  { id: 'faaah', label: 'Faaah', emoji: '😤', key: '1', file: '/audio/memes/faaah.mp3' },
  { id: 'vine-boom', label: 'Vine Boom', emoji: '💣', key: '2', file: '/audio/memes/vine-boom.mp3' },
  { id: 'what', label: 'What?!', emoji: '🤨', key: '3', file: '/audio/memes/what.mp3' },
  { id: 'anime-wow', label: 'Anime Wow', emoji: '✨', key: '4', file: '/audio/memes/anime-wow.mp3' },
  { id: 'dun-dun-dun', label: 'Dun Dun Dun', emoji: '⚡', key: '5', file: '/audio/memes/dun-dun-dun.mp3' },
  { id: 'sad-violin', label: 'Sad Violin', emoji: '🎻', key: '6', file: '/audio/memes/sad-violin.mp3' },
  { id: 'nuagghhhh-scream', label: 'Nuagghhhh!', emoji: '😱', key: '7', file: '/audio/memes/nuagghhhh-scream.mp3' },
  { id: 'are-baap-re-yaad-aya', label: 'Are Baap Re', emoji: '🫣', key: '8', file: '/audio/memes/are-baap-re-yaad-aya.mp3' },
  { id: 'bulla', label: 'Bulla', emoji: '🔥', key: '9', file: '/audio/memes/bulla.mp3' },
  { id: 'eh-eh-eh', label: 'Eh Eh Eh', emoji: '🚨', key: '0', file: '/audio/memes/eh-eh-eh.mp3' },
  { id: 'depression-indian', label: 'Sad Desi', emoji: '🫠', key: '-', file: '/audio/memes/depression-indian.mp3' },
  { id: 'for-i-am-doom', label: 'For I Am Doom', emoji: '💀', key: '=', file: '/audio/memes/for-i-am-doom.mp3' },
  { id: 'hamma-hamma', label: 'Hamma Hamma', emoji: '🥁', key: '[', file: '/audio/memes/hamma-hamma.mp3' },
  { id: '67', label: '67', emoji: '🎱', key: ']', file: '/audio/memes/67.mp3' },
];

const DB_NAME = 'jv-memes-db';
const DB_STORE = 'clips';
const MAX_CUSTOM_BYTES = 250 * 1024;
const COOLDOWN_MS = 1500;
const CUSTOM_EMOJIS = ['🤣', '💀', '🔥', '🎺', '🚨', '👀', '😭', '🐐'];

function openMemeDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DB_STORE)) {
        db.createObjectStore(DB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadCustomMemes(): Promise<MemePadSpec[]> {
  try {
    const db = await openMemeDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(DB_STORE, 'readonly');
      const req = tx.objectStore(DB_STORE).getAll();
      req.onsuccess = () => {
        const items = Array.isArray(req.result) ? req.result : [];
        resolve(
          items.map((x: Record<string, unknown>) => ({
            id: String(x.id ?? ''),
            label: String(x.label ?? 'Custom'),
            emoji: String(x.emoji ?? '🔥'),
            key: '',
            custom: { mime: String(x.mime ?? 'audio/mpeg'), base64: String(x.base64 ?? '') },
          }))
        );
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

async function saveCustomMeme(item: { id: string; label: string; emoji: string; mime: string; base64: string }): Promise<void> {
  const db = await openMemeDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put({ ...item, createdAt: Date.now() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteCustomMeme(id: string): Promise<void> {
  const db = await openMemeDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Viral Meme Soundboard with curated MP3 clips, IndexedDB custom MP3 uploader,
 * WebRTC broadcast, keyboard shortcuts (1-9, 0, -, =), and 1.5s anti-spam cooldown.
 */
export class MemeSoundboardController {
  private rtc: RoomRtcEngine;
  private onToast: (msg: string) => void;
  private dialog: HTMLDialogElement;
  private gridEl: HTMLElement;
  private customGridEl: HTMLElement;
  private volInput: HTMLInputElement;
  private muteToggle: HTMLInputElement;
  private feedEl: HTMLElement;
  private addFormEl: HTMLElement;
  private toggleAddBtn: HTMLButtonElement;
  private fileInput: HTMLInputElement;
  private nameInput: HTMLInputElement;
  private uploadErrEl: HTMLElement;

  private builtInPads: MemePadSpec[] = [...DEFAULT_MEME_PADS];
  private customPads: MemePadSpec[] = [];
  private bufferCache = new Map<string, AudioBuffer>();
  private chosenEmoji = CUSTOM_EMOJIS[0];
  private pendingClip: { mime: string; base64: string; nameGuess: string } | null = null;

  private masterVolume = 0.85;
  private muted = false;
  private lastLocalTrigger = 0;
  private peerLastTrigger = new Map<string, number>();

  constructor(rtc: RoomRtcEngine, onToast: (msg: string) => void) {
    this.rtc = rtc;
    this.onToast = onToast;

    this.dialog = document.getElementById('soundboardDialog') as HTMLDialogElement;
    this.gridEl = document.getElementById('sbPadGrid')!;
    this.customGridEl = document.getElementById('sbCustomGrid')!;
    this.volInput = document.getElementById('sbVolume') as HTMLInputElement;
    this.muteToggle = document.getElementById('sbMute') as HTMLInputElement;
    this.feedEl = document.getElementById('sbLiveFeed')!;
    this.addFormEl = document.getElementById('sbAddForm')!;
    this.toggleAddBtn = document.getElementById('sbAddToggle') as HTMLButtonElement;
    this.fileInput = document.getElementById('sbCustomFile') as HTMLInputElement;
    this.nameInput = document.getElementById('sbCustomName') as HTMLInputElement;
    this.uploadErrEl = document.getElementById('sbCustomErr')!;

    this.restorePrefs();
    this.renderEmojiPicker();
    this.wireControls();
    this.buildPads();
    void this.loadManifestAndCustoms();
  }

  private async loadManifestAndCustoms(): Promise<void> {
    try {
      const res = await fetch('/audio/memes/manifest.json');
      if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
        const data = (await res.json()) as { pads?: MemePadSpec[] };
        if (Array.isArray(data.pads) && data.pads.length > 0) {
          this.builtInPads = data.pads;
        }
      }
    } catch {
      // Offline / cache fallback keeps DEFAULT_MEME_PADS intact
    }
    this.customPads = await loadCustomMemes();
    this.buildPads();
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
    } catch {}
  }

  private renderEmojiPicker(): void {
    const host = document.getElementById('sbEmojiRow');
    if (!host) return;
    host.replaceChildren();
    for (const emoji of CUSTOM_EMOJIS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn-glass sb-emoji-btn';
      b.textContent = emoji;
      b.setAttribute('aria-pressed', String(emoji === this.chosenEmoji));
      b.onclick = () => {
        this.chosenEmoji = emoji;
        for (const child of host.querySelectorAll('button')) {
          child.setAttribute('aria-pressed', String(child === b));
        }
      };
      host.appendChild(b);
    }
  }

  private buildPads(): void {
    this.gridEl.replaceChildren();
    for (const pad of this.builtInPads) {
      this.gridEl.appendChild(this.createPadElement(pad, false));
    }
    this.customGridEl.replaceChildren();
    for (const pad of this.customPads) {
      this.customGridEl.appendChild(this.createPadElement(pad, true));
    }
    this.customGridEl.classList.toggle('hidden', this.customPads.length === 0);
  }

  private createPadElement(pad: MemePadSpec, removable: boolean): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'sb-pad-wrap';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sb-pad';
    btn.dataset.soundId = pad.id;

    const top = document.createElement('div');
    top.className = 'sb-pad-top';
    const icon = document.createElement('span');
    icon.className = 'sb-pad-emoji';
    icon.textContent = pad.emoji;
    top.appendChild(icon);
    if (pad.key) {
      const kbd = document.createElement('kbd');
      kbd.className = 'mono sb-pad-key';
      kbd.textContent = pad.key;
      top.appendChild(kbd);
    }

    const title = document.createElement('strong');
    title.textContent = pad.label;
    btn.append(top, title);
    btn.onclick = () => void this.triggerPad(pad);
    wrap.appendChild(btn);

    if (removable) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'sb-pad-del';
      del.textContent = '×';
      del.setAttribute('aria-label', `Remove ${pad.label}`);
      del.onclick = async () => {
        await deleteCustomMeme(pad.id);
        this.customPads = this.customPads.filter((p) => p.id !== pad.id);
        this.bufferCache.delete(pad.id);
        this.buildPads();
      };
      wrap.appendChild(del);
    }
    return wrap;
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

    this.toggleAddBtn.addEventListener('click', () => {
      synth.tap();
      const hidden = this.addFormEl.classList.toggle('hidden');
      this.toggleAddBtn.textContent = hidden ? '+ Add Custom Meme' : 'Close Uploader';
    });

    this.fileInput.addEventListener('change', async () => {
      this.uploadErrEl.textContent = '';
      const file = this.fileInput.files?.[0];
      if (!file) return;
      if (file.size > MAX_CUSTOM_BYTES) {
        this.uploadErrEl.textContent = 'Keep clips under 250 KB (.mp3, .wav, .ogg).';
        this.fileInput.value = '';
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      let raw = '';
      for (const b of bytes) raw += String.fromCharCode(b);
      const base64 = btoa(raw);
      const nameGuess = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim().slice(0, 22);
      if (!this.nameInput.value.trim()) this.nameInput.value = nameGuess;
      this.pendingClip = { mime: file.type || 'audio/mpeg', base64, nameGuess };
    });

    document.getElementById('sbCustomSave')?.addEventListener('click', async () => {
      this.uploadErrEl.textContent = '';
      if (!this.pendingClip) {
        this.uploadErrEl.textContent = 'Pick a short audio file first (<= 250 KB).';
        return;
      }
      const label = (this.nameInput.value.trim() || this.pendingClip.nameGuess || 'Custom Meme').slice(0, 24);
      const id = `c-${crypto.randomUUID().slice(0, 8)}`;
      const entry = {
        id,
        label,
        emoji: this.chosenEmoji,
        mime: this.pendingClip.mime,
        base64: this.pendingClip.base64,
      };
      await saveCustomMeme(entry);
      this.customPads.push({ id, label, emoji: this.chosenEmoji, key: '', custom: { mime: entry.mime, base64: entry.base64 } });
      this.pendingClip = null;
      this.fileInput.value = '';
      this.nameInput.value = '';
      this.addFormEl.classList.add('hidden');
      this.toggleAddBtn.textContent = '+ Add Custom Meme';
      this.buildPads();
      this.onToast(`Added ${this.chosenEmoji} ${label} to soundboard!`);
    });

    document.addEventListener('keydown', (e) => {
      if (!this.dialog.open) return;
      if (/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement)?.tagName ?? '')) return;
      const pad = this.builtInPads.find((p) => p.key === e.key);
      if (pad) {
        e.preventDefault();
        void this.triggerPad(pad);
      }
    });
  }

  open(): void {
    if (!this.dialog.open) this.dialog.showModal();
  }

  async triggerPad(pad: MemePadSpec): Promise<void> {
    const now = Date.now();
    if (now - this.lastLocalTrigger < COOLDOWN_MS) return;
    this.lastLocalTrigger = now;

    await synth.unlock();
    this.pulsePad(pad.id);
    this.logTrigger('You', pad.emoji, pad.label);
    await this.playPad(pad);

    if (this.rtc.joined) {
      if (pad.custom && pad.custom.base64.length <= 350_000) {
        this.rtc.broadcast({
          t: 'sb-custom',
          id: pad.id,
          label: pad.label,
          emoji: pad.emoji,
          mime: pad.custom.mime,
          data: pad.custom.base64,
        });
      } else {
        this.rtc.broadcast({ t: 'sb', soundId: pad.id });
      }
    }
  }

  handlePacket(member: RoomMember, d: Record<string, unknown>): boolean {
    if (d.t !== 'sb' && d.t !== 'sb-custom') return false;
    const now = Date.now();
    const last = this.peerLastTrigger.get(member.peerId) ?? 0;
    if (now - last < COOLDOWN_MS) return true;
    this.peerLastTrigger.set(member.peerId, now);

    if (d.t === 'sb') {
      const soundId = String(d.soundId ?? '');
      const pad = this.builtInPads.find((p) => p.id === soundId);
      if (!pad) return true;
      this.pulsePad(pad.id);
      this.logTrigger(member.name, pad.emoji, pad.label);
      void this.playPad(pad);
      return true;
    }

    if (typeof d.data === 'string' && d.data.length <= 350_000 && typeof d.label === 'string') {
      const mime =
        typeof d.mime === 'string' && /^audio\/(mpeg|mp3|wav|x-wav|ogg)(;\s*codecs=[a-zA-Z0-9._-]+)?$/i.test(d.mime)
          ? d.mime
          : 'audio/mpeg';
      const label = d.label.trim().slice(0, 24) || 'Custom Meme';
      const emoji = typeof d.emoji === 'string' ? d.emoji.trim().slice(0, 4) || '🔥' : '🔥';
      this.logTrigger(member.name, emoji, label);
      void this.playBase64Audio(d.data, mime);
      return true;
    }
    return true;
  }

  private pulsePad(id: string): void {
    const pad = this.dialog.querySelector<HTMLElement>(`[data-sound-id="${CSS.escape(id)}"]`);
    if (pad) {
      pad.classList.remove('is-firing');
      void pad.offsetWidth;
      pad.classList.add('is-firing');
      window.setTimeout(() => pad.classList.remove('is-firing'), 420);
    }
  }

  private memePillTimer: number | null = null;

  private logTrigger(who: string, emoji: string, label: string): void {
    const text = `${who} played ${emoji} ${label}`;
    this.feedEl.textContent = text;
    if (who !== 'You') {
      this.onToast(text);
    }
    const pill = document.getElementById('memeStagePill');
    if (pill) {
      pill.textContent = `${who} dropped ${label} ${emoji}`;
      pill.classList.remove('hidden');
      pill.style.animation = 'none';
      void pill.offsetWidth;
      pill.style.animation = '';
      if (this.memePillTimer !== null) window.clearTimeout(this.memePillTimer);
      this.memePillTimer = window.setTimeout(() => {
        pill.classList.add('hidden');
      }, 2600);
    }
  }

  private async playPad(pad: MemePadSpec): Promise<void> {
    if (this.muted || this.masterVolume <= 0.01) return;
    if (pad.custom) {
      await this.playBase64Audio(pad.custom.base64, pad.custom.mime, pad.id);
      return;
    }
    if (pad.file) {
      const ok = await this.playUrlAudio(pad.file, pad.id);
      if (ok) return;
    }
    this.playSynthFallback(pad.id);
  }

  private async playUrlAudio(url: string, cacheKey: string): Promise<boolean> {
    const ctx = synth.getContext();
    if (!ctx) return false;
    try {
      if (ctx.state === 'suspended') await ctx.resume();
      let buf = this.bufferCache.get(cacheKey);
      if (!buf) {
        const res = await fetch(url);
        if (!res.ok || res.headers.get('content-type')?.includes('text/html')) return false;
        const arr = await res.arrayBuffer();
        buf = await ctx.decodeAudioData(arr);
        this.bufferCache.set(cacheKey, buf);
      }
      this.playBuffer(ctx, buf);
      return true;
    } catch {
      return false;
    }
  }

  private async playBase64Audio(base64: string, mime: string, cacheKey?: string): Promise<void> {
    if (this.muted || this.masterVolume <= 0.01) return;
    const ctx = synth.getContext();
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended') await ctx.resume();
      let buf = cacheKey ? this.bufferCache.get(cacheKey) : undefined;
      if (!buf) {
        const raw = atob(base64);
        const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
        buf = await ctx.decodeAudioData(bytes.buffer.slice(0));
        if (cacheKey) this.bufferCache.set(cacheKey, buf);
      }
      this.playBuffer(ctx, buf);
    } catch {
      // Ignore corrupt user upload or fallback to <audio>
      try {
        const audio = new Audio(`data:${mime};base64,${base64}`);
        audio.volume = this.masterVolume;
        void audio.play().catch(() => {});
      } catch {}
    }
  }

  private playBuffer(ctx: AudioContext, buf: AudioBuffer): void {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = this.masterVolume;
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start();
  }

  private playSynthFallback(id: string): void {
    const ctx = synth.getContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.value = this.masterVolume * 0.45;
    g.connect(ctx.destination);
    const osc = ctx.createOscillator();
    osc.type = id === 'vine-boom' ? 'sine' : 'sawtooth';
    osc.frequency.setValueAtTime(id === 'vine-boom' ? 120 : 480, t);
    osc.frequency.exponentialRampToValueAtTime(id === 'vine-boom' ? 38 : 180, t + 0.32);
    osc.connect(g);
    osc.start(t);
    osc.stop(t + 0.34);
  }
}
