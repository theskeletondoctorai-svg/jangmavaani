import { needsAudioResume } from '../audio/resume';
import { synth } from '../audio/synth';
import { SfxChokeController } from '../audio/soundboard-choke';
import type { RoomRtcEngine } from '../net/rtc';
import type { RoomMember } from '../types';

export type SoundboardTab = 'builtin' | 'trending' | 'search' | 'pinned';
export type TrendingRegion = 'in' | 'us';

export interface MemePadSpec {
  id: string;
  label: string;
  emoji: string;
  key: string;
  file?: string;
  audioPath?: string;
  source?: 'builtin' | 'myinstants' | 'custom';
  custom?: {
    mime: string;
    base64: string;
  };
}

export interface MyInstantsSound {
  id: string;
  title: string;
  audioPath: string;
  color: string;
}

export const DEFAULT_MEME_PADS: MemePadSpec[] = [
  { id: 'faaah', label: 'Faaah', emoji: '😤', key: '1', file: '/audio/memes/faaah.mp3', source: 'builtin' },
  { id: 'vine-boom', label: 'Vine Boom', emoji: '💣', key: '2', file: '/audio/memes/vine-boom.mp3', source: 'builtin' },
  { id: 'what', label: 'What?!', emoji: '🤨', key: '3', file: '/audio/memes/what.mp3', source: 'builtin' },
  { id: 'anime-wow', label: 'Anime Wow', emoji: '✨', key: '4', file: '/audio/memes/anime-wow.mp3', source: 'builtin' },
  { id: 'dun-dun-dun', label: 'Dun Dun Dun', emoji: '⚡', key: '5', file: '/audio/memes/dun-dun-dun.mp3', source: 'builtin' },
  { id: 'sad-violin', label: 'Sad Violin', emoji: '🎻', key: '6', file: '/audio/memes/sad-violin.mp3', source: 'builtin' },
  { id: 'nuagghhhh-scream', label: 'Nuagghhhh!', emoji: '😱', key: '7', file: '/audio/memes/nuagghhhh-scream.mp3', source: 'builtin' },
  { id: 'are-baap-re-yaad-aya', label: 'Are Baap Re', emoji: '🫣', key: '8', file: '/audio/memes/are-baap-re-yaad-aya.mp3', source: 'builtin' },
  { id: 'bulla', label: 'Bulla', emoji: '🔥', key: '9', file: '/audio/memes/bulla.mp3', source: 'builtin' },
  { id: 'eh-eh-eh', label: 'Eh Eh Eh', emoji: '🚨', key: '0', file: '/audio/memes/eh-eh-eh.mp3', source: 'builtin' },
  { id: 'depression-indian', label: 'Sad Desi', emoji: '🫠', key: '-', file: '/audio/memes/depression-indian.mp3', source: 'builtin' },
  { id: 'for-i-am-doom', label: 'For I Am Doom', emoji: '💀', key: '=', file: '/audio/memes/for-i-am-doom.mp3', source: 'builtin' },
  { id: 'hamma-hamma', label: 'Hamma Hamma', emoji: '🥁', key: '[', file: '/audio/memes/hamma-hamma.mp3', source: 'builtin' },
  { id: '67', label: '67', emoji: '🎱', key: ']', file: '/audio/memes/67.mp3', source: 'builtin' },
  { id: 'winter-chime', label: 'Winter Chime', emoji: '❄️', key: '', source: 'builtin' },
];

const DB_NAME = 'jv-memes-db';
const DB_STORE = 'clips';
const FAVORITES_KEY = 'jv.sb.favorites';
const MAX_CUSTOM_BYTES = 250 * 1024;
const LRU_CACHE_LIMIT = 30;
const LOCAL_BOUNCE_MS = 90;
const REMOTE_BOUNCE_MS = 180;
const CUSTOM_EMOJIS = ['🤣', '💀', '🔥', '🎺', '🚨', '👀', '😭', '🐐'];
const SAFE_AUDIO_PATH_RE = /^\/media\/sounds\/[a-zA-Z0-9._%-]+\.mp3$/;

function isSafePath(path?: string): path is string {
  if (!path || !SAFE_AUDIO_PATH_RE.test(path)) return false;
  const lower = path.toLowerCase();
  return !path.includes('..') && !path.includes('//') && !lower.includes('%2e') && !lower.includes('%2f');
}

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
            source: 'custom',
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

function loadFavoritesFromStorage(): MemePadSpec[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => {
        const audioPath = typeof item.audioPath === 'string' && isSafePath(item.audioPath) ? item.audioPath : undefined;
        const file = typeof item.file === 'string' && item.file.startsWith('/audio/memes/') ? item.file : undefined;
        const source = audioPath ? 'myinstants' : 'builtin';
        return {
          id: String(item.id ?? '').slice(0, 64),
          label: String(item.label ?? 'Sound').slice(0, 48),
          emoji: String(item.emoji ?? (audioPath ? '🔊' : '⭐')).slice(0, 6),
          key: typeof item.key === 'string' ? item.key.slice(0, 4) : '',
          source,
          ...(audioPath ? { audioPath } : {}),
          ...(file ? { file } : {}),
        } as MemePadSpec;
      })
      .filter((p) => Boolean(p.id && (p.audioPath || p.file || p.id === 'winter-chime')))
      .slice(0, 40);
  } catch {
    return [];
  }
}

function saveFavoritesToStorage(favs: MemePadSpec[]): void {
  try {
    const serializable = favs
      .filter((f) => f.source !== 'custom')
      .slice(0, 40)
      .map((f) => ({
        id: f.id,
        label: f.label,
        emoji: f.emoji,
        key: f.key,
        source: f.source ?? (f.audioPath ? 'myinstants' : 'builtin'),
        ...(f.audioPath ? { audioPath: f.audioPath } : {}),
        ...(f.file ? { file: f.file } : {}),
      }));
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(serializable));
  } catch {}
}

function soundToPad(sound: MyInstantsSound): MemePadSpec {
  return {
    id: `mi-${sound.id}`,
    label: sound.title.slice(0, 48),
    emoji: '🔊',
    key: '',
    source: 'myinstants',
    audioPath: sound.audioPath,
  };
}

/**
 * Viral Meme Soundboard with Built-In 14 MP3s, live MyInstants Trending (India/Global),
 * MyInstants Search, Pinned Favorites, LRU(30) AudioBuffer cache, WebRTC voice stream
 * injection with mic auto-ducking, ROOM_SESSION WS sync (`meme_play`/`meme_stop`),
 * and STOP ALL SFX cutoff.
 */
export class MemeSoundboardController {
  private rtc: RoomRtcEngine;
  private onToast: (msg: string) => void;
  private dialog: HTMLDialogElement;
  private gridEl: HTMLElement;
  private customGridEl: HTMLElement;
  private remoteGridEl: HTMLElement;
  private emptyMsgEl: HTMLElement;
  private trendingBarEl: HTMLElement;
  private searchBarEl: HTMLElement;
  private searchInputEl: HTMLInputElement;
  private searchClearBtn: HTMLButtonElement;
  private remoteStatusEl: HTMLElement;
  private addWrapEl: HTMLElement;
  private stopAllBtn: HTMLButtonElement;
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
  private favorites: MemePadSpec[] = [];
  private trendingCache = new Map<TrendingRegion, MemePadSpec[]>();
  private searchResults: MemePadSpec[] = [];
  private searchQuery = '';
  private searchTimer: number | null = null;
  private activeTab: SoundboardTab = 'builtin';
  private trendingRegion: TrendingRegion = 'in';
  private loadingRemote = false;
  private remoteError = '';

  // LRU cache of 30 decoded AudioBuffers
  private bufferCache = new Map<string, AudioBuffer>();
  private chosenEmoji = CUSTOM_EMOJIS[0];
  private pendingClip: { mime: string; base64: string; nameGuess: string } | null = null;

  private masterVolume = 0.85;
  private muted = false;
  private lastLocalTrigger = 0;
  private peerLastTrigger = new Map<string, number>();
  private onChangeCbs = new Set<() => void>();
  private activeFetchCtrl: AbortController | null = null;
  private fallbackAudioEl: HTMLAudioElement | null = null;
  private fallbackOscNode: OscillatorNode | null = null;
  private fallbackOscGain: GainNode | null = null;
  private readonly choke: SfxChokeController;

  constructor(rtc: RoomRtcEngine, onToast: (msg: string) => void) {
    this.rtc = rtc;
    this.onToast = onToast;
    this.choke = new SfxChokeController({
      onStopActive: () => {
        if (this.activeFetchCtrl) {
          this.activeFetchCtrl.abort();
          this.activeFetchCtrl = null;
        }
        if (this.fallbackAudioEl) {
          try {
            this.fallbackAudioEl.pause();
            this.fallbackAudioEl.currentTime = 0;
          } catch {}
          this.fallbackAudioEl = null;
        }
        if (this.fallbackOscNode) {
          try {
            this.fallbackOscNode.onended = null;
            this.fallbackOscNode.stop();
            this.fallbackOscNode.disconnect();
            this.fallbackOscGain?.disconnect();
          } catch {}
          this.fallbackOscNode = null;
          this.fallbackOscGain = null;
        }
        this.rtc.stopAllSfx();
      },
      onStateChange: (activeId) => {
        this.syncActivePadUi(activeId);
        this.emitChange();
      },
    });

    this.dialog = document.getElementById('soundboardDialog') as HTMLDialogElement;
    this.gridEl = document.getElementById('sbPadGrid')!;
    this.customGridEl = document.getElementById('sbCustomGrid')!;
    this.remoteGridEl = document.getElementById('sbRemoteGrid')!;
    this.emptyMsgEl = document.getElementById('sbEmptyMsg')!;
    this.trendingBarEl = document.getElementById('sbTrendingBar')!;
    this.searchBarEl = document.getElementById('sbSearchBar')!;
    this.searchInputEl = document.getElementById('sbSearchInput') as HTMLInputElement;
    this.searchClearBtn = document.getElementById('sbSearchClear') as HTMLButtonElement;
    this.remoteStatusEl = document.getElementById('sbRemoteStatus')!;
    this.addWrapEl = document.getElementById('sbAddWrap')!;
    this.stopAllBtn = document.getElementById('sbStopAll') as HTMLButtonElement;
    this.volInput = document.getElementById('sbVolume') as HTMLInputElement;
    this.muteToggle = document.getElementById('sbMute') as HTMLInputElement;
    this.feedEl = document.getElementById('sbLiveFeed')!;
    this.addFormEl = document.getElementById('sbAddForm')!;
    this.toggleAddBtn = document.getElementById('sbAddToggle') as HTMLButtonElement;
    this.fileInput = document.getElementById('sbCustomFile') as HTMLInputElement;
    this.nameInput = document.getElementById('sbCustomName') as HTMLInputElement;
    this.uploadErrEl = document.getElementById('sbCustomErr')!;

    this.favorites = loadFavoritesFromStorage();
    this.restorePrefs();
    this.renderEmojiPicker();
    this.wireControls();
    this.renderCurrentView();
    void this.loadManifestAndCustoms();
  }

  private emitChange(): void {
    for (const cb of this.onChangeCbs) cb();
  }

  private lruGet(key: string): AudioBuffer | undefined {
    const val = this.bufferCache.get(key);
    if (!val) return undefined;
    this.bufferCache.delete(key);
    this.bufferCache.set(key, val);
    return val;
  }

  private lruSet(key: string, buf: AudioBuffer): void {
    if (this.bufferCache.has(key)) this.bufferCache.delete(key);
    this.bufferCache.set(key, buf);
    while (this.bufferCache.size > LRU_CACHE_LIMIT) {
      const oldest = this.bufferCache.keys().next().value;
      if (!oldest) break;
      this.bufferCache.delete(oldest);
    }
  }

  private async loadManifestAndCustoms(): Promise<void> {
    try {
      const res = await fetch('/audio/memes/manifest.json');
      if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
        const data = (await res.json()) as { pads?: MemePadSpec[] };
        if (Array.isArray(data.pads) && data.pads.length > 0) {
          this.builtInPads = data.pads.map((p) => ({ ...p, source: 'builtin' }));
          if (!this.builtInPads.some((p) => p.id === 'winter-chime')) {
            this.builtInPads.push({ id: 'winter-chime', label: 'Winter Chime', emoji: '❄️', key: '', source: 'builtin' });
          }
        }
      }
    } catch {
      // Offline / cache fallback keeps DEFAULT_MEME_PADS intact
    }
    this.customPads = await loadCustomMemes();
    this.renderCurrentView();
    this.emitChange();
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

  isPinned(pad: MemePadSpec): boolean {
    const key = pad.audioPath || pad.id;
    return this.favorites.some((f) => (f.audioPath || f.id) === key);
  }

  togglePin(pad: MemePadSpec): boolean {
    if (pad.source === 'custom') return false;
    const key = pad.audioPath || pad.id;
    const exists = this.favorites.some((f) => (f.audioPath || f.id) === key);
    if (exists) {
      this.favorites = this.favorites.filter((f) => (f.audioPath || f.id) !== key);
    } else {
      this.favorites = [{ ...pad, key: pad.key ?? '' }, ...this.favorites].slice(0, 40);
    }
    saveFavoritesToStorage(this.favorites);
    this.renderCurrentView();
    this.emitChange();
    return !exists;
  }

  setTab(tab: SoundboardTab): void {
    this.activeTab = tab;
    this.remoteError = '';
    for (const btn of this.dialog.querySelectorAll<HTMLButtonElement>('[data-sb-tab]')) {
      const active = btn.dataset.sbTab === tab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    }
    this.renderCurrentView();
    this.emitChange();
    if (tab === 'trending' && !this.trendingCache.has(this.trendingRegion)) {
      void this.loadTrending(this.trendingRegion);
    }
  }

  getTab(): SoundboardTab {
    return this.activeTab;
  }

  getRegion(): TrendingRegion {
    return this.trendingRegion;
  }

  getSearchQuery(): string {
    return this.searchQuery;
  }

  getStatusText(): string {
    if (this.loadingRemote) return 'Loading…';
    if (this.remoteError) return this.remoteError;
    if (this.activeTab === 'trending') {
      const count = this.trendingCache.get(this.trendingRegion)?.length ?? 0;
      return count > 0 ? `${count} sounds` : '';
    }
    if (this.activeTab === 'search' && this.searchQuery) {
      return `${this.searchResults.length} results`;
    }
    if (this.activeTab === 'pinned') {
      return `${this.favorites.length} pinned`;
    }
    return '';
  }

  setRegion(region: TrendingRegion): void {
    this.trendingRegion = region;
    for (const btn of this.dialog.querySelectorAll<HTMLButtonElement>('[data-sb-region]')) {
      btn.classList.toggle('is-active', btn.dataset.sbRegion === region);
    }
    this.remoteError = '';
    this.renderCurrentView();
    this.emitChange();
    if (!this.trendingCache.has(region)) {
      void this.loadTrending(region);
    }
  }

  async loadTrending(region: TrendingRegion): Promise<void> {
    this.loadingRemote = true;
    this.remoteError = '';
    this.renderCurrentView();
    this.emitChange();
    try {
      const res = await fetch(`/api/myinstants/trending?region=${encodeURIComponent(region)}`);
      const data = (await res.json().catch(() => null)) as MyInstantsSound[] | { error?: string } | null;
      if (!res.ok || !Array.isArray(data)) {
        const msg =
          data && !Array.isArray(data) && typeof data.error === 'string'
            ? data.error
            : 'MyInstants unavailable right now. Use Built-In pads.';
        this.remoteError = msg;
        this.trendingCache.set(region, []);
      } else {
        const pads = data
          .filter((s) => s && typeof s.title === 'string' && isSafePath(s.audioPath))
          .slice(0, 30)
          .map(soundToPad);
        this.trendingCache.set(region, pads);
      }
    } catch {
      this.remoteError = 'Could not reach MyInstants. Use Built-In pads.';
    } finally {
      this.loadingRemote = false;
      this.renderCurrentView();
      this.emitChange();
    }
  }

  setSearchInput(raw: string): void {
    this.searchQuery = raw.trim().slice(0, 60);
    if (this.searchInputEl && this.searchInputEl.value !== raw) {
      this.searchInputEl.value = raw;
    }
    if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
    if (!this.searchQuery) {
      this.searchResults = [];
      this.remoteError = '';
      this.loadingRemote = false;
      this.renderCurrentView();
      this.emitChange();
      return;
    }
    this.loadingRemote = true;
    this.remoteError = '';
    this.renderCurrentView();
    this.emitChange();
    const q = this.searchQuery;
    this.searchTimer = window.setTimeout(() => {
      this.searchTimer = null;
      void this.runSearch(q);
    }, 300);
  }

  private async runSearch(q: string): Promise<void> {
    try {
      const res = await fetch(`/api/myinstants/search?q=${encodeURIComponent(q)}`);
      const data = (await res.json().catch(() => null)) as MyInstantsSound[] | { error?: string } | null;
      if (this.searchQuery !== q) return;
      if (!res.ok || !Array.isArray(data)) {
        this.remoteError =
          data && !Array.isArray(data) && typeof data.error === 'string'
            ? data.error
            : 'Search temporarily unavailable.';
        this.searchResults = [];
      } else {
        this.searchResults = data
          .filter((s) => s && typeof s.title === 'string' && isSafePath(s.audioPath))
          .slice(0, 30)
          .map(soundToPad);
      }
    } catch {
      if (this.searchQuery === q) {
        this.remoteError = 'Network issue searching MyInstants.';
        this.searchResults = [];
      }
    } finally {
      if (this.searchQuery === q) {
        this.loadingRemote = false;
        this.renderCurrentView();
        this.emitChange();
      }
    }
  }

  getActiveViewPads(): MemePadSpec[] {
    if (this.activeTab === 'builtin') return [...this.builtInPads, ...this.customPads];
    if (this.activeTab === 'trending') return this.trendingCache.get(this.trendingRegion) ?? [];
    if (this.activeTab === 'search') return this.searchResults;
    return this.favorites;
  }

  private renderCurrentView(): void {
    const isBuiltIn = this.activeTab === 'builtin';
    const isTrending = this.activeTab === 'trending';
    const isSearch = this.activeTab === 'search';
    const isPinned = this.activeTab === 'pinned';

    this.trendingBarEl.classList.toggle('hidden', !isTrending);
    this.searchBarEl.classList.toggle('hidden', !isSearch);
    this.addWrapEl.classList.toggle('hidden', !isBuiltIn);
    this.gridEl.classList.toggle('hidden', !isBuiltIn);
    this.customGridEl.classList.toggle('hidden', !isBuiltIn || this.customPads.length === 0);
    this.remoteGridEl.classList.toggle('hidden', isBuiltIn);
    this.remoteStatusEl.textContent = this.getStatusText();

    if (isBuiltIn) {
      this.gridEl.replaceChildren(...this.builtInPads.map((p) => this.createPadElement(p, false)));
      this.customGridEl.replaceChildren(...this.customPads.map((p) => this.createPadElement(p, true)));
      this.emptyMsgEl.classList.add('hidden');
      return;
    }

    const list = this.getActiveViewPads();
    this.remoteGridEl.replaceChildren(...list.map((p) => this.createPadElement(p, false)));
    if (this.loadingRemote) {
      this.emptyMsgEl.textContent = 'Fetching sounds from MyInstants…';
      this.emptyMsgEl.classList.remove('hidden');
    } else if (this.remoteError) {
      this.emptyMsgEl.textContent = this.remoteError;
      this.emptyMsgEl.classList.remove('hidden');
    } else if (list.length === 0) {
      this.emptyMsgEl.textContent = isPinned
        ? 'No pinned sounds yet. Tap ☆ on any Built-In, Trending, or Search sound to save it here.'
        : isSearch && !this.searchQuery
          ? 'Type a meme name above to search MyInstants live.'
          : 'No matching sounds found.';
      this.emptyMsgEl.classList.remove('hidden');
    } else {
      this.emptyMsgEl.classList.add('hidden');
    }
  }

  private createPadElement(pad: MemePadSpec, removable: boolean): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'sb-pad-wrap';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sb-pad';
    btn.dataset.soundId = pad.id;
    const isPlaying = this.choke.activeMemeId === pad.id;
    btn.classList.toggle('is-playing', isPlaying);
    btn.setAttribute('aria-pressed', String(isPlaying));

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
        this.renderCurrentView();
        this.emitChange();
      };
      wrap.appendChild(del);
    } else {
      const pinned = this.isPinned(pad);
      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = `sb-pad-pin${pinned ? ' is-pinned' : ''}`;
      pinBtn.textContent = pinned ? '★' : '☆';
      pinBtn.setAttribute('aria-label', `${pinned ? 'Unpin' : 'Pin'} ${pad.label}`);
      pinBtn.setAttribute('aria-pressed', String(pinned));
      pinBtn.onclick = (e) => {
        e.stopPropagation();
        synth.tap();
        const nowPinned = this.togglePin(pad);
        this.onToast(nowPinned ? `Pinned ${pad.label}` : `Unpinned ${pad.label}`);
      };
      wrap.appendChild(pinBtn);
    }
    return wrap;
  }

  private wireControls(): void {
    this.stopAllBtn.addEventListener('click', () => {
      synth.tap();
      this.stopAllSfx(true);
    });

    for (const btn of this.dialog.querySelectorAll<HTMLButtonElement>('[data-sb-tab]')) {
      btn.addEventListener('click', () => {
        synth.tap();
        const t = btn.dataset.sbTab as SoundboardTab;
        if (t) this.setTab(t);
      });
    }

    for (const btn of this.dialog.querySelectorAll<HTMLButtonElement>('[data-sb-region]')) {
      btn.addEventListener('click', () => {
        synth.tap();
        const r = btn.dataset.sbRegion === 'us' ? 'us' : 'in';
        this.setRegion(r);
      });
    }

    this.searchInputEl.addEventListener('input', () => {
      this.setSearchInput(this.searchInputEl.value);
    });
    this.searchClearBtn.addEventListener('click', () => {
      this.setSearchInput('');
      this.searchInputEl.focus();
    });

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
      this.customPads.push({
        id,
        label,
        emoji: this.chosenEmoji,
        key: '',
        source: 'custom',
        custom: { mime: entry.mime, base64: entry.base64 },
      });
      this.pendingClip = null;
      this.fileInput.value = '';
      this.nameInput.value = '';
      this.addFormEl.classList.add('hidden');
      this.toggleAddBtn.textContent = '+ Add Custom Meme';
      this.renderCurrentView();
      this.emitChange();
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

  onPadsChange(cb: () => void): () => void {
    this.onChangeCbs.add(cb);
    return () => this.onChangeCbs.delete(cb);
  }

  getPads(): MemePadSpec[] {
    return [...this.builtInPads, ...this.customPads];
  }

  getVolume(): number {
    return this.masterVolume;
  }

  setVolume(vol01: number): void {
    const clamped = Math.max(0, Math.min(1, vol01));
    this.masterVolume = clamped;
    this.volInput.value = String(Math.round(clamped * 100));
    try {
      localStorage.setItem('jv.sb.vol', String(Math.round(clamped * 100)));
    } catch {}
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.muteToggle.checked = muted;
    try {
      localStorage.setItem('jv.sb.muted', muted ? '1' : '0');
    } catch {}
  }

  getActiveMemeId(): string | null {
    return this.choke.activeMemeId;
  }

  private syncActivePadUi(activeId: string | null): void {
    for (const el of this.dialog.querySelectorAll<HTMLElement>('.sb-pad[data-sound-id]')) {
      const playing = Boolean(activeId && el.dataset.soundId === activeId);
      el.classList.toggle('is-playing', playing);
      el.setAttribute('aria-pressed', String(playing));
    }
  }

  stopAllSfx(broadcast = true): void {
    this.choke.stopAll();
    this.feedEl.textContent = 'Stopped all active sound effects.';
    if (broadcast && this.rtc.joined) {
      this.rtc.sendWs({ type: 'meme_stop' });
    }
    this.onToast('Stopped all SFX');
  }

  openUploader(): void {
    this.open();
    this.setTab('builtin');
    this.addFormEl.classList.remove('hidden');
    this.toggleAddBtn.textContent = 'Close Uploader';
    this.nameInput.focus();
  }

  async triggerPadById(id: string): Promise<void> {
    const pad =
      this.getActiveViewPads().find((p) => p.id === id) ??
      this.getPads().find((p) => p.id === id) ??
      this.favorites.find((p) => p.id === id);
    if (pad) await this.triggerPad(pad);
  }

  open(): void {
    if (!this.dialog.open) this.dialog.showModal();
  }

  async triggerBuiltin(id: string): Promise<boolean> {
    const pad = DEFAULT_MEME_PADS.find(p => p.id === id);
    return pad ? this.triggerPad(pad) : false;
  }

  async triggerPad(pad: MemePadSpec): Promise<boolean> {
    const now = Date.now();
    if (now - this.lastLocalTrigger < LOCAL_BOUNCE_MS) return false;
    this.lastLocalTrigger = now;

    // Immediately advance token & choke previous sound (even before async unlock/fetch!)
    const myToken = this.choke.beginPlay(pad.id);

    this.rtc.resumeAudioContext();
    await synth.unlock();
    if (!this.choke.isCurrent(myToken)) return false;

    this.pulsePad(pad.id);
    this.logTrigger('You', pad.emoji, pad.label);

    const { injected, started } = await this.playPad(pad, true, myToken);
    if (!this.choke.isCurrent(myToken)) return false;
    if (!started) {
      this.choke.cancelIfCurrent(myToken);
      return false;
    }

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
        const source = pad.audioPath ? 'myinstants' : 'builtin';
        this.rtc.sendWs({
          type: 'meme_play',
          source,
          id: pad.id,
          title: pad.label,
          emoji: pad.emoji,
          ...(source === 'myinstants' ? { audioPath: pad.audioPath } : {}),
          injected,
        });
      }
    }
    return true;
  }

  handleWsPacket(packet: Record<string, unknown>): void {
    if (packet.type === 'meme_stop') {
      this.choke.stopAll();
      const who = typeof packet.fromName === 'string' ? packet.fromName : 'Peer';
      this.feedEl.textContent = `${who} stopped all SFX.`;
      return;
    }
    if (packet.type !== 'meme_play') return;
    const fromId = typeof packet.from === 'string' ? packet.from : 'peer';
    const fromName = typeof packet.fromName === 'string' ? packet.fromName : 'Peer';
    const now = Date.now();
    const last = this.peerLastTrigger.get(fromId) ?? 0;
    if (now - last < REMOTE_BOUNCE_MS) return;
    this.peerLastTrigger.set(fromId, now);

    const source = packet.source === 'myinstants' ? 'myinstants' : 'builtin';
    const id = typeof packet.id === 'string' ? packet.id : '';
    const title = typeof packet.title === 'string' ? packet.title : 'Sound';
    const emoji = typeof packet.emoji === 'string' ? packet.emoji : '🔊';
    const audioPath = typeof packet.audioPath === 'string' ? packet.audioPath : undefined;

    this.pulsePad(id);
    this.logTrigger(fromName, emoji, title);

    // Avoid double playback if sender already injected SFX into their live connected WebRTC audio stream
    const member = this.rtc.members.get(fromId);
    const alreadyHeardViaRtc = packet.injected === true && Boolean(member?.ready && member.audioStream);
    if (alreadyHeardViaRtc) {
      // Still choke any previously playing local sound so remote voice/meme never stacks
      this.choke.stopAll();
      return;
    }

    if (source === 'myinstants' && isSafePath(audioPath)) {
      const padId = id || `mi-${title}`;
      const myToken = this.choke.beginPlay(padId);
      void this.playPad(
        { id: padId, label: title, emoji, key: '', source: 'myinstants', audioPath },
        false,
        myToken
      );
      return;
    }
    const builtIn = this.builtInPads.find((p) => p.id === id);
    if (builtIn) {
      const myToken = this.choke.beginPlay(builtIn.id);
      void this.playPad(builtIn, false, myToken);
    }
  }

  handlePacket(member: RoomMember, d: Record<string, unknown>): boolean {
    if (d.t !== 'sb' && d.t !== 'sb-custom') return false;
    const now = Date.now();
    const last = this.peerLastTrigger.get(member.peerId) ?? 0;
    if (now - last < REMOTE_BOUNCE_MS) return true;
    this.peerLastTrigger.set(member.peerId, now);

    if (d.t === 'sb') {
      const soundId = String(d.soundId ?? '');
      const pad = this.builtInPads.find((p) => p.id === soundId);
      if (!pad) return true;
      const myToken = this.choke.beginPlay(pad.id);
      this.pulsePad(pad.id);
      this.logTrigger(member.name, pad.emoji, pad.label);
      void this.playPad(pad, false, myToken);
      return true;
    }

    if (typeof d.data === 'string' && d.data.length <= 350_000 && typeof d.label === 'string') {
      const mime =
        typeof d.mime === 'string' && /^audio\/(mpeg|mp3|wav|x-wav|ogg)(;\s*codecs=[a-zA-Z0-9._-]+)?$/i.test(d.mime)
          ? d.mime
          : 'audio/mpeg';
      const label = d.label.trim().slice(0, 24) || 'Custom Meme';
      const emoji = typeof d.emoji === 'string' ? d.emoji.trim().slice(0, 4) || '🔥' : '🔥';
      const customId = typeof d.id === 'string' ? d.id : `remote-${label}`;
      const myToken = this.choke.beginPlay(customId);
      this.logTrigger(member.name, emoji, label);
      void this.playBase64Audio(d.data, mime, undefined, false, myToken);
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

  private async playPad(
    pad: MemePadSpec,
    injectToRoom: boolean,
    myToken: number
  ): Promise<{ injected: boolean; started: boolean }> {
    if (this.muted || this.masterVolume <= 0.01) return { injected: false, started: false };
    if (!this.choke.isCurrent(myToken)) return { injected: false, started: false };

    if (pad.custom) {
      return await this.playBase64Audio(pad.custom.base64, pad.custom.mime, pad.id, injectToRoom, myToken);
    }
    if (pad.audioPath && isSafePath(pad.audioPath)) {
      const proxyUrl = `/api/myinstants/audio?path=${encodeURIComponent(pad.audioPath)}`;
      const res = await this.playUrlAudio(proxyUrl, pad.audioPath, injectToRoom, myToken);
      if (!this.choke.isCurrent(myToken)) return { injected: false, started: false };
      if (res.ok) return { injected: res.injected, started: true };
      this.onToast(`Could not load "${pad.label}" right now.`);
      return { injected: false, started: false };
    }
    if (pad.file) {
      const res = await this.playUrlAudio(pad.file, pad.id, injectToRoom, myToken);
      if (!this.choke.isCurrent(myToken)) return { injected: false, started: false };
      if (res.ok) return { injected: res.injected, started: true };
    }
    if (!this.choke.isCurrent(myToken)) return { injected: false, started: false };
    this.playSynthFallback(pad.id, myToken);
    return { injected: false, started: true };
  }

  private async playUrlAudio(
    url: string,
    cacheKey: string,
    injectToRoom: boolean,
    myToken: number
  ): Promise<{ ok: boolean; injected: boolean }> {
    const ctx = this.rtc.getSfxAudioContext() ?? synth.getContext();
    if (!ctx) return { ok: false, injected: false };
    try {
      if (needsAudioResume(ctx.state)) await ctx.resume();
      if (!this.choke.isCurrent(myToken)) return { ok: false, injected: false };

      let buf = this.lruGet(cacheKey);
      if (!buf) {
        const ctrl = new AbortController();
        this.activeFetchCtrl = ctrl;
        let res: Response;
        try {
          res = await fetch(url, { signal: ctrl.signal });
        } finally {
          if (this.activeFetchCtrl === ctrl) this.activeFetchCtrl = null;
        }
        if (!this.choke.isCurrent(myToken)) return { ok: false, injected: false };
        if (!res.ok || res.headers.get('content-type')?.includes('text/html')) {
          return { ok: false, injected: false };
        }
        const arr = await res.arrayBuffer();
        if (!this.choke.isCurrent(myToken)) return { ok: false, injected: false };
        buf = await ctx.decodeAudioData(arr);
        this.lruSet(cacheKey, buf);
      }
      // Critical stale-token guard: late-arriving async fetch/decode NEVER interrupts newer tap
      if (!this.choke.isCurrent(myToken)) return { ok: false, injected: false };

      const { injected } = this.rtc.playSfxBuffer(buf, this.masterVolume, injectToRoom, () => {
        this.choke.finishPlay(myToken);
      });
      return { ok: true, injected };
    } catch {
      return { ok: false, injected: false };
    }
  }

  private async playBase64Audio(
    base64: string,
    mime: string,
    cacheKey?: string,
    injectToRoom = false,
    myToken = 0
  ): Promise<{ injected: boolean; started: boolean }> {
    if (this.muted || this.masterVolume <= 0.01) return { injected: false, started: false };
    if (!this.choke.isCurrent(myToken)) return { injected: false, started: false };
    const ctx = this.rtc.getSfxAudioContext() ?? synth.getContext();
    if (!ctx) return { injected: false, started: false };
    try {
      if (needsAudioResume(ctx.state)) await ctx.resume();
      if (!this.choke.isCurrent(myToken)) return { injected: false, started: false };
      let buf = cacheKey ? this.lruGet(cacheKey) : undefined;
      if (!buf) {
        const raw = atob(base64);
        const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
        buf = await ctx.decodeAudioData(bytes.buffer.slice(0));
        if (cacheKey) this.lruSet(cacheKey, buf);
      }
      if (!this.choke.isCurrent(myToken)) return { injected: false, started: false };
      const { injected } = this.rtc.playSfxBuffer(buf, this.masterVolume, injectToRoom, () => {
        this.choke.finishPlay(myToken);
      });
      return { injected, started: true };
    } catch {
      if (!this.choke.isCurrent(myToken)) return { injected: false, started: false };
      try {
        const audio = new Audio(`data:${mime};base64,${base64}`);
        audio.volume = this.masterVolume;
        audio.onended = () => {
          if (this.fallbackAudioEl === audio) this.fallbackAudioEl = null;
          this.choke.finishPlay(myToken);
        };
        this.fallbackAudioEl = audio;
        void audio.play().catch(() => {
          if (this.fallbackAudioEl === audio) this.fallbackAudioEl = null;
          this.choke.cancelIfCurrent(myToken);
        });
        return { injected: false, started: true };
      } catch {}
      return { injected: false, started: false };
    }
  }

  private playSynthFallback(id: string, myToken: number): void {
    if (id === 'winter-chime') {
      synth.playWinterChime();
      window.setTimeout(() => {
        this.choke.finishPlay(myToken);
      }, 1450);
      return;
    }
    const ctx = synth.getContext();
    if (!ctx || !this.choke.isCurrent(myToken)) return;
    if (needsAudioResume(ctx.state)) void ctx.resume().catch(() => {});
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(this.masterVolume * 0.45, t);
    g.connect(ctx.destination);
    const osc = ctx.createOscillator();
    osc.type = id === 'vine-boom' ? 'sine' : 'sawtooth';
    osc.frequency.setValueAtTime(id === 'vine-boom' ? 120 : 480, t);
    osc.frequency.exponentialRampToValueAtTime(id === 'vine-boom' ? 38 : 180, t + 0.32);
    osc.connect(g);
    this.fallbackOscNode = osc;
    this.fallbackOscGain = g;
    osc.onended = () => {
      if (this.fallbackOscNode === osc) {
        this.fallbackOscNode = null;
        this.fallbackOscGain = null;
      }
      try {
        osc.disconnect();
        g.disconnect();
      } catch {}
      this.choke.finishPlay(myToken);
    };
    osc.start(t);
    osc.stop(t + 0.34);
  }
}
