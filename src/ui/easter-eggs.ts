import {
  ALL_SIGNALS,
  SECRET_FREQUENCIES,
  hasSignal,
  matchSecretFrequency,
  readDiscoveredSignals,
  unlockSignal,
  type SignalId,
} from '../config/easterEggs';
import { synth, safeVibrate } from '../audio/synth';
import type { RoomRtcEngine } from '../net/rtc';

export interface EasterEggCallbacks {
  rtc: RoomRtcEngine;
  toast: (msg: string) => void;
  clearVisibleChat: () => void;
  addSystemMessage: (text: string) => void;
  onUnlockFinish?: () => void;
}

const CRICKETS_SILENCE_MS = 25_000;
const CRICKETS_COOLDOWN_MS = 180_000;

export class EasterEggsController {
  private cb: EasterEggCallbacks;
  private activeCode = '';
  private ghostMode = false;
  private numbersActive = false;
  private bassMode = false;
  private bassRaf = 0;
  private lastBassDraw = 0;
  private sdRunning = false;
  private sdTimers: number[] = [];

  private lastVoiceActivityAt = Date.now();
  private lastCricketsAt = -CRICKETS_COOLDOWN_MS;
  private cricketsInterval: number | null = null;
  private cricketsStopTimer: number | null = null;
  private whisperBadgeEl: HTMLElement | null = null;

  constructor(cb: EasterEggCallbacks) {
    this.cb = cb;
    this.syncStealthChromeVisibility();
    this.syncSignalsBadges();
    window.addEventListener('janga:signals', () => {
      this.syncStealthChromeVisibility();
      this.syncSignalsBadges();
    });
  }

  isGhostMode(): boolean {
    return this.ghostMode;
  }

  isBassMode(): boolean {
    return this.bassMode;
  }

  syncStealthChromeVisibility(): void {
    const unlocked = hasSignal('creator_frequency');
    document.querySelectorAll<HTMLElement>('[data-secret-finish="stealth-chrome"]').forEach((el) => {
      el.hidden = !unlocked;
      el.classList.toggle('hidden', !unlocked);
    });
  }

  syncSignalsBadges(): void {
    const found = readDiscoveredSignals();
    const count = found.length;
    document.querySelectorAll<HTMLElement>('[data-signals-badge]').forEach((btn) => {
      btn.classList.toggle('hidden', count === 0);
      btn.textContent = `Signals found · ${count} / ${ALL_SIGNALS.length}`;
    });
  }

  openSignalsDialog(): void {
    let dlg = document.getElementById('signalsFoundDialog') as HTMLDialogElement | null;
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'signalsFoundDialog';
      dlg.className = 'signals-dialog';
      dlg.setAttribute('aria-label', 'Signals found');
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg) dlg?.close();
      });
      document.body.appendChild(dlg);
    }
    const found = new Set(readDiscoveredSignals());
    dlg.replaceChildren();

    const head = document.createElement('div');
    head.className = 'signals-head';
    const title = document.createElement('h2');
    title.textContent = `Signals found · ${found.size} / ${ALL_SIGNALS.length}`;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'dst-close';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Close signals list');
    closeBtn.addEventListener('click', () => dlg?.close());
    head.append(title, closeBtn);

    const list = document.createElement('div');
    list.className = 'signals-list';
    for (const sig of ALL_SIGNALS) {
      const unlocked = found.has(sig.id);
      const item = document.createElement('div');
      item.className = `signal-row${unlocked ? ' is-unlocked' : ''}`;
      const rowHead = document.createElement('strong');
      rowHead.textContent = unlocked ? `● ${sig.title}` : '○ Unknown Signal';
      const desc = document.createElement('small');
      desc.textContent = unlocked && sig.reward ? `${sig.reward}` : sig.hint;
      item.append(rowHead, desc);
      list.appendChild(item);
    }

    const share = document.createElement('button');
    share.type = 'button';
    share.className = 'passport-share';
    share.textContent = 'Share Signal Passport';
    share.disabled = true;
    const status = document.createElement('small');
    status.className = 'passport-status';
    status.setAttribute('role', 'status');
    const callsign = this.cb.rtc.joined
      ? this.cb.rtc.name
      : document.querySelector<HTMLInputElement>('#name')?.value ?? '';
    // Prepare the local PNG only in this dialog. A tap can then invoke Web Share
    // synchronously, without losing transient activation to font loading or encoding.
    const prepare = async () => {
      share.disabled = true;
      status.textContent = 'Preparing passport…';
      try {
        const { createPassportPng, sharePassport, passportCallsign } = await import('./signal-passport');
        const png = await createPassportPng(found, callsign);
        if (!share.isConnected || !dlg?.open) return;
        status.textContent = 'Callsign · ' + passportCallsign(callsign);
        share.onclick = async () => {
          share.disabled = true;
          try {
            const result = await sharePassport(png);
            if (result === 'downloaded') status.textContent = 'PNG download started.';
            if (result === 'shared') status.textContent = 'Passport shared.';
          } catch {
            status.textContent = 'Could not share. Please try again.';
          } finally {
            share.disabled = false;
          }
        };
      } catch {
        status.textContent = 'Could not create the PNG. Tap to retry.';
        share.onclick = prepare;
      } finally {
        share.disabled = false;
      }
    };
    dlg.append(head, share, status, list);
    dlg.addEventListener('close', () => { share.onclick = null; }, { once: true });
    void prepare();
    if (!dlg.open) dlg.showModal();
  }

  private recordUnlock(id: SignalId): void {
    const res = unlockSignal(id);
    if (res.unlockedNow) {
      const meta = ALL_SIGNALS.find((s) => s.id === id);
      if (meta) {
        this.cb.toast(
          meta.reward ? `Signal unlocked: ${meta.title} — ${meta.reward}` : `Signal unlocked: ${meta.title}`
        );
      }
      this.syncSignalsBadges();
      this.syncStealthChromeVisibility();
    }
  }

  onEnterRoom(code: string, peerCount: number): void {
    this.activeCode = code;
    this.lastVoiceActivityAt = Date.now();
    this.startCricketsMonitor();

    const sig = matchSecretFrequency(code);
    if (code === SECRET_FREQUENCIES.GHOST_CHANNEL) {
      this.ghostMode = true;
      document.body.classList.add('fx-ghost-vignette');
      this.mountWhisperBadge(true);
      synth.playStaticSweep(1.5);
      this.recordUnlock('ghost_channel');
    } else {
      this.ghostMode = false;
      document.body.classList.remove('fx-ghost-vignette');
      this.mountWhisperBadge(false);
    }

    if (code === SECRET_FREQUENCIES.CRT_PHOSPHOR) {
      document.body.classList.add('fx-crt-scanlines');
      synth.setMechanicalRelayMode(true);
      this.recordUnlock('crt_phosphor');
    } else {
      document.body.classList.remove('fx-crt-scanlines');
      synth.setMechanicalRelayMode(false);
    }

    if (code === SECRET_FREQUENCIES.NUMBERS_STATION) {
      this.recordUnlock('numbers_station');
      this.syncNumbersStation(peerCount);
    } else {
      this.stopNumbersStation();
    }

    if (code === SECRET_FREQUENCIES.CREATOR_FREQUENCY) {
      synth.playStealthBootChime();
      this.flashCreatorBanner('TX–04 // ENGINEERED BY AADIL SH (ASH)');
      this.recordUnlock('creator_frequency');
      this.cb.onUnlockFinish?.();
    }

    if (code === SECRET_FREQUENCIES.HOLIDAY_FREQUENCY) {
      synth.playWinterChime();
      this.flashCreatorBanner('DEC 25 // WINTER FREQUENCY ACTIVE');
      this.recordUnlock('holiday_frequency');
    }

    if (sig) {
      this.syncSignalsBadges();
    }
  }

  onPeerCountChange(peerCount: number): void {
    if (this.activeCode === SECRET_FREQUENCIES.NUMBERS_STATION) {
      this.syncNumbersStation(peerCount);
    }
    if (peerCount < 2) {
      synth.stopCrickets();
    }
  }

  onVoiceActivity(): void {
    this.lastVoiceActivityAt = Date.now();
    this.clearCricketsStopTimer();
    synth.stopCrickets();
  }

  onLeaveRoom(): void {
    this.activeCode = '';
    this.ghostMode = false;
    document.body.classList.remove('fx-ghost-vignette', 'fx-crt-scanlines', 'fx-bass-mode');
    this.mountWhisperBadge(false);
    synth.setMechanicalRelayMode(false);
    this.stopNumbersStation();
    this.stopCricketsMonitor();
    this.stopBassLoop();
    this.bassMode = false;
    for (const id of this.sdTimers) window.clearTimeout(id);
    this.sdTimers = [];
    this.sdRunning = false;
    document.getElementById('selfDestructHud')?.remove();
    document.getElementById('room')?.classList.remove('is-sd-shaking');
  }

  private mountWhisperBadge(show: boolean): void {
    if (!show) {
      this.whisperBadgeEl?.remove();
      this.whisperBadgeEl = null;
      return;
    }
    if (this.whisperBadgeEl) return;
    const tabs = document.querySelector('#sidebar .side-tabs');
    if (!tabs) return;
    const badge = document.createElement('span');
    badge.className = 'whisper-mode-badge mono';
    badge.textContent = 'Whisper mode · 10s';
    tabs.appendChild(badge);
    this.whisperBadgeEl = badge;
  }

  scheduleWhisperAutoDelete(row: HTMLElement, onRemove: () => void): void {
    if (!this.ghostMode) return;
    window.setTimeout(() => {
      if (!row.isConnected) return;
      row.classList.add('is-whisper-fading');
      window.setTimeout(() => {
        row.remove();
        onRemove();
      }, 650);
    }, 10_000);
  }

  private syncNumbersStation(peerCount: number): void {
    if (peerCount === 1) {
      if (!this.numbersActive) {
        this.numbersActive = true;
        synth.startNumbersStation();
      }
    } else {
      this.stopNumbersStation();
    }
  }

  private stopNumbersStation(): void {
    this.numbersActive = false;
    synth.stopNumbersStation();
  }

  private flashCreatorBanner(text = 'TX–04 // ENGINEERED BY AADIL SH (ASH)'): void {
    document.querySelector('.creator-freq-banner')?.remove();
    const banner = document.createElement('div');
    banner.className = 'creator-freq-banner mono';
    banner.textContent = text;
    document.body.appendChild(banner);
    window.setTimeout(() => banner.classList.add('is-fading'), 3400);
    window.setTimeout(() => banner.remove(), 4100);
  }

  triggerDualPingShockwave(): void {
    this.recordUnlock('dual_ping_shockwave');
    synth.playShockwaveBoom();
    safeVibrate([40, 30, 80]);
    const ring = document.createElement('div');
    ring.className = 'dual-ping-shockwave';
    ring.setAttribute('aria-hidden', 'true');
    document.body.appendChild(ring);
    window.setTimeout(() => ring.remove(), 1100);
  }

  triggerSelfDestructSequence(byName?: string): void {
    if (this.sdRunning) return;
    this.sdRunning = true;
    this.recordUnlock('self_destruct');

    const hud = document.createElement('div');
    hud.id = 'selfDestructHud';
    hud.className = 'sd-hud-overlay';
    const label = document.createElement('small');
    label.className = 'mono';
    label.textContent = byName ? `INITIATED BY ${byName.toUpperCase()}` : 'SELF-DESTRUCT INITIATED';
    const num = document.createElement('strong');
    num.className = 'mono';
    num.textContent = '5';
    hud.append(label, num);
    document.body.appendChild(hud);
    document.getElementById('room')?.classList.add('is-sd-shaking');
    synth.playRadarBlip(false);

    const schedule = (ms: number, fn: () => void) => {
      const t = window.setTimeout(fn, ms);
      this.sdTimers.push(t);
    };

    [4, 3, 2, 1].forEach((n, idx) => {
      schedule((idx + 1) * 1000, () => {
        num.textContent = String(n);
        synth.playRadarBlip(n === 1);
      });
    });

    schedule(5000, () => {
      hud.classList.add('is-static');
      label.textContent = '';
      num.textContent = 'SIGNAL LOST';
      synth.playStaticSweep(1.0);
      document.getElementById('room')?.classList.remove('is-sd-shaking');
      this.cb.clearVisibleChat();
    });

    schedule(6050, () => {
      hud.remove();
      this.cb.addSystemMessage('Relax. Still live.');
      this.sdRunning = false;
      this.sdTimers = [];
    });
  }

  setBassMode(enabled: boolean): void {
    this.bassMode = enabled;
    document.body.classList.toggle('fx-bass-mode', enabled);
    if (enabled) {
      this.recordUnlock('bass_mode');
      this.startBassLoop();
      this.cb.toast('Bass-reactive mode ON.');
    } else {
      this.stopBassLoop();
      this.cb.toast('Bass-reactive mode OFF.');
    }
  }

  private startBassLoop(): void {
    if (this.bassRaf) return;
    const step = (now: number) => {
      if (!this.bassMode) {
        this.bassRaf = 0;
        return;
      }
      if (now - this.lastBassDraw >= 50) {
        this.lastBassDraw = now;
        let level = 0;
        const an = synth.analyser;
        if (an) {
          const bins = new Uint8Array(an.frequencyBinCount);
          an.getByteFrequencyData(bins);
          let sum = 0;
          const n = Math.min(10, bins.length);
          for (let i = 0; i < n; i++) sum += bins[i];
          level = Math.min(1, sum / (n * 180));
        }
        document.documentElement.style.setProperty('--bass-glow', level.toFixed(3));
      }
      this.bassRaf = window.requestAnimationFrame(step);
    };
    this.bassRaf = window.requestAnimationFrame(step);
  }

  private stopBassLoop(): void {
    if (this.bassRaf) {
      window.cancelAnimationFrame(this.bassRaf);
      this.bassRaf = 0;
    }
    document.documentElement.style.setProperty('--bass-glow', '0');
  }

  private startCricketsMonitor(): void {
    this.stopCricketsMonitor();
    this.cricketsInterval = window.setInterval(() => {
      if (!this.cb.rtc.joined) return;
      const totalPeers = 1 + this.cb.rtc.members.size;
      if (totalPeers < 2) return;
      const unmutedPeers =
        (this.cb.rtc.micOn ? 1 : 0) +
        Array.from(this.cb.rtc.members.values()).filter((m) => m.mic).length;
      if (unmutedPeers < 2) return;
      // Don't interrupt active Watch Party playback
      const watchOpen = !document.getElementById('watchTheater')?.classList.contains('hidden');
      if (watchOpen) return;
      const now = Date.now();
      if (now - this.lastCricketsAt < CRICKETS_COOLDOWN_MS) return;
      if (now - this.lastVoiceActivityAt >= CRICKETS_SILENCE_MS) {
        this.lastCricketsAt = now;
        this.clearCricketsStopTimer();
        synth.startCrickets();
        this.cricketsStopTimer = window.setTimeout(() => {
          this.cricketsStopTimer = null;
          synth.stopCrickets();
        }, 7000);
      }
    }, 1000);
  }

  private clearCricketsStopTimer(): void {
    if (this.cricketsStopTimer !== null) {
      window.clearTimeout(this.cricketsStopTimer);
      this.cricketsStopTimer = null;
    }
  }

  private stopCricketsMonitor(): void {
    if (this.cricketsInterval !== null) {
      window.clearInterval(this.cricketsInterval);
      this.cricketsInterval = null;
    }
    this.clearCricketsStopTimer();
    synth.stopCrickets();
  }
}
