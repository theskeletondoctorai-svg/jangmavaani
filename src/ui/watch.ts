import { visibleInterval } from './visible-interval';
import { synth } from '../audio/synth';
import type { RoomRtcEngine } from '../net/rtc';
import type { RoomMember } from '../types';
import { createDjQueuePanel } from './dj-queue-ui';

export interface WatchState {
  active: boolean;
  kind: 'youtube' | 'local';
  videoId: string;
  title: string;
  playing: boolean;
  positionSec: number;
  updatedAt: number;
  by: string;
}

export function extractYouTubeId(raw: string): string | null {
  const input = raw.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(input)) return input;
  try {
    const u = new URL(input.startsWith('http') ? input : `https://${input}`);
    const host = u.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = u.pathname.split('/').filter(Boolean)[0] ?? '';
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
      const v = u.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = u.pathname.split('/').filter(Boolean);
      const idx = parts.findIndex((p) => ['embed', 'shorts', 'live'].includes(p));
      if (idx >= 0 && parts[idx + 1] && /^[a-zA-Z0-9_-]{11}$/.test(parts[idx + 1])) {
        return parts[idx + 1];
      }
    }
  } catch {
    return null;
  }
  return null;
}

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

/**
 * Watch Together synced theater controller (YouTube privacy-enhanced embeds + local media sync).
 */
export class WatchTogetherController {
  private rtc: RoomRtcEngine;
  private onToast: (msg: string) => void;

  private theaterEl = document.getElementById('watchTheater')!;
  private stageWrap = document.getElementById('watchMediaWrap')!;
  private statusEl = document.getElementById('watchStatus')!;
  private timeEl = document.getElementById('watchTime')!;
  private urlInput = document.getElementById('watchUrlInput') as HTMLInputElement;
  private fileInput = document.getElementById('watchFileInput') as HTMLInputElement;
  private playBtn = document.getElementById('watchPlayBtn') as HTMLButtonElement;

  private iframe: HTMLIFrameElement | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private localBlobUrl: string | null = null;
  private clockTimer: (()=>void) | null = null;
  private applyingRemote = false;

  private state: WatchState = {
    active: false,
    kind: 'youtube',
    videoId: '',
    title: '',
    playing: false,
    positionSec: 0,
    updatedAt: Date.now(),
    by: '',
  };

  private djPanel: { el: HTMLElement; destroy: () => void } | null = null;

  constructor(rtc: RoomRtcEngine, onToast: (msg: string) => void) {
    this.rtc = rtc;
    this.onToast = onToast;
    this.wireControls();
    this.djPanel = createDjQueuePanel(rtc, 'watch', onToast);
    this.theaterEl.appendChild(this.djPanel.el);
  }

  private wireControls(): void {
    document.getElementById('watchLoadBtn')?.addEventListener('click', () => {
      synth.tap();
      const id = extractYouTubeId(this.urlInput.value);
      if (!id) {
        this.onToast('Paste a valid YouTube link or 11-character video ID.');
        return;
      }
      this.loadYouTube(id, true);
    });

    this.urlInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        document.getElementById('watchLoadBtn')?.click();
      }
    });

    document.getElementById('watchLocalBtn')?.addEventListener('click', () => {
      synth.tap();
      this.fileInput.click();
    });

    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (!file) return;
      this.loadLocalFile(file, true);
    });

    this.playBtn.addEventListener('click', () => {
      synth.tap();
      if (!this.state.active) return;
      this.setPlaying(!this.state.playing, true);
    });

    document.getElementById('watchBack10')?.addEventListener('click', () => {
      synth.tap();
      this.seekRelative(-10);
    });
    document.getElementById('watchFwd10')?.addEventListener('click', () => {
      synth.tap();
      this.seekRelative(10);
    });
    document.getElementById('watchSyncBtn')?.addEventListener('click', () => {
      synth.tap();
      this.broadcastCurrentState();
      this.onToast('Playback position synced to room.');
    });
    document.getElementById('watchCloseBtn')?.addEventListener('click', () => {
      synth.tap();
      this.close(true);
    });
  }

  openPanel(): void {
    this.theaterEl.classList.remove('hidden');
    this.urlInput.focus();
  }

  private currentPosition(): number {
    if (this.state.kind === 'local' && this.videoEl) {
      return this.videoEl.currentTime || 0;
    }
    if (!this.state.playing) return this.state.positionSec;
    return this.state.positionSec + Math.max(0, (Date.now() - this.state.updatedAt) / 1000);
  }

  private startClockUi(): void {
    if (this.clockTimer) this.clockTimer();
    this.clockTimer = visibleInterval(() => {
      if (!this.state.active) return;
      this.timeEl.textContent = formatTime(this.currentPosition());
    }, 500);
  }

  private sendYtCommand(func: string, args: unknown[] = []): void {
    if (!this.iframe?.contentWindow) return;
    this.iframe.contentWindow.postMessage(
      JSON.stringify({ event: 'command', func, args }),
      'https://www.youtube-nocookie.com'
    );
  }

  private loadYouTube(videoId: string, broadcast: boolean, initialPos = 0, playing = true, title?: string): void {
    this.cleanupMedia();
    this.theaterEl.classList.remove('hidden');

    const iframe = document.createElement('iframe');
    iframe.className = 'watch-frame';
    const startSec = Math.max(0, Math.floor(initialPos));
    iframe.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?enablejsapi=1&rel=0&playsinline=1&start=${startSec}`;
    iframe.title = 'Watch Together player';
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    iframe.allowFullscreen = true;
    this.stageWrap.replaceChildren(iframe);
    this.iframe = iframe;

    const cleanTitle = typeof title === 'string' && title.trim() ? title.trim().slice(0, 72) : `YouTube · ${videoId}`;
    this.state = {
      active: true,
      kind: 'youtube',
      videoId,
      title: cleanTitle,
      playing,
      positionSec: initialPos,
      updatedAt: Date.now(),
      by: broadcast ? this.rtc.name : this.state.by,
    };

    iframe.addEventListener('load', () => {
      if (this.state.playing) {
        this.sendYtCommand('playVideo');
      }
    });

    this.updateUi();
    this.startClockUi();
    if (broadcast) this.broadcastCurrentState();
  }

  private loadLocalFile(file: File, broadcast: boolean): void {
    this.cleanupMedia();
    this.theaterEl.classList.remove('hidden');

    const url = URL.createObjectURL(file);
    this.localBlobUrl = url;

    const video = document.createElement('video');
    video.className = 'watch-frame';
    video.src = url;
    video.controls = true;
    video.playsInline = true;

    video.addEventListener('play', () => {
      if (this.applyingRemote) return;
      this.state.playing = true;
      this.state.positionSec = video.currentTime;
      this.state.updatedAt = Date.now();
      this.updateUi();
      this.broadcastCurrentState();
    });
    video.addEventListener('pause', () => {
      if (this.applyingRemote) return;
      this.state.playing = false;
      this.state.positionSec = video.currentTime;
      this.state.updatedAt = Date.now();
      this.updateUi();
      this.broadcastCurrentState();
    });
    video.addEventListener('seeked', () => {
      if (this.applyingRemote) return;
      this.state.positionSec = video.currentTime;
      this.state.updatedAt = Date.now();
      this.broadcastCurrentState();
    });

    this.stageWrap.replaceChildren(video);
    this.videoEl = video;

    this.state = {
      active: true,
      kind: 'local',
      videoId: '',
      title: file.name.slice(0, 48),
      playing: false,
      positionSec: 0,
      updatedAt: Date.now(),
      by: this.rtc.name,
    };
    this.updateUi();
    this.startClockUi();
    if (broadcast) this.broadcastCurrentState();
  }

  private setPlaying(playing: boolean, broadcast: boolean): void {
    const pos = this.currentPosition();
    this.state.positionSec = pos;
    this.state.playing = playing;
    this.state.updatedAt = Date.now();

    if (this.state.kind === 'youtube') {
      this.sendYtCommand(playing ? 'playVideo' : 'pauseVideo');
    } else if (this.videoEl) {
      this.applyingRemote = true;
      if (playing) void this.videoEl.play().catch(() => {});
      else this.videoEl.pause();
      window.setTimeout(() => {
        this.applyingRemote = false;
      }, 150);
    }

    this.updateUi();
    if (broadcast) this.broadcastCurrentState();
  }

  private seekRelative(deltaSec: number): void {
    if (!this.state.active) return;
    const next = Math.max(0, this.currentPosition() + deltaSec);
    this.seekTo(next, true);
  }

  private seekTo(posSec: number, broadcast: boolean): void {
    this.state.positionSec = Math.max(0, posSec);
    this.state.updatedAt = Date.now();
    if (this.state.kind === 'youtube') {
      this.sendYtCommand('seekTo', [this.state.positionSec, true]);
    } else if (this.videoEl) {
      this.applyingRemote = true;
      this.videoEl.currentTime = this.state.positionSec;
      window.setTimeout(() => {
        this.applyingRemote = false;
      }, 150);
    }
    this.timeEl.textContent = formatTime(this.state.positionSec);
    if (broadcast) this.broadcastCurrentState();
  }

  private broadcastCurrentState(): void {
    if (!this.rtc.joined) return;
    const pos = this.currentPosition();
    this.state.positionSec = pos;
    this.state.updatedAt = Date.now();
    this.rtc.broadcast({
      t: 'watchState',
      active: this.state.active,
      kind: this.state.kind,
      videoId: this.state.videoId,
      title: this.state.title,
      playing: this.state.playing,
      positionSec: pos,
      sentAt: Date.now(),
    });
    this.rtc.sendWs({
      type: 'watch',
      active: this.state.active,
      kind: this.state.kind,
      videoId: this.state.videoId,
      title: this.state.title,
      playing: this.state.playing,
      positionSec: pos,
    });
  }

  handleWsPacket(packet: Record<string, unknown>): void {
    const raw = packet.watch as Record<string, unknown> | null | undefined;
    if (!raw || typeof raw !== 'object') return;
    const isReplay = packet.replay === true;
    const byName = typeof raw.by === 'string' && raw.by.trim() ? raw.by.trim().slice(0, 24) : 'Peer';
    if (isReplay && raw.active !== true) return;
    this.applyRemoteWatchState(byName, raw, isReplay);
  }

  handlePacket(member: RoomMember, d: Record<string, unknown>): boolean {
    if (d.t !== 'watchState') return false;
    this.applyRemoteWatchState(member.name, d, false);
    return true;
  }

  private applyRemoteWatchState(byName: string, d: Record<string, unknown>, isReplay: boolean): void {
    if (d.active === false) {
      this.close(false);
      if (!isReplay) this.onToast(`${byName} closed Watch Together.`);
      return;
    }

    const kind = d.kind === 'local' ? 'local' : 'youtube';
    const playing = d.playing === true;
    const rawPos = typeof d.positionSec === 'number' && Number.isFinite(d.positionSec) ? d.positionSec : 0;
    const sentAtRaw =
      typeof d.sentAt === 'number' && Number.isFinite(d.sentAt)
        ? d.sentAt
        : typeof d.updatedAt === 'number' && Number.isFinite(d.updatedAt)
          ? d.updatedAt
          : Date.now();
    const drift = playing ? Math.min(6, Math.max(0, (Date.now() - sentAtRaw) / 1000)) : 0;
    const targetPos = Math.min(86400, Math.max(0, rawPos + drift));

    if (kind === 'youtube') {
      const vid = typeof d.videoId === 'string' ? extractYouTubeId(d.videoId) : null;
      if (!vid) return;
      const remoteTitle =
        typeof d.title === 'string' && d.title.trim() ? d.title.trim().slice(0, 72) : undefined;
      this.state.by = byName;
      if (!this.state.active || this.state.kind !== 'youtube' || this.state.videoId !== vid) {
        this.loadYouTube(vid, false, targetPos, playing, remoteTitle);
        this.onToast(isReplay ? `Resumed Watch Together · ${this.state.title}` : `${byName} started Watch Together.`);
        return;
      }
      if (remoteTitle && remoteTitle !== this.state.title && this.state.title === `YouTube · ${vid}`) {
        this.state.title = remoteTitle;
        this.updateUi();
      }
      const diff = Math.abs(this.currentPosition() - targetPos);
      if (diff > 1.8) {
        this.seekTo(targetPos, false);
      }
      if (this.state.playing !== playing) {
        this.setPlaying(playing, false);
      }
      return;
    }

    // Local file sync: align playback if peer has the same local video loaded
    this.state.by = byName;
    this.theaterEl.classList.remove('hidden');
    if (this.videoEl) {
      const diff = Math.abs(this.videoEl.currentTime - targetPos);
      if (diff > 1.2) this.seekTo(targetPos, false);
      if (this.state.playing !== playing) this.setPlaying(playing, false);
    } else {
      this.statusEl.textContent = `${byName} is watching local file "${String(d.title ?? 'video').slice(0, 32)}". Pick the same file to sync.`;
    }
  }

  private updateUi(): void {
    this.playBtn.textContent = this.state.playing ? 'Pause' : 'Play';
    this.timeEl.textContent = formatTime(this.currentPosition());
    this.statusEl.textContent = this.state.active
      ? `${this.state.title}${this.state.by ? ` · ${this.state.by}` : ''}`
      : 'Load a YouTube link or local video to watch in sync.';
  }

  private cleanupMedia(): void {
    if (this.clockTimer) {
      this.clockTimer();
      this.clockTimer = null;
    }
    this.iframe = null;
    if (this.videoEl) {
      this.videoEl.pause();
      this.videoEl.src = '';
      this.videoEl = null;
    }
    if (this.localBlobUrl) {
      URL.revokeObjectURL(this.localBlobUrl);
      this.localBlobUrl = null;
    }
    this.stageWrap.replaceChildren();
  }

  close(broadcast = false): void {
    this.cleanupMedia();
    this.state.active = false;
    this.state.playing = false;
    this.state.videoId = '';
    this.theaterEl.classList.add('hidden');
    if (broadcast && this.rtc.joined) {
      this.rtc.broadcast({ t: 'watchState', active: false });
      this.rtc.sendWs({ type: 'watch', active: false });
    }
  }
}
