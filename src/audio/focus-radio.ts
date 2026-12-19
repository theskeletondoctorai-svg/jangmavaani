export interface FocusStation {
  id: string;
  label: string;
  hint: string;
  videoId: string;
}

export const FOCUS_STATIONS: readonly FocusStation[] = [
  { id: 'lofi-girl', label: 'Lofi Girl · Study Beats', hint: 'Chill instrumental beats', videoId: 'jfKfPfyJRdk' },
  { id: 'rain-piano', label: 'Rain & Soft Piano', hint: 'Gentle rain + warm keys', videoId: 'q76bMs-NwRk' },
  { id: 'desi-lofi', label: 'Midnight / Chill Lo-Fi', hint: 'Late-night study mix', videoId: 'lTRiuFIWV54' },
  { id: 'fireplace-jazz', label: 'Cozy Fireplace Jazz', hint: 'Warm acoustic cafe jazz', videoId: 'Dx5qFachd3A' },
  { id: 'synthwave', label: 'Midnight Synthwave', hint: 'Retrowave chill beats', videoId: '4xDzrJKXOOY' },
];

export type FocusSourceKind = 'off' | 'youtube' | 'local';

/**
 * Clean real-music Focus Radio controller using YouTube privacy-enhanced embeds + local audio files.
 * Persists smoothly across Focus dialog open/close while keeping a mini docked controller.
 */
export class FocusRadio {
  kind: FocusSourceKind = 'off';
  stationId = 'off';
  title = 'Off';
  videoId = '';
  playing = false;
  muted = false;
  volume = 0.55;

  private hostEl: HTMLElement | null = null;
  private dockHostEl: HTMLElement | null = null;
  private slotEl: HTMLElement | null = null;
  private iframe: HTMLIFrameElement | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private localUrl: string | null = null;
  private listeners = new Set<() => void>();

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    this.syncDockUi();
    for (const fn of this.listeners) fn();
  }

  private ensureHosts(): void {
    if (!this.dockHostEl) {
      const dock = document.createElement('div');
      dock.className = 'focus-mini-bar hidden';
      dock.id = 'focusMiniBar';
      dock.setAttribute('role', 'region');
      dock.setAttribute('aria-label', 'Focus Radio mini player');

      const dot = document.createElement('i');
      dot.className = 'focus-live-dot';
      const title = document.createElement('span');
      title.className = 'focus-mini-title';
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'btn-glass focus-mini-btn';
      toggleBtn.textContent = 'Pause';
      toggleBtn.onclick = () => this.togglePlay();

      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.className = 'btn-glass focus-mini-btn';
      stopBtn.textContent = 'Stop';
      stopBtn.onclick = () => this.stop();

      const frameDock = document.createElement('div');
      frameDock.className = 'focus-frame-host';
      this.hostEl = frameDock;

      dock.append(dot, title, toggleBtn, stopBtn, frameDock);
      document.body.appendChild(dock);
      this.dockHostEl = dock;
    }
  }

  private syncDockUi(): void {
    if (!this.dockHostEl) return;
    const showMini = this.kind !== 'off' && !this.slotEl;
    this.dockHostEl.classList.toggle('hidden', this.kind === 'off');
    this.dockHostEl.classList.toggle('is-compact', !showMini && this.kind !== 'off');
    const titleEl = this.dockHostEl.querySelector('.focus-mini-title');
    if (titleEl) titleEl.textContent = `${this.playing ? 'Live' : 'Paused'} · ${this.title}`;
    const toggleBtn = this.dockHostEl.querySelector<HTMLButtonElement>('.focus-mini-btn');
    if (toggleBtn) toggleBtn.textContent = this.playing ? 'Pause' : 'Play';
  }

  attachDialogSlot(slot: HTMLElement | null): void {
    this.ensureHosts();
    this.slotEl = slot;
    if (!this.hostEl || !this.dockHostEl) return;
    if (slot) {
      slot.appendChild(this.hostEl);
      this.hostEl.classList.add('in-dialog');
    } else {
      this.dockHostEl.appendChild(this.hostEl);
      this.hostEl.classList.remove('in-dialog');
    }
    this.syncDockUi();
  }

  private postYt(func: string, args: unknown[] = []): void {
    if (!this.iframe?.contentWindow) return;
    this.iframe.contentWindow.postMessage(
      JSON.stringify({ event: 'command', func, args }),
      'https://www.youtube-nocookie.com'
    );
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0.55));
    const effective = this.muted ? 0 : this.volume;
    if (this.audioEl) this.audioEl.volume = effective;
    this.postYt('setVolume', [Math.round(effective * 100)]);
    this.emit();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.setVolume(this.volume);
  }

  togglePlay(): void {
    if (this.kind === 'off') return;
    this.playing = !this.playing;
    if (this.kind === 'youtube') {
      this.postYt(this.playing ? 'playVideo' : 'pauseVideo');
    } else if (this.audioEl) {
      if (this.playing) void this.audioEl.play().catch(() => {});
      else this.audioEl.pause();
    }
    this.emit();
  }

  playPreset(stationId: string): void {
    if (stationId === 'off') {
      this.stop();
      return;
    }
    const station = FOCUS_STATIONS.find((s) => s.id === stationId);
    if (!station) return;
    this.playYouTube(station.videoId, station.label, station.id);
  }

  playYouTube(videoId: string, label?: string, stationId = 'custom'): void {
    if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return;
    this.cleanupMedia();
    this.ensureHosts();
    this.kind = 'youtube';
    this.stationId = stationId;
    this.videoId = videoId;
    this.title = (label || `YouTube · ${videoId}`).slice(0, 48);
    this.playing = true;

    const iframe = document.createElement('iframe');
    iframe.className = 'focus-yt-frame';
    iframe.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?enablejsapi=1&autoplay=1&rel=0&playsinline=1`;
    iframe.title = `${this.title} Focus Radio player`;
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture';
    iframe.addEventListener('load', () => {
      this.postYt('setVolume', [Math.round((this.muted ? 0 : this.volume) * 100)]);
      if (this.playing) this.postYt('playVideo');
    });

    this.hostEl?.replaceChildren(iframe);
    this.iframe = iframe;
    this.emit();
  }

  playLocalFile(file: File): void {
    this.cleanupMedia();
    this.ensureHosts();
    const url = URL.createObjectURL(file);
    this.localUrl = url;
    this.kind = 'local';
    this.stationId = 'local';
    this.videoId = '';
    this.title = file.name.replace(/\.[^.]+$/, '').slice(0, 42) || 'Local Track';
    this.playing = true;

    const audio = document.createElement('audio');
    audio.src = url;
    audio.loop = true;
    audio.controls = true;
    audio.volume = this.muted ? 0 : this.volume;
    audio.className = 'focus-local-audio';
    void audio.play().catch(() => {});

    this.hostEl?.replaceChildren(audio);
    this.audioEl = audio;
    this.emit();
  }

  private cleanupMedia(): void {
    this.iframe = null;
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.src = '';
      this.audioEl = null;
    }
    if (this.localUrl) {
      URL.revokeObjectURL(this.localUrl);
      this.localUrl = null;
    }
    this.hostEl?.replaceChildren();
  }

  stop(): void {
    this.cleanupMedia();
    this.kind = 'off';
    this.stationId = 'off';
    this.videoId = '';
    this.title = 'Off';
    this.playing = false;
    this.emit();
  }
}
