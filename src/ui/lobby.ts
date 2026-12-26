import {
  ApiRateLimitError,
  buildRoomShareUrl,
  createFourDigitRoom,
  parseDeepLinkCode,
  verifyFourDigitRoom,
} from '../net/api';
import type { RoomRtcEngine } from '../net/rtc';
import type { RecentRoom, VideoQuality } from '../types';
import { synth } from '../audio/synth';
import { transition } from './preferences';
import { setPortalState } from './motion';
import { createOtpInput, type OtpController } from './otp-input';
import type { RoomUI } from './room';
import { parseHuntPrefix } from '../config/digitHunt';
import { DigitHunt } from './digit-hunt';

const RECENT_KEY = 'jv.recentRooms';

export class LobbyUI {
  private rtc: RoomRtcEngine;
  private roomUi: RoomUI;
  private onToast: (msg: string) => void;
  private onEnterRoom: () => void;

  private nameInput = document.getElementById('name') as HTMLInputElement;
  private joinBtn = document.getElementById('join') as HTMLButtonElement;
  private createBtn = document.getElementById(
    'createRoomBtn'
  ) as HTMLButtonElement;
  private cancelBtn = document.getElementById(
    'cancelJoin'
  ) as HTMLButtonElement;
  private statusEl = document.getElementById('lobbyStatus')!;
  private recentWrap = document.getElementById('recentRooms')!;
  private previewVideo = document.getElementById('preview') as HTMLVideoElement;
  private previewAvatar = document.getElementById('previewAvatar')!;
  private previewState = document.getElementById('previewState')!;
  private previewName = document.getElementById('previewName')!;
  private myInitial = document.getElementById('myInitial')!;
  private lobbyShareBar = document.getElementById('lobbyShareBar')!;
  private lobbyShareCode = document.getElementById('lobbyShareCode')!;

  private otp: OtpController;
  readonly hunt: DigitHunt | null;
  private cooldownTimer: number | null = null;
  testAnalyser: AnalyserNode | null = null;
  private testPending = false;
  private testSource: MediaStreamAudioSourceNode | null = null;
  private busy = false;
  private testStream: MediaStream | null = null;
  private testTimer: number | null = null;
  private testRaf = 0;

  constructor(
    rtc: RoomRtcEngine,
    roomUi: RoomUI,
    onToast: (msg: string) => void,
    onEnterRoom: () => void
  ) {
    this.rtc = rtc;
    this.roomUi = roomUi;
    this.onToast = onToast;
    this.onEnterRoom = onEnterRoom;

    const otpContainer = document.getElementById('otpGroup')!;
    const prefix = parseHuntPrefix(window.location.search);
    this.otp = createOtpInput(otpContainer, {
      dialOnly: Boolean(prefix),
      onChange: (code) => {
        if (code !== this.lobbyShareCode.textContent)
          this.lobbyShareBar.classList.add('hidden');
        if (code === '2026') {
          this.otp.clear();
          document.dispatchEvent(new Event('studio:overclock'));
          return;
        }
        if (code === '7373') {
          this.otp.clear();
          document.dispatchEvent(new Event('studio:beacon73'));
          return;
        }
        this.joinBtn.disabled = this.busy;
      },
      onComplete: (code) => {
        if (code === '2026' || code === '7373') return;
        if (this.nameInput.value.trim()) {
          void this.joinRoom(code);
        } else {
          this.nameInput.focus();
          this.showStatus(
            'Enter your display name, then tap Connect to room.',
            'info'
          );
        }
      },
    });

    this.hunt = prefix ? new DigitHunt(prefix, this.otp) : null;
    this.restoreSavedSettings();
    this.wireEvents();
    this.renderRecentRooms();

    const deepCode = parseDeepLinkCode();
    if (deepCode === '2026') {
      queueMicrotask(() =>
        document.dispatchEvent(new Event('studio:overclock'))
      );
    } else if (deepCode === '7373') {
      queueMicrotask(() =>
        document.dispatchEvent(new Event('studio:beacon73'))
      );
    } else if (deepCode) {
      this.otp.setCode(deepCode, false);
      this.showLobbySharePreview(deepCode);
      this.showStatus(
        `Room ${deepCode} ready from invite link. Enter your name to join.`,
        'info'
      );
    }
    this.syncPreview();
  }

  private restoreSavedSettings(): void {
    try {
      this.nameInput.value = localStorage.getItem('jv.name') ?? '';
      const sounds = localStorage.getItem('jv.sounds') !== 'off';
      const soundsBox = document.getElementById(
        'sounds'
      ) as HTMLInputElement | null;
      if (soundsBox) soundsBox.checked = sounds;
      synth.setEnabled(sounds);

      const autoQ = localStorage.getItem('jv.autoQuality') !== 'off';
      const autoQBox = document.getElementById(
        'autoQuality'
      ) as HTMLInputElement | null;
      if (autoQBox) autoQBox.checked = autoQ;
      this.rtc.autoQuality = autoQ;

      const relay = localStorage.getItem('jv.relayOnly') === 'on';
      const relayBox = document.getElementById(
        'relayOnly'
      ) as HTMLInputElement | null;
      if (relayBox) relayBox.checked = relay;
      this.rtc.relayOnly = relay;
    } catch {
      // Ignore storage failures
    }
  }

  private wireEvents(): void {
    this.nameInput.addEventListener('input', () => {
      const val = this.nameInput.value.trim();
      this.previewName.textContent = val || 'Studio Ready';
      this.myInitial.textContent = (val[0] || 'J').toUpperCase();
    });

    document.getElementById('joinForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!this.hunt) void this.joinRoom(this.otp.getCode());
    });

    this.createBtn?.addEventListener('click', () => {
      synth.tap();
      void this.generateCode();
    });

    document
      .getElementById('pasteCodeBtn')
      ?.addEventListener('click', async () => {
        synth.tap();
        try {
          const text = await navigator.clipboard.readText();
          const urlMatch = text.match(/[?&](?:code|room)=(\d{4})/i);
          const digits = (urlMatch ? urlMatch[1] : text)
            .replace(/\D/g, '')
            .slice(0, 4);
          if (digits.length === 4) {
            this.otp.setCode(digits, Boolean(this.nameInput.value.trim()));
            this.onToast(`Pasted room ${digits}.`);
          } else {
            this.onToast('No 4-digit code found in clipboard.');
          }
        } catch {
          this.otp.focus();
          this.onToast('Tap the first box and paste your 4-digit code.');
        }
      });

    this.cancelBtn?.addEventListener('click', () => {
      synth.tap();
      this.rtc.leave();
      this.setBusy(false);
      this.showStatus('');
    });

    document.getElementById('previewMic')?.addEventListener('click', () => {
      synth.tap();
      void this.rtc.setMicrophone(!this.rtc.micOn);
    });
    document.getElementById('previewCam')?.addEventListener('click', () => {
      synth.tap();
      void this.rtc.setCamera(!this.rtc.camOn);
    });

    // Lobby Quick Share Bar
    document.getElementById('lobbyCopyCode')?.addEventListener('click', () => {
      const code = this.otp.getCode();
      if (code.length === 4) void this.copyText(code, `Code ${code} copied.`);
    });
    document.getElementById('lobbyCopyLink')?.addEventListener('click', () => {
      const code = this.otp.getCode();
      if (code.length === 4)
        void this.copyText(buildRoomShareUrl(code), 'Direct link copied.');
    });
    document
      .getElementById('lobbyShareBtn')
      ?.addEventListener('click', async () => {
        const code = this.otp.getCode();
        if (code.length !== 4) return;
        const url = buildRoomShareUrl(code);
        if (navigator.share) {
          try {
            await navigator.share({
              title: 'Join my Jangamavaani room',
              text: `Join room ${code} on Jangamavaani`,
              url,
            });
            return;
          } catch (e) {
            if (e instanceof Error && e.name === 'AbortError') return;
          }
        }
        void this.copyText(url, 'Invite link copied.');
      });
    document.getElementById('lobbyToggleQr')?.addEventListener('click', () => {
      synth.tap();
      this.roomUi.openInviteDialog(this.otp.getCode());
    });

    // Settings & Dialogs
    ['lobbySettings', 'settingsBtn'].forEach((id) => {
      document.getElementById(id)?.addEventListener('click', () => {
        synth.tap();
        (
          document.getElementById('settingsDialog') as HTMLDialogElement
        ).showModal();
      });
    });
    document.getElementById('helpBtn')?.addEventListener('click', () => {
      synth.tap();
      (document.getElementById('helpDialog') as HTMLDialogElement).showModal();
    });
    document.querySelectorAll('.close-dialog').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dialog = btn.closest('dialog');
        if (dialog?.id === 'inviteDialog') transition(() => dialog.close());
        else dialog?.close();
      });
    });
    document.querySelectorAll('dialog').forEach((d) => {
      d.addEventListener('click', (e) => {
        if (e.target === d) {
          if (d.id === 'inviteDialog') transition(() => d.close());
          else d.close();
        }
      });
    });

    const invite = document.querySelector<HTMLDialogElement>('#inviteDialog')!;
    invite.addEventListener('cancel', (e) => {
      e.preventDefault();
      transition(() => invite.close());
    });

    // Device & Quality Settings
    document
      .getElementById('refreshDevices')
      ?.addEventListener('click', () => void this.enumerateDevices(true));
    if (navigator.mediaDevices) {
      const handleDeviceChange = () => {
        void this.enumerateDevices(false);
        void this.rtc.refreshVideoInputs().then(() => this.syncPreview());
      };
      if (typeof navigator.mediaDevices.addEventListener === 'function') {
        navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
      } else {
        navigator.mediaDevices.ondevicechange = handleDeviceChange;
      }
    }
    document
      .getElementById('micTestQuick')
      ?.addEventListener('click', () => void this.toggleMicTest());
    document
      .getElementById('micTest')
      ?.addEventListener('click', () => void this.toggleMicTest());
    (
      document.getElementById('micDevice') as HTMLSelectElement
    )?.addEventListener('change', (e) => {
      this.rtc.micDevice = (e.target as HTMLSelectElement).value;
      if (this.rtc.micOn) void this.rtc.setMicrophone(true, true);
    });
    (
      document.getElementById('camDevice') as HTMLSelectElement
    )?.addEventListener('change', (e) => {
      this.rtc.camDevice = (e.target as HTMLSelectElement).value;
      if (this.rtc.camOn && !this.rtc.sharing)
        void this.rtc.setCamera(true, true);
    });
    (document.getElementById('quality') as HTMLSelectElement)?.addEventListener(
      'change',
      (e) => {
        this.rtc.quality = (e.target as HTMLSelectElement)
          .value as VideoQuality;
        if (this.rtc.camOn && !this.rtc.sharing)
          void this.rtc.setCamera(true, true);
      }
    );
    (
      document.getElementById('autoQuality') as HTMLInputElement
    )?.addEventListener('change', (e) => {
      this.rtc.autoQuality = (e.target as HTMLInputElement).checked;
      try {
        localStorage.setItem(
          'jv.autoQuality',
          this.rtc.autoQuality ? 'on' : 'off'
        );
      } catch {}
    });
    const customCodesBox = document.getElementById('allowCustomCodes') as HTMLInputElement | null;
    if (customCodesBox) {
      try {
        customCodesBox.checked = localStorage.getItem('jv.allowCustomCodes') !== 'off';
      } catch {}
      customCodesBox.addEventListener('change', () => {
        try {
          localStorage.setItem('jv.allowCustomCodes', customCodesBox.checked ? 'on' : 'off');
        } catch {}
      });
    }
    document
      .getElementById('audioOnly')
      ?.addEventListener('click', async () => {
        if (this.rtc.sharing) await this.rtc.stopSharing();
        await this.rtc.setCamera(false);
        this.onToast('Switched to audio-only mode.');
      });
    (
      document.getElementById('relayOnly') as HTMLInputElement
    )?.addEventListener('change', (e) => {
      this.rtc.relayOnly = (e.target as HTMLInputElement).checked;
      try {
        localStorage.setItem('jv.relayOnly', this.rtc.relayOnly ? 'on' : 'off');
      } catch {}
    });
    (document.getElementById('sounds') as HTMLInputElement)?.addEventListener(
      'change',
      (e) => {
        const on = (e.target as HTMLInputElement).checked;
        synth.setEnabled(on);
        const soundBtn = document.getElementById('soundToggle');
        const soundIcon = document.getElementById('soundIconUse');
        soundBtn?.setAttribute('aria-pressed', String(on));
        soundIcon?.setAttribute('href', on ? '#i-speaker' : '#i-speaker-off');
        try {
          localStorage.setItem('jv.sounds', on ? 'on' : 'off');
        } catch {}
        if (on) {
          void synth.unlock().then(() => synth.pop());
        }
      }
    );
    document.getElementById('testPop')?.addEventListener('click', () => {
      void synth.unlock().then(() => synth.pop());
    });
    (document.getElementById('mirror') as HTMLInputElement)?.addEventListener(
      'change',
      () => {
        this.syncPreview();
        if (this.rtc.joined) this.roomUi.renderLocalTile();
      }
    );
    document.getElementById('retry')?.addEventListener('click', () => {
      this.rtc.reconnectAllPeers();
      this.onToast('Retrying WebRTC peer connections…');
    });
  }

  tuneDigit(slot: number, digit: number) {
    if (!this.busy) this.otp.tune(slot, digit);
  }

  private canStartRoomAction(): boolean {
    if (this.hunt) {
      this.onToast('Use Back to studio to start or join a room.');
      return false;
    }
    return !this.busy && !this.rtc.joined && !this.rtc.joining;
  }

  async generateCode(): Promise<void> {
    if (!this.canStartRoomAction()) return;
    this.setBusy(true, 'Generating…');
    try {
      const created = await createFourDigitRoom();
      this.otp.setCode(created.code, false);
      this.showLobbySharePreview(created.code);
      this.showStatus(
        this.nameInput.value.trim()
          ? 'Your code is ready. Tap Connect to room to enter.'
          : 'Your code is ready. Enter a display name and tap Connect to room.',
        'info'
      );
      for (const delay of [0, 70, 140])
        setTimeout(() => synth.tick(1 + delay / 500), delay);
      this.onToast('Room ' + created.code + ' is ready to share.');
    } catch (e) {
      this.showStatus(
        e instanceof Error ? e.message : 'Could not generate a code.',
        'error'
      );
    } finally {
      this.setBusy(false);
    }
  }

  async createAndEnterRoom(): Promise<void> {
    if (!this.canStartRoomAction()) return;
    const name = this.getOrPromptName();
    if (!name) return;

    this.setBusy(true, 'Allocating 4-digit room…');
    try {
      this.rtc.resumeAudioContext();
      void synth.unlock().catch(() => {});
      const created = await createFourDigitRoom();
      this.otp.setCode(created.code, false);
      this.showLobbySharePreview(created.code);
      await this.connectToVerifiedRoom(created.code, name, created.ticket);
    } catch (e) {
      synth.error();
      this.setBusy(false);
      this.showStatus(
        e instanceof Error ? e.message : 'Could not create room.',
        'error'
      );
    }
  }

  async joinRoom(codeInput: string): Promise<void> {
    if (!this.canStartRoomAction()) return;
    const code = codeInput.replace(/\D/g, '');
    if (code === '2026') {
      this.otp.clear();
      document.dispatchEvent(new Event('studio:overclock'));
      return;
    }
    if (code === '7373') {
      this.otp.clear();
      document.dispatchEvent(new Event('studio:beacon73'));
      return;
    }
    if (this.cooldownTimer) return;
    if (code.length !== 4) {
      this.otp.setError(true);
      synth.error();
      this.showStatus('Enter all 4 digits of the room code.', 'error');
      this.otp.focus();
      return;
    }
    const name = this.getOrPromptName();
    if (!name) return;

    this.setBusy(true, `Checking room ${code}…`);
    try {
      this.rtc.resumeAudioContext();
      void synth.unlock().catch(() => {});
      const verified = await verifyFourDigitRoom(code);
      await this.connectToVerifiedRoom(verified.code, name, verified.ticket);
    } catch (e) {
      this.setBusy(false);
      this.otp.setError(true);
      synth.error();
      if (e instanceof ApiRateLimitError) {
        this.startRateLimitCountdown(e.retryAfterSec);
      } else {
        this.showStatus(
          e instanceof Error ? e.message : 'Room not found.',
          'error'
        );
      }
    }
  }

  private async connectToVerifiedRoom(
    code: string,
    name: string,
    ticket?: string
  ): Promise<void> {
    try {
      localStorage.setItem('jv.name', name);
    } catch {}
    this.showStatus(`Connecting to room ${code}…`, 'info');
    await this.rtc.connectRoom(code, name, ticket);
    this.saveRecentRoom(code);
    this.setBusy(false);
    this.showStatus('');
    synth.lockIn();
    transition(() => {
      this.roomUi.enterRoom(code);
      this.onEnterRoom();
    });
  }

  private getOrPromptName(): string | null {
    const val = this.nameInput.value.trim().slice(0, 24);
    if (!val) {
      this.nameInput.focus();
      this.showStatus('Enter your display name first.', 'error');
      synth.error();
      return null;
    }
    return val;
  }

  private showLobbySharePreview(code: string): void {
    this.lobbyShareCode.textContent = code;
    this.lobbyShareBar.classList.remove('hidden');
  }

  private setBusy(busy: boolean, label = 'Join room'): void {
    this.busy = busy;
    this.joinBtn.disabled = busy;
    this.createBtn.disabled = busy;
    const labelEl = document.getElementById('joinLabel');
    if (labelEl) {
      labelEl.textContent = busy ? label : 'Connect to room';
    }
    this.cancelBtn.classList.toggle('hidden', !busy || !this.rtc.joining);
    setPortalState(busy ? 'connecting' : 'idle');
  }

  private showStatus(msg: string, tone: 'info' | 'error' = 'info'): void {
    this.statusEl.textContent = msg;
    this.statusEl.dataset.tone = tone;
    this.statusEl.classList.toggle('hidden', !msg);
  }

  private startRateLimitCountdown(seconds: number): void {
    if (this.cooldownTimer) window.clearInterval(this.cooldownTimer);
    let left = seconds;
    const render = () => {
      if (left <= 0) {
        if (this.cooldownTimer) window.clearInterval(this.cooldownTimer);
        this.cooldownTimer = null;
        this.showStatus('');
        return;
      }
      this.showStatus(
        `Too many invalid code attempts (HTTP 429). Please wait ${left}s before trying again.`,
        'error'
      );
      left--;
    };
    render();
    this.cooldownTimer = window.setInterval(render, 1000);
  }

  private saveRecentRoom(code: string): void {
    try {
      const existing = this.loadRecentRooms().filter((r) => r.code !== code);
      const next: RecentRoom[] = [
        { code, lastJoined: Date.now() },
        ...existing,
      ].slice(0, 5);
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      this.renderRecentRooms();
    } catch {}
  }

  private loadRecentRooms(): RecentRoom[] {
    try {
      const raw = localStorage.getItem(RECENT_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as RecentRoom[];
      return Array.isArray(parsed)
        ? parsed.filter((r) => /^\d{4}$/.test(r.code))
        : [];
    } catch {
      return [];
    }
  }

  renderRecentRooms(): void {
    const list = this.loadRecentRooms();
    this.recentWrap.replaceChildren();
    if (list.length === 0) {
      this.recentWrap.classList.add('hidden');
      return;
    }
    this.recentWrap.classList.remove('hidden');

    const title = document.createElement('span');
    title.className = 'recent-label';
    title.textContent = 'Recent rooms';
    this.recentWrap.appendChild(title);

    for (const r of list) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'recent-chip';
      const codeSpan = document.createElement('span');
      codeSpan.className = 'mono';
      codeSpan.textContent = r.code;
      const rejoinTag = document.createElement('small');
      rejoinTag.textContent = 'Rejoin';
      chip.append(codeSpan, rejoinTag);
      chip.onclick = () => {
        synth.tap();
        this.otp.setCode(r.code, false);
        if (this.nameInput.value.trim()) {
          void this.joinRoom(r.code);
        } else {
          this.nameInput.focus();
        }
      };
      this.recentWrap.appendChild(chip);
    }
  }

  syncPreview(): void {
    const track = this.rtc.sharing ? this.rtc.displayTrack : this.rtc.camTrack;
    const floating = this.previewVideo.closest<HTMLElement>('.preview-float');
    if (floating) floating.hidden = !track || this.rtc.joined;
    this.previewVideo.srcObject = track ? new MediaStream([track]) : null;
    this.previewAvatar.classList.toggle('hidden', Boolean(track));
    const mirror =
      (document.getElementById('mirror') as HTMLInputElement | null)?.checked ??
      true;
    this.previewVideo.style.transform =
      mirror && !this.rtc.sharing && this.rtc.facing !== 'environment'
        ? 'scaleX(-1)'
        : 'none';
    this.previewState.textContent = this.rtc.camOn
      ? 'Camera ready'
      : 'Camera off';

    const pMic = document.getElementById('previewMic');
    const pCam = document.getElementById('previewCam');
    pMic?.setAttribute('aria-pressed', String(this.rtc.micOn));
    if (pMic?.querySelector('span'))
      pMic.querySelector('span')!.textContent = this.rtc.micOn
        ? 'Mic ready'
        : 'Mic off';
    pCam?.setAttribute('aria-pressed', String(this.rtc.camOn));
    if (pCam?.querySelector('span'))
      pCam.querySelector('span')!.textContent = this.rtc.camOn
        ? 'Cam ready'
        : 'Cam off';

    if (this.rtc.joined) {
      this.roomUi.renderLocalTile();
    }
  }

  private async enumerateDevices(requestPermission = false): Promise<void> {
    try {
      if (!navigator.mediaDevices) return;
      if (requestPermission && !this.rtc.micTrack && !this.rtc.camTrack) {
        const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
        tmp.getTracks().forEach((t) => t.stop());
      }
      const devs = await navigator.mediaDevices.enumerateDevices();
      const micSel = document.getElementById('micDevice') as HTMLSelectElement | null;
      const camSel = document.getElementById('camDevice') as HTMLSelectElement | null;
      if (!micSel || !camSel) return;
      const audioInputs = devs.filter((d) => d.kind === 'audioinput');
      const videoInputs = devs.filter((d) => d.kind === 'videoinput');
      micSel.replaceChildren(new Option('System default', ''));
      camSel.replaceChildren(new Option('System default', ''));
      audioInputs.forEach((d, i) =>
        micSel.add(new Option(d.label || `Microphone ${i + 1}`, d.deviceId))
      );
      videoInputs.forEach((d, i) =>
        camSel.add(new Option(d.label || `Camera ${i + 1}`, d.deviceId))
      );
      // Clear stale saved device IDs immediately if absent from enumerated concrete IDs
      if (
        this.rtc.micDevice &&
        audioInputs.some((d) => Boolean(d.deviceId)) &&
        !audioInputs.some((d) => d.deviceId === this.rtc.micDevice)
      ) {
        this.rtc.micDevice = '';
      }
      if (
        this.rtc.camDevice &&
        videoInputs.some((d) => Boolean(d.deviceId)) &&
        !videoInputs.some((d) => d.deviceId === this.rtc.camDevice)
      ) {
        this.rtc.camDevice = '';
      }
      micSel.value = this.rtc.micDevice;
      camSel.value = this.rtc.camDevice;
    } catch {
      const status = document.getElementById('micTestStatus');
      if (status) status.textContent = 'Allow microphone access to list devices.';
    }
  }

  private async toggleMicTest(): Promise<void> {
    const btn = document.getElementById('micTest')!;
    const meter = document.getElementById('micMeter')!;
    const status = document.getElementById('micTestStatus')!;

    if (this.testStream) {
      this.testStream.getTracks().forEach((t) => t.stop());
      this.testStream = null;
      this.testSource?.disconnect();
      this.testSource = null;
      this.testAnalyser = null;
      document
        .getElementById('micTestQuick')!
        .querySelector('span')!.textContent = 'Test mic';
      if (this.testTimer) window.clearTimeout(this.testTimer);
      window.cancelAnimationFrame(this.testRaf);
      meter.style.width = '0';
      btn.textContent = 'Test mic · 8s';
      status.textContent = 'Mic test stopped.';
      return;
    }

    if (this.testPending) return;
    this.testPending = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.testStream = stream;
      const ctx = synth.getContext()!;
      await synth.unlock();
      const src = ctx.createMediaStreamSource(stream);
      this.testSource = src;
      const an = ctx.createAnalyser();
      an.fftSize = 256;
      this.testAnalyser = an;
      src.connect(an);
      document
        .getElementById('micTestQuick')!
        .querySelector('span')!.textContent = 'Stop test';
      const buf = new Uint8Array(an.fftSize);
      btn.textContent = 'Stop test';
      status.textContent = 'Speak now (local only)…';

      const loop = () => {
        if (!this.testStream) return;
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (const b of buf) sum += ((b - 128) / 128) ** 2;
        const lvl = Math.min(1, Math.sqrt(sum / buf.length) * 5);
        meter.style.width = `${Math.round(lvl * 100)}%`;
        this.testRaf = window.requestAnimationFrame(loop);
      };
      loop();

      this.testTimer = window.setTimeout(() => {
        if (this.testStream) void this.toggleMicTest();
      }, 8000);
    } catch {
      status.textContent = 'Microphone unavailable. Check device permissions.';
      this.testStream?.getTracks().forEach((track) => track.stop());
      this.testStream = null;
      this.testSource?.disconnect();
      this.testSource = null;
      this.testAnalyser = null;
      this.onToast(status.textContent);
    } finally {
      this.testPending = false;
    }
  }

  private async copyText(text: string, toastMsg: string): Promise<void> {
    synth.tap();
    try {
      await navigator.clipboard.writeText(text);
      this.onToast(toastMsg);
    } catch {
      window.prompt('Copy:', text);
    }
  }
}
