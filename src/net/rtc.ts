import { PacketBudget, displayName } from './packet-guards';
import { RoomStage } from './room-stage';
import {
  buildSignalingWsUrl,
  FALLBACK_STUN,
  fetchIceConfig,
  getActiveRoomTicket,
  verifyFourDigitRoom,
  isIceConfigExpiringSoon,
  setActiveRoomTicket,
} from './api';
import {
  IceCandidateQueue,
  evaluateOfferCollision,
  getWatchdogAction,
  isPolitePeer,
  nextFacingMode,
  shouldMirrorLocalVideo,
} from './webrtc-helpers';
import {
  acquireResilientCameraStream,
  acquireResilientMicStream,
  formatMediaErrorAccurate,
  concreteDeviceId,
  inputCount,
  isLikelyMobileDevice,
} from './media-acquire';
import {
  type FunnyVoiceId,
} from '../audio/funnyVoicePresets';
import { needsAudioResume } from '../audio/resume';
import { VoiceFxEngine } from '../audio/voiceFxEngine';
import { fadeAndStopSfxEntry, type SfxFadeableNode } from '../audio/soundboard-choke';
import type { ConnectionStatus, RoomMember, VideoQuality } from '../types';

export interface RtcCallbacks {
  onStatusChange(status: ConnectionStatus, detail: string): void;
  onMembersChange(): void;
  onRemoteStream(member: RoomMember, stream: MediaStream): void;
  onRemoteScreenStream?(member: RoomMember, stream: MediaStream | null): void;
  onSpeakingChange(id: string, speaking: boolean): void;
  onDataPacket(member: RoomMember, packet: Record<string, unknown>): void;
  onWsPacket?(packet: Record<string, unknown>): void;
  onWsReconnect?(): void;
  onSystemMessage(text: string): void;
  onNotice(text: string): void;
  onPreviewUpdate(): void;
  onControlsSync(): void;
}

export type VoiceFxId = FunnyVoiceId;

interface ActiveSfxVoice {
  src: AudioBufferSourceNode;
  gain: GainNode;
  fadeHandle: SfxFadeableNode;
}

export class RoomRtcEngine {
  readonly stage = new RoomStage();
  readonly voiceFxEngine = new VoiceFxEngine();
  voiceFx: VoiceFxId = 'off';
  private peerGains = new Map<string, GainNode>();
  private rawMicTrack: MediaStreamTrack | null = null;
  private customVideoTrack: MediaStreamTrack | null = null;
  private sfxDest: MediaStreamAudioDestinationNode | null = null;
  private sfxMicSource: MediaStreamAudioSourceNode | null = null;
  private sfxMicGain: GainNode | null = null;
  private sfxBusGain: GainNode | null = null;
  private sfxRestoreTimer: number | null = null;
  private sfxTrackActive = false;
  private activeSfxLocalNodes = new Set<ActiveSfxVoice>();
  private activeSfxInjectNodes = new Set<ActiveSfxVoice>();

  isWebAudioRouted(id: string): boolean {
    return this.peerGains.has(id);
  }

  setPeerMix(id: string, volume: number, localMuted = false): void {
    const member = this.members.get(id);
    const vol = Math.max(0, Math.min(1.5, Number.isFinite(volume) ? volume : 1));
    if (member) {
      member.volume = vol;
      member.localMuted = localMuted;
      if (this.audioCtx && needsAudioResume(this.audioCtx.state)) {
        void this.audioCtx.resume().then(() => {
          if (member.audioSource) this.routePeerAudio(member);
        }).catch(() => {});
      }
      if (member.audioSource) {
        this.routePeerAudio(member);
      } else if (member.stream) {
        this.cb.onRemoteStream(member, member.stream);
      }
    }
    const gain = this.peerGains.get(id);
    if (gain) {
      gain.gain.value = localMuted ? 0 : vol;
    }
  }

  private clearPeerGain(id: string): void {
    const gain = this.peerGains.get(id);
    if (!gain) return;
    try {
      this.members.get(id)?.audioSource?.disconnect(gain);
    } catch {
      /* Replaced stream */
    }
    try {
      gain.disconnect();
    } catch {}
    this.peerGains.delete(id);
  }

  private routePeerAudio(member: RoomMember): void {
    const id = member.peerId;
    this.clearPeerGain(id);
    const ctx = this.audioCtx;
    if (ctx && ctx.state === 'running' && member.audioSource) {
      try {
        const gain = ctx.createGain();
        gain.gain.value = member.localMuted ? 0 : Math.max(0, Math.min(1.5, member.volume));
        member.audioSource.connect(gain);
        gain.connect(ctx.destination);
        this.peerGains.set(id, gain);
      } catch {
        this.clearPeerGain(id);
      }
    }
    if (member.stream) this.cb.onRemoteStream(member, member.stream);
  }

  joined = false;
  joining = false;
  generation = 0;
  code = '';
  name = 'You';
  myPeerId = '';
  mySlot = 0;

  ws: WebSocket | null = null;
  wsConnected = false;
  reconnectAttempt = 0;
  reconnectTimer: number | null = null;
  pingTimer: number | null = null;
  private wsKeepaliveTimer: number | null = null;
  private watchdogTimer: number | null = null;
  private rebuildEpochs = new Map<string, number>();
  private roomTicket = '';
  private wakeLock: { release(): Promise<void> } | null = null;
  private onVisibilityResumeBound: (() => void) | null = null;
  meterRaf = 0;

  members = new Map<string, RoomMember>();
  departures = new Map<string, number>();

  // Media state
  micTrack: MediaStreamTrack | null = null;
  camTrack: MediaStreamTrack | null = null;
  displayTrack: MediaStreamTrack | null = null;
  silentAudioTrack: MediaStreamTrack | null = null;
  blankVideoTrack: MediaStreamTrack | null = null;
  outStream: MediaStream | null = null;
  screenStream: MediaStream | null = null;
  videoInputCount = 0;

  micOn = false;
  camOn = false;
  ptt = false;
  pressed = false;
  sharing = false;
  restoreCam = false;
  facing: 'user' | 'environment' = 'user';
  camBusy = false;
  quality: VideoQuality = 'balanced';
  autoQuality = true;
  relayOnly = false;
  micDevice = '';
  camDevice = '';
  memoBusy = false;

  private audioCtx: AudioContext | null = null;
  private osc: OscillatorNode | null = null;
  localAnalyser: AnalyserNode | null = null;
  private localSource: MediaStreamAudioSourceNode | null = null;
  private micSeq = 0;
  private camSeq = 0;
  private shareSeq = 0;
  private poorSamples = 0;
  private adaptationBusy = false;
  private manualCamChoice = false;
  private videoDeviceIds: string[] = [];
  private iceServers: RTCIceServer[] = [];
  private iceExpiresAtMs: number | null = null;
  private nextIceRetry = 0;
  private iceRefreshPromise: Promise<RTCIceServer[]> | null = null;
  private iceQueue = new IceCandidateQueue<RTCIceCandidateInit>();
  private hasConnectedOnce = false;

  private readonly cb: RtcCallbacks;

  constructor(cb: RtcCallbacks) {
    this.cb = cb;
  }

  /**
   * Call synchronously inside user click/tap handlers so iOS Safari and Android Chrome
   * unlock Web Audio playback and mic capture without stalling.
   */
  resumeAudioContext(): void {
    try {
      this.getAudioContext();
    } catch {
      // Browser may defer AudioContext creation until supported
    }
  }

  private ensureSfxBus(): AudioContext | null {
    try {
      const ctx = this.getAudioContext();
      if (!this.sfxDest) {
        this.sfxDest = ctx.createMediaStreamDestination();
      }
      if (!this.sfxMicGain) {
        this.sfxMicGain = ctx.createGain();
        this.sfxMicGain.gain.value = 1;
        this.sfxMicGain.connect(this.sfxDest);
      }
      if (!this.sfxBusGain) {
        this.sfxBusGain = ctx.createGain();
        this.sfxBusGain.gain.value = 1;
        this.sfxBusGain.connect(this.sfxDest);
      }
      this.reconnectSfxMic();
      return ctx;
    } catch {
      return null;
    }
  }

  private reconnectSfxMic(): void {
    try {
      this.sfxMicSource?.disconnect();
    } catch {}
    this.sfxMicSource = null;
    if (!this.audioCtx || !this.sfxMicGain || !this.micTrack || !this.micOn) return;
    try {
      this.sfxMicSource = this.audioCtx.createMediaStreamSource(new MediaStream([this.micTrack]));
      this.sfxMicSource.connect(this.sfxMicGain);
    } catch {
      this.sfxMicSource = null;
    }
  }

  private duckMicForSfx(active: boolean): void {
    if (!this.audioCtx || !this.sfxMicGain) return;
    const now = this.audioCtx.currentTime;
    try {
      this.sfxMicGain.gain.cancelScheduledValues(now);
      this.sfxMicGain.gain.setTargetAtTime(active ? 0.22 : 1, now, active ? 0.03 : 0.12);
    } catch {}
  }

  /**
   * Plays a decoded SFX buffer with STRICT MONOPHONIC CHOKE (stops any active SFX
   * via click-free 12ms linear ramp-down before starting the new buffer), both
   * locally and injected into the outgoing WebRTC audio track (mic auto-ducked to 22%).
   */
  playSfxBuffer(
    buf: AudioBuffer,
    volume: number,
    injectToRoom = true,
    onEnded?: () => void
  ): { injected: boolean } {
    const safeVol = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0.85));
    const ctx = this.getAudioContext();
    if (needsAudioResume(ctx.state)) {
      void ctx.resume().catch(() => {});
    }

    // Strict single-voice choke: smoothly fade out & stop previous SFX first
    this.stopActiveSfxNodesOnly();

    // 1. Local speaker monitor
    const localSrc = ctx.createBufferSource();
    localSrc.buffer = buf;
    const localGain = ctx.createGain();
    localGain.gain.setValueAtTime(safeVol, ctx.currentTime);
    localSrc.connect(localGain);
    localGain.connect(ctx.destination);
    const localVoice: ActiveSfxVoice = {
      src: localSrc,
      gain: localGain,
      fadeHandle: {
        gain: localGain.gain,
        source: localSrc,
        disconnectGain: () => localGain.disconnect(),
      },
    };
    this.activeSfxLocalNodes.add(localVoice);
    localSrc.onended = () => {
      this.activeSfxLocalNodes.delete(localVoice);
      try {
        localSrc.disconnect();
        localGain.disconnect();
      } catch {}
      onEnded?.();
    };
    localSrc.start();

    // 2. Live WebRTC outgoing stream injection with mic auto-ducking
    let injected = false;
    if (injectToRoom && this.joined && this.outStream) {
      const busCtx = this.ensureSfxBus();
      const sfxTrack = this.sfxDest?.stream.getAudioTracks()[0];
      if (busCtx && sfxTrack && this.sfxBusGain) {
        if (this.sfxRestoreTimer !== null) {
          window.clearTimeout(this.sfxRestoreTimer);
          this.sfxRestoreTimer = null;
        }
        const injectSrc = busCtx.createBufferSource();
        injectSrc.buffer = buf;
        const injectGain = busCtx.createGain();
        injectGain.gain.setValueAtTime(safeVol, busCtx.currentTime);
        injectSrc.connect(injectGain);
        injectGain.connect(this.sfxBusGain);
        const injectVoice: ActiveSfxVoice = {
          src: injectSrc,
          gain: injectGain,
          fadeHandle: {
            gain: injectGain.gain,
            source: injectSrc,
            disconnectGain: () => injectGain.disconnect(),
          },
        };
        this.activeSfxInjectNodes.add(injectVoice);
        this.duckMicForSfx(true);

        if (!this.sfxTrackActive) {
          this.sfxTrackActive = true;
          void this.replaceTrack('audio', sfxTrack);
        }

        injectSrc.onended = () => {
          this.activeSfxInjectNodes.delete(injectVoice);
          try {
            injectSrc.disconnect();
            injectGain.disconnect();
          } catch {}
          if (this.activeSfxInjectNodes.size === 0) {
            this.duckMicForSfx(false);
            this.scheduleSfxTrackRestore();
          }
        };
        injectSrc.start();
        injected = true;
      }
    }
    return { injected };
  }

  private scheduleSfxTrackRestore(): void {
    if (this.sfxRestoreTimer !== null) window.clearTimeout(this.sfxRestoreTimer);
    this.sfxRestoreTimer = window.setTimeout(() => {
      this.sfxRestoreTimer = null;
      if (this.activeSfxInjectNodes.size > 0 || !this.sfxTrackActive) return;
      this.sfxTrackActive = false;
      const restore = this.micOn && this.micTrack ? this.micTrack : this.silentAudioTrack;
      if (this.outStream && restore) {
        void this.replaceTrack('audio', restore);
      }
    }, 380);
  }

  private stopActiveSfxNodesOnly(): number {
    let stopped = 0;
    const now = this.audioCtx?.currentTime ?? 0;
    const schedule = (fn: () => void, ms: number) => {
      window.setTimeout(fn, ms);
    };
    for (const voice of Array.from(this.activeSfxLocalNodes)) {
      this.activeSfxLocalNodes.delete(voice);
      fadeAndStopSfxEntry(voice.fadeHandle, now, schedule);
      stopped++;
    }
    for (const voice of Array.from(this.activeSfxInjectNodes)) {
      this.activeSfxInjectNodes.delete(voice);
      fadeAndStopSfxEntry(voice.fadeHandle, now, schedule);
      stopped++;
    }
    return stopped;
  }

  stopAllSfx(): number {
    const stopped = this.stopActiveSfxNodesOnly();
    if (this.sfxRestoreTimer !== null) {
      window.clearTimeout(this.sfxRestoreTimer);
      this.sfxRestoreTimer = null;
    }
    this.duckMicForSfx(false);
    if (this.sfxTrackActive) {
      this.sfxTrackActive = false;
      const restore = this.micOn && this.micTrack ? this.micTrack : this.silentAudioTrack;
      if (this.outStream && restore) {
        void this.replaceTrack('audio', restore);
      }
    }
    return stopped;
  }

  getSfxAudioContext(): AudioContext | null {
    try {
      return this.getAudioContext();
    } catch {
      return null;
    }
  }

  async refreshVideoInputs(): Promise<number> {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return 0;
      const list = await navigator.mediaDevices.enumerateDevices();
      const cameras = list.filter((d) => d.kind === 'videoinput');
      this.videoInputCount = cameras.length;
      this.videoDeviceIds = cameras.map(d => concreteDeviceId(d.deviceId)).filter(Boolean);
      return this.videoInputCount;
    } catch {
      return this.videoInputCount;
    }
  }

  isTouchDevice(): boolean {
    try {
      return (
        window.matchMedia?.('(pointer: coarse)').matches ||
        (navigator.maxTouchPoints ?? 0) > 0
      );
    } catch {
      return false;
    }
  }

  canFlipCamera(): boolean {
    if (this.sharing) return false;
    return this.isTouchDevice() || (this.camOn && this.videoInputCount > 1);
  }

  shouldMirrorLocal(mirrorSetting = true): boolean {
    return shouldMirrorLocalVideo(this.facing, this.sharing, mirrorSetting);
  }

  private getAudioContext(): AudioContext {
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new AC();
    }
    if (needsAudioResume(this.audioCtx.state)) {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  ensureBaseMedia(): void {
    if (this.outStream) return;
    const ctx = this.getAudioContext();
    const dest = ctx.createMediaStreamDestination();
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const osc = ctx.createOscillator();
    osc.connect(gain);
    gain.connect(dest);
    osc.start();
    this.osc = osc;
    this.silentAudioTrack = dest.stream.getAudioTracks()[0];
    this.silentAudioTrack.enabled = false;

    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    const g = canvas.getContext('2d');
    if (g) {
      g.fillStyle = '#0A0B0E';
      g.fillRect(0, 0, 640, 360);
    }
    if (!canvas.captureStream) {
      throw new Error('Your browser needs an update to join voice & video rooms.');
    }
    this.blankVideoTrack = canvas.captureStream(1).getVideoTracks()[0];
    this.blankVideoTrack.enabled = false;

    this.outStream = new MediaStream([
      this.micTrack ?? this.silentAudioTrack,
      this.camTrack ?? this.blankVideoTrack,
    ]);
  }

  resetMediaDevicesToDefault(): void {
    this.camDevice = '';
    this.micDevice = '';
    try {
      localStorage.removeItem('jv.camDevice');
      localStorage.removeItem('jv.micDevice');
      localStorage.removeItem('cameraDeviceId');
      localStorage.removeItem('micDeviceId');
    } catch {}
    const micSel = document.getElementById('micDevice') as HTMLSelectElement | null;
    const camSel = document.getElementById('camDevice') as HTMLSelectElement | null;
    if (micSel) micSel.value = '';
    if (camSel) camSel.value = '';
    this.cb.onNotice('');
  }

  private async replaceTrack(kind: 'audio' | 'video', track: MediaStreamTrack): Promise<void> {
    if (!this.outStream) return;
    for (const old of this.outStream.getTracks()) {
      if (old.kind === kind) this.outStream.removeTrack(old);
    }
    this.outStream.addTrack(track);

    const tasks: Promise<void>[] = [];
    for (const m of this.members.values()) {
      if (!m.pc || m.pc.signalingState === 'closed') continue;
      let sender = m.pc.getSenders().find((s) => s !== m.screenSender && s.track?.kind === kind);
      if (!sender) {
        sender = m.pc
          .getTransceivers()
          .find((t) => t.sender !== m.screenSender && t.receiver.track?.kind === kind)?.sender;
      }
      if (sender) {
        tasks.push(
          sender.replaceTrack(track).catch(() => {
            this.triggerIceRestart(m);
          })
        );
      } else {
        m.pc.addTrack(track, this.outStream);
      }
    }
    await Promise.allSettled(tasks);
    if (kind === 'video') this.applyMeshScaling();
  }

  private watchLocalMic(): void {
    try {
      this.localSource?.disconnect();
    } catch {
      // Ignore
    }
    this.localSource = null;
    this.localAnalyser = null;
    if (!this.micTrack) return;
    try {
      const ctx = this.getAudioContext();
      this.localSource = ctx.createMediaStreamSource(new MediaStream([this.micTrack]));
      this.localAnalyser = ctx.createAnalyser();
      this.localAnalyser.fftSize = 256;
      this.localSource.connect(this.localAnalyser);
    } catch {
      // Ignore
    }
  }

  private teardownFxChain(): void {
    this.voiceFxEngine.detachLiveMic();
  }

  getVoiceFxEngine(): VoiceFxEngine {
    return this.voiceFxEngine;
  }

  getVoiceIntensity(): number {
    return this.voiceFxEngine.getIntensity();
  }

  setVoiceIntensity(value01: number): void {
    this.voiceFxEngine.setIntensity(value01);
  }

  isVoiceMonitorOn(): boolean {
    return this.voiceFxEngine.isMonitorOn();
  }

  setVoiceMonitor(on: boolean): void {
    const ctx = on ? this.getAudioContext() : this.audioCtx;
    this.voiceFxEngine.setMonitor(on, ctx);
  }

  async toggleVoiceSoloTest(): Promise<void> {
    const ctx = this.getAudioContext();
    await this.voiceFxEngine.toggleSoloTest(ctx);
  }

  async setVoiceFx(mode: VoiceFxId): Promise<void> {
    this.voiceFx = mode;
    const ctx = mode !== 'off' || this.micOn ? this.getAudioContext() : this.audioCtx;
    if (!this.micOn || !this.rawMicTrack) {
      await this.voiceFxEngine.setPreset(ctx, mode);
      this.cb.onControlsSync();
      return;
    }
    const processed = await this.voiceFxEngine.setPreset(ctx!, mode);
    this.micTrack = processed ?? this.rawMicTrack;
    const enabled = !this.ptt || this.pressed;
    this.rawMicTrack.enabled = enabled;
    this.micTrack.enabled = enabled;
    if (this.outStream) {
      if (this.sfxTrackActive) this.reconnectSfxMic();
      else await this.replaceTrack('audio', this.micTrack);
    }
    this.watchLocalMic();
    this.cb.onControlsSync();
    this.broadcastState();
  }

  /**
   * Pipes a filtered canvas.captureStream(30) video track into active WebRTC peers
   * without dropping the call; passing `null` restores raw camera (or blank track).
   */
  async setCustomVideoTrack(track: MediaStreamTrack | null): Promise<void> {
    this.customVideoTrack = track;
    if (this.sharing) return;
    const target = track ?? (this.camOn && this.camTrack ? this.camTrack : this.blankVideoTrack);
    if (this.outStream && target) {
      await this.replaceTrack('video', target);
    }
    this.cb.onPreviewUpdate();
    this.cb.onControlsSync();
  }

  isCustomVideoActive(): boolean {
    return Boolean(this.customVideoTrack && this.customVideoTrack.readyState === 'live');
  }

  async setMicrophone(on: boolean, force = false): Promise<void> {
    if (this.memoBusy) return;
    const seq = ++this.micSeq;
    const gen = this.generation;

    if (!on) {
      this.micOn = false;
      this.pressed = false;
      this.teardownFxChain();
      const oldRaw = this.rawMicTrack;
      const old = this.micTrack;
      this.rawMicTrack = null;
      this.micTrack = null;
      if (old) old.enabled = false;
      if (oldRaw) oldRaw.enabled = false;
      if (this.outStream && this.silentAudioTrack) {
        if (this.sfxTrackActive) this.reconnectSfxMic();
        else await this.replaceTrack('audio', this.silentAudioTrack);
      }
      old?.stop();
      oldRaw?.stop();
      this.watchLocalMic();
      this.cb.onNotice('');
      this.cb.onControlsSync();
      this.broadcastState();
      return;
    }

    if (this.micTrack && !force) {
      this.micOn = true;
      this.cb.onNotice('');
      this.gateMic();
      return;
    }

    try {
      const { stream } = await acquireResilientMicStream({
        preferredDeviceId: this.micDevice,
        onResetDevice: () => {
          this.micDevice = '';
          const micSel = document.getElementById('micDevice') as HTMLSelectElement | null;
          if (micSel) micSel.value = '';
        },
        mediaDevices: navigator.mediaDevices,
      });
      if (gen !== this.generation || seq !== this.micSeq) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const oldRaw = this.rawMicTrack;
      const old = this.micTrack;
      const raw = stream.getAudioTracks()[0];
      this.rawMicTrack = raw;
      this.micTrack =
        this.voiceFx === 'off'
          ? raw
          : this.voiceFxEngine.attachLiveMic(this.getAudioContext(), raw);
      this.micOn = true;
      const enabled = !this.ptt || this.pressed;
      raw.enabled = enabled;
      this.micTrack.enabled = enabled;
      raw.onended = () => {
        if (this.rawMicTrack === raw) {
          this.teardownFxChain();
          this.rawMicTrack = null;
          this.micTrack = null;
          this.micOn = false;
          if (this.outStream && this.silentAudioTrack) {
            void this.replaceTrack('audio', this.silentAudioTrack);
          }
          this.cb.onControlsSync();
          this.broadcastState();
          this.cb.onNotice('Microphone disconnected. Choose another input in Settings.');
        }
      };
      if (this.outStream) {
        if (this.sfxTrackActive) this.reconnectSfxMic();
        else await this.replaceTrack('audio', this.micTrack);
      }
      if (old && old !== raw) old.stop();
      if (oldRaw && oldRaw !== raw) oldRaw.stop();
      this.watchLocalMic();
      this.cb.onControlsSync();
      this.broadcastState();
      this.cb.onNotice('');
    } catch (e) {
      if (seq !== this.micSeq || gen !== this.generation) return;
      const count = await inputCount('audioinput', navigator.mediaDevices);
      if (gen !== this.generation || seq !== this.micSeq) return;
      this.cb.onNotice(formatMediaErrorAccurate(e, 'Microphone', count));
      this.cb.onControlsSync();
    }
  }

  async setCamera(on: boolean, force = false, autoAdjust = false): Promise<void> {
    if (!autoAdjust && this.joined) {
      this.manualCamChoice = on;
    }
    const seq = ++this.camSeq;
    const gen = this.generation;

    if (!on) {
      this.camOn = false;
      this.customVideoTrack = null;
      const old = this.camTrack;
      this.camTrack = null;
      if (old) old.enabled = false;
      if (this.outStream && this.blankVideoTrack) {
        await this.replaceTrack('video', this.blankVideoTrack);
      }
      old?.stop();
      this.cb.onNotice('');
      this.cb.onPreviewUpdate();
      this.cb.onControlsSync();
      this.broadcastState();
      return;
    }

    if (this.camTrack && !force) {
      this.camOn = true;
      this.camTrack.enabled = true;
      this.cb.onNotice('');
      this.cb.onPreviewUpdate();
      this.cb.onControlsSync();
      this.broadcastState();
      return;
    }

    if (force && this.camTrack) {
      const prev = this.camTrack;
      this.camTrack = null;
      this.camOn = false;
      prev.stop();
      if (this.outStream && this.blankVideoTrack) {
        await this.replaceTrack('video', this.blankVideoTrack);
      }
      this.cb.onPreviewUpdate();
      this.broadcastState();
    }

    try {
      const sizes: Record<VideoQuality, [number, number, number]> = {
        light: [320, 180, 12],
        balanced: [640, 360, 20],
        clear: [1280, 720, 24],
      };
      const [w, h, fps] = sizes[this.quality];
      const { stream } = await acquireResilientCameraStream({
        preferredDeviceId: this.camDevice,
        idealWidth: w,
        idealHeight: h,
        idealFps: fps,
        facing: this.facing,
        isMobileHint: isLikelyMobileDevice(),
        onResetDevice: () => {
          this.camDevice = '';
          const camSel = document.getElementById('camDevice') as HTMLSelectElement | null;
          if (camSel) camSel.value = '';
        },
        mediaDevices: navigator.mediaDevices,
      });
      if (gen !== this.generation || seq !== this.camSeq) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.attachLocalCamTrack(stream.getVideoTracks()[0]);
      if (this.outStream && this.camTrack) {
        await this.replaceTrack('video', this.camTrack);
      }
      void this.refreshVideoInputs().then(() => this.cb.onControlsSync());
      this.cb.onPreviewUpdate();
      this.cb.onControlsSync();
      this.broadcastState();
      this.cb.onNotice('');
    } catch (e) {
      if (seq !== this.camSeq || gen !== this.generation) return;
      const count = await inputCount('videoinput', navigator.mediaDevices);
      if (gen !== this.generation || seq !== this.camSeq) return;
      this.cb.onNotice(formatMediaErrorAccurate(e, 'Camera', count));
      this.cb.onControlsSync();
    }
  }

  private async acquireCameraStream(
    primary: MediaStreamConstraints,
    fallbacks: ReadonlyArray<MediaStreamConstraints>
  ): Promise<MediaStream> {
    let lastError: unknown;
    const attempts = [primary, ...fallbacks];
    for (const c of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(c);
      } catch (err) {
        lastError = err;
        const name = (err as { name?: string } | undefined)?.name;
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          throw err;
        }
      }
    }
    throw lastError;
  }

  private attachLocalCamTrack(track: MediaStreamTrack): void {
    const old = this.camTrack;
    this.camTrack = track;
    const fm = track.getSettings?.().facingMode;
    if (fm === 'user' || fm === 'environment') this.facing = fm;
    const devId = track.getSettings?.().deviceId;
    if (typeof devId === 'string' && devId && devId !== 'default' && devId !== 'communications') {
      this.camDevice = devId;
    }
    this.camOn = true;
    track.onended = () => {
      if (this.camTrack === track) {
        this.camTrack = null;
        this.camOn = false;
        if (this.outStream && this.blankVideoTrack) {
          void this.replaceTrack('video', this.blankVideoTrack);
        }
        this.cb.onPreviewUpdate();
        this.cb.onControlsSync();
        this.broadcastState();
        this.cb.onNotice('Camera disconnected. Audio continues.');
      }
    };
    if (old && old !== track) old.stop();
  }

  /**
   * Mobile-safe camera flip (Front <-> Rear):
   * 1. Toggle facingMode between 'user' and 'environment'.
   * 2. Stop the active camera track FIRST before calling getUserMedia (prevents Android/iOS NotReadableError).
   * 3. Try exact facingMode -> ideal facingMode -> next enumerated videoinput deviceId.
   * 4. Replace track on every active peer sender without dropping connections.
   * 5. Restore previous camera + non-blocking toast on failure.
   */
  async flipCamera(): Promise<void> {
    if (this.camBusy || this.sharing) return;
    this.camBusy = true;
    const gen = this.generation;
    const seq = ++this.camSeq;
    const previousFacing = this.facing;
    const previousDevice = concreteDeviceId(this.camDevice);
    const nextMode = nextFacingMode(previousFacing);
    this.facing = nextMode;
    this.cb.onControlsSync();

    // Stop active camera track BEFORE requesting the opposite lens
    const oldTrack = this.camTrack;
    const oldDeviceId = oldTrack?.getSettings?.().deviceId ?? previousDevice;
    if (oldTrack) {
      this.camTrack = null;
      this.camOn = false;
      try {
        oldTrack.stop();
      } catch {}
      if (this.outStream && this.blankVideoTrack) {
        await this.replaceTrack('video', this.blankVideoTrack);
      }
      this.cb.onPreviewUpdate();
    }

    try {
      // Use the last post-grant snapshot. Enumeration can stall while Safari is switching lenses.
      const other = this.videoDeviceIds.find(id => id !== oldDeviceId);
      const fallbacks: MediaStreamConstraints[] = [
        { audio: false, video: { facingMode: { ideal: nextMode } } },
      ];
      if (other) fallbacks.push({ audio: false, video: { deviceId: { ideal: other } } });
      const stream = await this.acquireCameraStream(
        { audio: false, video: { facingMode: { exact: nextMode } } },
        fallbacks
      );
      if (gen !== this.generation || seq !== this.camSeq) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.camDevice = '';
      this.attachLocalCamTrack(stream.getVideoTracks()[0]);
      void this.refreshVideoInputs();
      // Ensure facing reflects requested direction if browser lacks facingMode metadata
      const actualFm = this.camTrack?.getSettings?.().facingMode;
      if (actualFm === 'user' || actualFm === 'environment') this.facing = actualFm;
      else this.facing = nextMode;
      if (this.outStream && this.camTrack) {
        await this.replaceTrack('video', this.camTrack);
      }
      this.cb.onPreviewUpdate();
      this.cb.onControlsSync();
      this.broadcastState();
      this.cb.onNotice('');
    } catch (e) {
      if (gen !== this.generation || seq !== this.camSeq) return;
      this.facing = previousFacing;
      this.camDevice = previousDevice;
      try {
        const restored = await this.acquireCameraStream(
          previousDevice
            ? { audio: false, video: { deviceId: { ideal: previousDevice } } }
            : { audio: false, video: { facingMode: { ideal: previousFacing } } },
          [{ audio: false, video: true }]
        );
        if (gen === this.generation && seq === this.camSeq) {
          this.attachLocalCamTrack(restored.getVideoTracks()[0]);
          if (this.outStream && this.camTrack) {
            await this.replaceTrack('video', this.camTrack);
          }
          this.cb.onPreviewUpdate();
          this.broadcastState();
        } else {
          restored.getTracks().forEach((t) => t.stop());
        }
      } catch {
        // Unable to restore previous camera either
      }
      this.cb.onNotice(`Could not switch camera. ${formatMediaError(e, 'Camera')}`);
    } finally {
      this.camBusy = false;
      this.cb.onControlsSync();
    }
  }

  async switchCamera(): Promise<void> {
    await this.flipCamera();
  }

  async toggleScreenShare(onUnsupported?: () => void): Promise<void> {
    if (!this.joined) return;
    if (!navigator.mediaDevices?.getDisplayMedia) {
      onUnsupported?.();
      return;
    }
    if (this.sharing) {
      await this.stopSharing();
      return;
    }
    const gen = this.generation;
    const seq = ++this.shareSeq;
    let capture: MediaStream | null = null;
    try {
      capture = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 12, max: 20 } },
        audio: false,
      });
      if (gen !== this.generation || seq !== this.shareSeq) {
        capture.getTracks().forEach((t) => t.stop());
        return;
      }
      const track = capture.getVideoTracks()[0];
      this.displayTrack = track;
      this.screenStream = new MediaStream([track]);
      this.restoreCam = this.camOn;
      this.sharing = true;
      track.onended = () => {
        if (this.sharing) void this.stopSharing();
      };
      // Add screen share on its own dedicated transceiver/stream so camera video is never overwritten
      for (const m of this.members.values()) {
        if (!m.pc || m.pc.signalingState === 'closed') continue;
        if (m.screenSender) {
          void m.screenSender.replaceTrack(track).catch(() => this.triggerIceRestart(m));
        } else {
          m.screenSender = m.pc.addTrack(track, this.screenStream);
        }
      }
      this.applyMeshScaling();
      this.cb.onPreviewUpdate();
      this.cb.onControlsSync();
      this.broadcastState();
    } catch (e) {
      capture?.getTracks().forEach((t) => t.stop());
      if (e instanceof Error && e.name !== 'NotAllowedError' && e.name !== 'AbortError') {
        this.cb.onNotice('Screen sharing could not start in this browser.');
      }
    }
  }

  async stopSharing(): Promise<void> {
    ++this.shareSeq;
    const track = this.displayTrack;
    this.displayTrack = null;
    this.screenStream = null;
    this.sharing = false;
    for (const m of this.members.values()) {
      if (m.pc && m.pc.signalingState !== 'closed' && m.screenSender) {
        try {
          m.pc.removeTrack(m.screenSender);
        } catch {
          // Ignore if already removed
        }
      }
      m.screenSender = null;
    }
    track?.stop();
    this.cb.onPreviewUpdate();
    this.cb.onControlsSync();
    this.broadcastState();
  }

  gateMic(): void {
    const enabled = this.micOn && (!this.ptt || this.pressed) && !this.memoBusy;
    if (this.rawMicTrack) this.rawMicTrack.enabled = enabled;
    if (this.micTrack) this.micTrack.enabled = enabled;
    this.cb.onControlsSync();
    this.broadcastState();
  }

  ownState(): Record<string, unknown> {
    return {
      t: 'state',
      name: this.name,
      mic: Boolean(this.micTrack?.enabled),
      cam: this.camOn,
      screen: this.sharing,
      camStreamId: this.outStream?.id ?? '',
      screenStreamId: this.screenStream?.id ?? '',
    };
  }

  sendTo(member: RoomMember, packet: Record<string, unknown>): boolean {
    const dc = member.dc;
    if (!dc || dc.readyState !== 'open') return false;
    if (dc.bufferedAmount > 2_000_000) return false;
    try {
      dc.send(JSON.stringify(packet));
      return true;
    } catch {
      return false;
    }
  }

  sendWs(packet: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(packet));
      return true;
    } catch {
      return false;
    }
  }

  broadcast(packet: Record<string, unknown>): number {
    let count = 0;
    for (const m of this.members.values()) {
      if (this.sendTo(m, packet)) count++;
    }
    return count;
  }

  broadcastState(): void {
    if (!this.joined) return;
    const state = this.ownState();
    this.broadcast(state);
    this.sendWs({
      type: 'peer-state',
      mic: state.mic,
      cam: state.cam,
      screen: state.screen,
      camStreamId: state.camStreamId,
      screenStreamId: state.screenStreamId,
    });
  }

  async renewRoomTicket(): Promise<string> {
    if (!this.joined) return '';
    const generation = this.generation;
    const { ticket } = await verifyFourDigitRoom(this.code);
    if (!this.joined || generation !== this.generation || !ticket) return '';
    this.roomTicket = ticket;
    setActiveRoomTicket(ticket);
    return ticket;
  }

  async connectRoom(code: string, name: string, ticket?: string): Promise<void> {
    if (this.joined || this.joining) return;
    this.code = code;
    this.name = name;
    this.roomTicket = (ticket ?? getActiveRoomTicket()).trim();
    if (this.roomTicket) setActiveRoomTicket(this.roomTicket);
    this.joining = true;
    this.manualCamChoice = false;
    this.reconnectAttempt = 0;
    const gen = ++this.generation;

    try {
      this.ensureBaseMedia();
    } catch (err) {
      this.leave();
      throw err;
    }
    this.cb.onStatusChange('connecting', 'Connecting');
    // A slow relay provider must not hold the lobby hostage. Use STUN while
    // waiting and install late TURN credentials on still-connecting peers.
    this.iceServers = FALLBACK_STUN;
    const discovery = this.refreshIceIfNeeded(true);
    let timeoutId: number | undefined;
    try {
      await Promise.race([discovery, new Promise<void>(resolve => {
        timeoutId = window.setTimeout(resolve, 2000);
      })]);
    } finally {
      window.clearTimeout(timeoutId);
    }
    if (gen !== this.generation) {
      throw new Error('Room connection cancelled.');
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const timeout = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          this.leave();
          reject(new Error('Signaling timed out. Check your network and try again.'));
        }
      }, 14_000);

      this.openSignalingSocket(gen, () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          this.joined = true;
          this.joining = false;
          this.hasConnectedOnce = true;
          this.startMeterLoop();
          this.startWsKeepalive();
          this.startHeartbeat();
          this.startWatchdog();
          this.attachBackgroundRecovery();
          void this.acquireWakeLock();
          void this.refreshVideoInputs().then(() => this.cb.onControlsSync());
          this.broadcastState();
          resolve();
        }
      }, (err) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          this.leave();
          reject(err);
        }
      });
    });
  }

  private openSignalingSocket(
    gen: number,
    onFirstWelcome?: () => void,
    onFirstFail?: (err: Error) => void
  ): void {
    if (gen !== this.generation) return;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
    }

    const ws = new WebSocket(buildSignalingWsUrl(this.code, this.name, this.roomTicket));
    this.ws = ws;
    let welcomed = false;

    ws.onopen = () => {
      if (gen !== this.generation || this.ws !== ws) return;
      this.wsConnected = true;
      this.reconnectAttempt = 0;
    };

    ws.onmessage = (ev) => {
      if (gen !== this.generation || this.ws !== ws || typeof ev.data !== 'string') return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(ev.data) as Record<string, unknown>;
      } catch {
        return;
      }

      if (msg.type === 'welcome') {
        welcomed = true;
        const isReconnect = this.hasConnectedOnce && this.joined;
        const prevMyPeerId = this.myPeerId;
        this.myPeerId = String(msg.peerId ?? '');
        this.mySlot = Number(msg.slot ?? 1);
        this.cb.onStatusChange('live', 'Live');
        this.cb.onNotice('');

        const peers = Array.isArray(msg.peers) ? msg.peers : [];
        const livePeerIds = new Set<string>();
        for (const p of peers) {
          const peer = p as { peerId: string; slot: number; name: string };
          if (!peer.peerId || peer.peerId === this.myPeerId) continue;
          livePeerIds.add(peer.peerId);
          const member = this.ensureMember(peer.peerId, peer.slot, peer.name);
          if (isReconnect && prevMyPeerId !== this.myPeerId) {
            this.rebuildPeerConnection(member, true);
          } else {
            this.ensurePeerConnection(member, true);
          }
        }
        // Remove any stale ghost members not present in the authoritative peer list
        for (const existingId of Array.from(this.members.keys())) {
          if (!livePeerIds.has(existingId)) {
            this.removeMember(existingId, true);
          }
        }
        if (peers.length >= 5) {
          if (this.autoQuality) this.quality = 'light';
          if (this.camOn && !this.sharing && !this.manualCamChoice) {
            void this.setCamera(false, false, true);
            this.cb.onNotice('Audio-first mode enabled for smooth multi-party audio. Toggle Camera anytime.');
          }
        }
        if (Array.isArray(msg.thermalWall)) {
          this.cb.onWsPacket?.({ type: 'thermal-wall', strips: msg.thermalWall });
        }
        if (msg.stage) this.cb.onWsPacket?.({ type: 'stage:snapshot', stage: msg.stage, now: msg.serverNow });
        if (msg.bassMode === true) {
          this.cb.onWsPacket?.({ type: 'bass_mode', enabled: true });
        }
        if (msg.chessState && typeof msg.chessState === 'object') {
          this.cb.onWsPacket?.({ type: 'chess', state: msg.chessState, serverNow: Date.now() });
        }
        if (msg.impostorView && typeof msg.impostorView === 'object') {
          this.cb.onWsPacket?.({ type: 'activity:impostor-state', state: msg.impostorView });
        }
        if (msg.drawGuessView && typeof msg.drawGuessView === 'object') {
          this.cb.onWsPacket?.({ type: 'activity:drawguess-state', state: msg.drawGuessView });
        }
        if (Array.isArray(msg.usedTriviaIds)) {
          this.cb.onWsPacket?.({ type: 'activity:trivia-used', ids: msg.usedTriviaIds });
        }
        if (Array.isArray(msg.chatHistory) && msg.chatHistory.length > 0) {
          this.cb.onWsPacket?.({ type: 'room-chat-history', messages: msg.chatHistory });
        }
        if (msg.watchState && typeof msg.watchState === 'object') {
          this.cb.onWsPacket?.({ type: 'watch', watch: msg.watchState, replay: true });
        }
        if (msg.djState && typeof msg.djState === 'object') {
          this.cb.onWsPacket?.({
            type: 'dj:state',
            dj: msg.djState,
            skipThreshold: msg.djSkipThreshold,
            advanced: false,
          });
        }
        if (msg.scoreboard && typeof msg.scoreboard === 'object') {
          this.cb.onWsPacket?.({
            type: 'scoreboard:state',
            scoreboard: msg.scoreboard,
            ranked: msg.scoreboardRanked,
          });
        }
        this.applyMeshScaling();
        this.cb.onMembersChange();
        if (isReconnect) {
          this.broadcastState();
          this.cb.onWsReconnect?.();
        }
        onFirstWelcome?.();
        return;
      }

      if (msg.type === 'peer-state' && typeof msg.from === 'string') {
        const m = this.members.get(msg.from);
        if (m) {
          this.applyPeerState(m, msg);
        }
        return;
      }

      if (
        /^(blueprint|sprint|activity|dj|scoreboard):/.test(String(msg.type)) ||
        msg.type === 'deutsch' ||
        msg.type === 'thermal' ||
        msg.type === 'chess' ||
        msg.type === 'ash_room_reply' ||
        msg.type === 'room-chat' ||
        msg.type === 'room-chat-ack' ||
        msg.type === 'watch' ||
        msg.type === 'radio:sync' ||
        msg.type === 'meme_play' ||
        msg.type === 'meme_stop' ||
        msg.type === 'dual_ping_shockwave' ||
        msg.type === 'self_destruct' ||
        msg.type === 'self_destruct_cooldown' ||
        msg.type === 'bass_mode'
      ) {
        this.cb.onWsPacket?.(msg);
        return;
      }

      if (msg.type === 'peer-joined') {
        const peer = msg.peer as { peerId: string; slot: number; name: string } | undefined;
        if (!peer?.peerId || peer.peerId === this.myPeerId) return;
        const returning = this.departures.has(peer.peerId);
        const timer = this.departures.get(peer.peerId);
        if (timer) {
          window.clearTimeout(timer);
          this.departures.delete(peer.peerId);
        }
        const member = this.ensureMember(peer.peerId, peer.slot, peer.name);
        if (!returning) {
          this.cb.onSystemMessage(`${member.name} joined the room.`);
        }
        this.ensurePeerConnection(member, false);
        this.applyMeshScaling();
        this.cb.onStatusChange('live', 'Live');
        this.cb.onMembersChange();
        return;
      }

      if (msg.type === 'peer-reconnected') {
        const peer = msg.peer as { peerId: string; slot: number; name: string } | undefined;
        if (!peer?.peerId || peer.peerId === this.myPeerId) return;
        const timer = this.departures.get(peer.peerId);
        if (timer) {
          window.clearTimeout(timer);
          this.departures.delete(peer.peerId);
        }
        const existing = this.members.get(peer.peerId);
        if (existing) {
          existing.slot = peer.slot;
          existing.name = peer.name;
          // Preserve healthy WebRTC peer connection & media tracks across socket-only reconnects.
          if (!existing.pc || existing.pc.signalingState === 'closed') {
            this.ensurePeerConnection(existing, false);
          }
        } else {
          const member = this.ensureMember(peer.peerId, peer.slot, peer.name);
          this.ensurePeerConnection(member, false);
        }
        this.cb.onStatusChange('live', 'Live');
        this.cb.onMembersChange();
        return;
      }

      if (msg.type === 'peer-left') {
        const peerId = String(msg.peerId ?? '');
        this.removeMember(peerId);
        return;
      }

      if (msg.type === 'peer-updated') {
        const peerId = String(msg.peerId ?? '');
        const m = this.members.get(peerId);
        if (m && typeof msg.name === 'string') {
          m.name = msg.name;
          this.cb.onMembersChange();
        }
        return;
      }

      if (msg.type === 'signal' && typeof msg.from === 'string') {
        const fromId = msg.from;
        const m = this.ensureMember(
          fromId,
          Number(msg.slot ?? 1),
          String(msg.name ?? 'Friend')
        );
        void this.handleSignal(m, msg.payload as Record<string, unknown>);
      }
    };

    ws.onclose = () => {
      if (gen !== this.generation || this.ws !== ws) return;
      this.wsConnected = false;
      if (!welcomed && onFirstFail) {
        onFirstFail(new Error('Could not connect to room signaling.'));
        return;
      }
      if (this.joined) {
        this.scheduleReconnect(gen);
      }
    };

    ws.onerror = () => {
      if (!welcomed && onFirstFail) {
        onFirstFail(new Error('Unable to open room WebSocket.'));
      }
    };
  }

  private scheduleReconnect(gen: number): void {
    if (gen !== this.generation || !this.joined) return;
    if (this.reconnectTimer !== null) return;

    if (!navigator.onLine) {
      this.cb.onStatusChange('offline', 'Offline');
      this.cb.onNotice('Network offline. Reconnecting automatically when back online…');
      return;
    }

    const attempt = ++this.reconnectAttempt;
    const baseMs = Math.min(15_000, 1000 * Math.pow(2, Math.min(attempt - 1, 4)));
    const jitterMs = Math.floor(Math.random() * 600);
    const delayMs = baseMs + jitterMs;

    this.cb.onStatusChange('reconnecting', `Reconnecting (${Math.round(delayMs / 1000)}s)`);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (gen !== this.generation || !this.joined) return;
      void (async () => {
        await this.renewRoomTicket().catch(() => '');
        if (gen === this.generation && this.joined && !this.wsConnected) {
          this.openSignalingSocket(gen);
        }
      })();
    }, delayMs);
  }

  onOnline(): void {
    if (!this.joined) return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempt = 0;
    const gen = this.generation;
    if (!this.wsConnected) {
      void (async () => {
        await this.renewRoomTicket().catch(() => '');
        if (gen === this.generation && this.joined && !this.wsConnected) {
          this.openSignalingSocket(gen);
        }
      })();
    }
    this.reconnectAllPeers();
  }

  onOffline(): void {
    if (this.joined) {
      this.cb.onStatusChange('offline', 'Offline');
      this.cb.onNotice('Device appears offline. Calls will retry when signal returns.');
    }
  }

  private sendSignal(to: string, payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const epoch = this.rebuildEpochs.get(to) ?? 0;
      const stamped =
        epoch > 0 && typeof payload.epoch !== 'number' ? { ...payload, epoch } : payload;
      this.ws.send(JSON.stringify({ type: 'signal', to, payload: stamped }));
    }
  }

  private ensureMember(peerId: string, slot: number, name: string): RoomMember {
    let m = this.members.get(peerId);
    if (!m) {
      m = {
        peerId,
        slot,
        name: name.slice(0, 24) || `Friend ${slot}`,
        mic: false,
        cam: false,
        screen: false,
        ready: false,
        volume: 1,
        rttMs: null,
        lastPongAt: 0,
        firstPingAt: 0,
        pc: null,
        dc: null,
        stream: null,
        camStream: null,
        screenStream: null,
        audioStream: null,
        camStreamId: '',
        screenStreamId: '',
        remoteStreams: new Map(),
        screenSender: null,
        analyser: null,
        audioSource: null,
        makingOffer: false,
        ignoreOffer: false,
        isSettingRemoteAnswerPending: false,
        lastIceRestartAt: 0,
        connectingSince: 0,
        failedSince: 0,
        iceRestartAttempts: 0,
        signalQueue: Promise.resolve(),
        lastDataRate: [],
        pendingCandidates: [],
      };
      this.members.set(peerId, m);
    }
    return m;
  }

  private applyPeerState(m: RoomMember, d: Record<string, unknown>): void {
    if (typeof d.name === 'string') m.name = displayName(d.name);
    m.mic = d.mic === true;
    m.cam = d.cam === true;
    const wasSharing = m.screen;
    m.screen = d.screen === true;
    if (typeof d.camStreamId === 'string') m.camStreamId = d.camStreamId;
    if (typeof d.screenStreamId === 'string') m.screenStreamId = d.screenStreamId;
    if (m.screenStreamId && m.remoteStreams?.has(m.screenStreamId)) {
      m.screenStream = m.remoteStreams.get(m.screenStreamId) ?? null;
    }
    if (m.camStreamId && m.remoteStreams?.has(m.camStreamId)) {
      m.camStream = m.remoteStreams.get(m.camStreamId) ?? null;
      if (m.camStream) m.stream = m.camStream;
    }
    if (!m.screen && wasSharing) {
      m.screenStream = null;
      this.cb.onRemoteScreenStream?.(m, null);
    } else if (m.screen && m.screenStream) {
      this.cb.onRemoteScreenStream?.(m, m.screenStream);
    }
    this.cb.onMembersChange();
  }

  private async refreshIceIfNeeded(force = false): Promise<RTCIceServer[]> {
    if (!force && this.iceServers.length > 0 && !isIceConfigExpiringSoon(this.iceExpiresAtMs)) {
      return this.iceServers;
    }
    if (this.iceRefreshPromise) return this.iceRefreshPromise;
    const gen = this.generation;
    const p = fetchIceConfig(this.roomTicket)
      .then(async (cfg) => {
        if (cfg.unauthorized && this.joined && gen === this.generation) {
          const fresh = await this.renewRoomTicket().catch(() => '');
          if (gen === this.generation && this.joined && fresh) {
            return fetchIceConfig(fresh);
          }
        }
        return cfg;
      })
      .then((cfg) => {
        if (gen === this.generation && cfg.iceServers.length > 0) {
          this.iceServers = cfg.iceServers;
          this.iceExpiresAtMs = cfg.expiresAtMs;
          const hasRelay = cfg.iceServers.some(s => [s.urls].flat().some(url => /^turns?:/i.test(url)));
          this.nextIceRetry = hasRelay ? 0 : Date.now() + 30_000;
          if (hasRelay) {
            for (const member of this.members.values()) {
              const pc = member.pc;
              if (!pc || pc.signalingState === 'closed') continue;
              this.applyIceConfig(pc, this.iceServers);
              // A remote track can arrive before ICE succeeds, even on an unreachable path.
              const connected = pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed';
              if (!connected && !member.iceRestartAttempts) {
                try { pc.restartIce(); } catch { /* Watchdog handles failed peers */ }
              }
            }
          }
        }
        return this.iceServers;
      })
      .finally(() => {
        if (this.iceRefreshPromise === p) this.iceRefreshPromise = null;
      });
    this.iceRefreshPromise = p;
    return p;
  }

  private applyIceConfig(pc: RTCPeerConnection, iceServers: RTCIceServer[]): void {
    if (!pc || pc.signalingState === 'closed' || iceServers.length === 0) return;
    try {
      const current = typeof pc.getConfiguration === 'function' ? pc.getConfiguration() : {};
      pc.setConfiguration({ ...current, iceServers });
    } catch {
      // Browser may reject setConfiguration on closing connections
    }
  }

  private ensurePeerConnection(m: RoomMember, createOfferer: boolean): void {
    if (m.pc && m.pc.signalingState !== 'closed') return;
    const gen = this.generation;
    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceTransportPolicy: this.relayOnly ? 'relay' : 'all',
    });
    if (isIceConfigExpiringSoon(this.iceExpiresAtMs) || (this.nextIceRetry && Date.now() >= this.nextIceRetry)) {
      void this.refreshIceIfNeeded(true).then((fresh) => {
        if (gen === this.generation && m.pc === pc) {
          this.applyIceConfig(pc, fresh);
        }
      });
    }
    m.pc = pc;
    m.screenSender = null;
    m.makingOffer = false;
    m.ignoreOffer = false;
    m.isSettingRemoteAnswerPending = false;
    m.connectingSince = Date.now();
    m.failedSince = 0;

    if (this.outStream) {
      for (const track of this.outStream.getTracks()) {
        pc.addTrack(track, this.outStream);
      }
    }
    // Late joiners immediately receive active screen share on its own dedicated stream
    if (this.displayTrack && this.screenStream) {
      m.screenSender = pc.addTrack(this.displayTrack, this.screenStream);
    }

    const polite = isPolitePeer(this.myPeerId, m.peerId);

    pc.onnegotiationneeded = async () => {
      if (gen !== this.generation || m.pc !== pc) return;
      if (m.makingOffer || pc.signalingState !== 'stable') return;
      try {
        m.makingOffer = true;
        await pc.setLocalDescription();
        if (m.pc === pc && this.members.get(m.peerId) === m && pc.localDescription) {
          this.sendSignal(m.peerId, { description: pc.localDescription });
        }
      } catch {
        // Ignore transient negotiation race; Perfect Negotiation retries safely
      } finally {
        m.makingOffer = false;
      }
    };

    pc.onicecandidate = ({ candidate }) => {
      if (gen !== this.generation || m.pc !== pc || !candidate) return;
      this.sendSignal(m.peerId, { candidate });
    };

    pc.oniceconnectionstatechange = () => {
      if (gen !== this.generation || m.pc !== pc) return;
      const st = pc.iceConnectionState;
      if (st === 'connected' || st === 'completed') {
        m.ready = true;
        m.connectingSince = 0;
        m.failedSince = 0;
        m.iceRestartAttempts = 0;
      } else if (st === 'checking' || st === 'new') {
        if (!m.connectingSince) m.connectingSince = Date.now();
        m.failedSince = 0;
      } else if (st === 'disconnected' || st === 'failed') {
        m.ready = false;
        if (!m.failedSince) m.failedSince = Date.now();
        if (st === 'failed') this.triggerIceRestart(m);
      }
      this.cb.onMembersChange();
    };

    pc.onconnectionstatechange = () => {
      if (gen !== this.generation || m.pc !== pc) return;
      const st = pc.connectionState;
      if (st === 'connected') {
        m.ready = true;
        m.connectingSince = 0;
        m.failedSince = 0;
        m.iceRestartAttempts = 0;
      } else if (st === 'connecting') {
        if (!m.connectingSince) m.connectingSince = Date.now();
      } else if (st === 'disconnected' || st === 'failed') {
        m.ready = false;
        if (!m.failedSince) m.failedSince = Date.now();
        if (st === 'failed') this.triggerIceRestart(m);
      }
      this.cb.onMembersChange();
    };

    pc.ontrack = (ev) => {
      if (gen !== this.generation || m.pc !== pc) return;
      m.remoteStreams = m.remoteStreams ?? new Map();
      const rawStream = ev.streams[0];
      const track = ev.track;

      if (track.kind === 'audio') {
        const audioStream = rawStream ?? m.audioStream ?? new MediaStream();
        if (!audioStream.getAudioTracks().some((t) => t.id === track.id)) {
          audioStream.addTrack(track);
        }
        m.audioStream = audioStream;
        m.ready = true;
        try {
          m.audioSource?.disconnect();
          const ctx = this.getAudioContext();
          m.audioSource = ctx.createMediaStreamSource(audioStream);
          m.analyser = ctx.createAnalyser();
          m.analyser.fftSize = 256;
          m.audioSource.connect(m.analyser);
        } catch {
          // Ignore until user gesture unlocks AudioContext
        }
        this.routePeerAudio(m);
        this.cb.onMembersChange();
        return;
      }

      // Video track: keep camera stream and screen-share stream strictly separated
      let videoStream: MediaStream;
      if (rawStream) {
        videoStream = rawStream;
      } else {
        videoStream = new MediaStream([track]);
      }
      m.remoteStreams.set(videoStream.id, videoStream);

      const isScreen =
        (Boolean(m.screenStreamId) && videoStream.id === m.screenStreamId) ||
        (m.screen && Boolean(m.camStream) && m.camStream!.id !== videoStream.id) ||
        (Boolean(m.camStream) && m.camStream!.id !== videoStream.id && videoStream.id !== m.camStreamId);

      if (isScreen) {
        m.screenStream = videoStream;
        track.onended = () => {
          if (m.screenStream === videoStream) {
            m.screenStream = null;
            this.cb.onRemoteScreenStream?.(m, null);
            this.cb.onMembersChange();
          }
        };
        this.cb.onRemoteScreenStream?.(m, videoStream);
      } else {
        m.camStream = videoStream;
        m.stream = videoStream;
        this.cb.onRemoteStream(m, videoStream);
      }
      m.ready = true;
      this.cb.onMembersChange();
    };

    if (createOfferer) {
      const dc = pc.createDataChannel('jv-data', { ordered: true });
      this.wireDataChannel(m, dc, polite);
    } else {
      pc.ondatachannel = (ev) => {
        this.wireDataChannel(m, ev.channel, polite);
      };
    }
    this.applyMeshScalingForMember(m);
  }

  private applyMeshScaling(): void {
    const totalPeers = 1 + this.members.size;
    if (totalPeers > 5 && this.autoQuality && this.quality !== 'light' && !this.sharing) {
      this.quality = 'light';
      if (this.camOn && !this.adaptationBusy) {
        this.adaptationBusy = true;
        void this.setCamera(true, true, true).finally(() => {
          this.adaptationBusy = false;
          this.cb.onControlsSync();
        });
      }
    }
    for (const m of this.members.values()) {
      this.applyMeshScalingForMember(m);
    }
  }

  private applyMeshScalingForMember(m: RoomMember): void {
    if (!m.pc || m.pc.signalingState === 'closed') return;
    const totalPeers = 1 + this.members.size;
    const isLarge = totalPeers > 5;
    const targetBitrate = isLarge
      ? totalPeers >= 8
        ? 110_000
        : 180_000
      : this.quality === 'clear'
        ? 1_200_000
        : this.quality === 'balanced'
          ? 600_000
          : 240_000;
    const targetFps = isLarge ? (totalPeers >= 8 ? 8 : 12) : this.quality === 'clear' ? 24 : this.quality === 'balanced' ? 20 : 12;

    for (const sender of m.pc.getSenders()) {
      if (sender.track?.kind !== 'video') continue;
      try {
        const params = sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        params.encodings[0].maxBitrate = targetBitrate;
        params.encodings[0].maxFramerate = targetFps;
        void sender.setParameters(params).catch(() => {});
      } catch {
        // Browser does not allow synchronous get/setParameters cleanly in this state
      }
    }
  }

  private wireDataChannel(m: RoomMember, dc: RTCDataChannel, _polite: boolean): void {
    m.dc = dc;
    const gen = this.generation;
    dc.onopen = () => {
      if (gen !== this.generation || m.dc !== dc) return;
      this.sendTo(m, this.ownState());
      this.cb.onMembersChange();
    };
    const budget = new PacketBudget();
    dc.onmessage = (ev) => {
      if (
        gen !== this.generation ||
        m.dc !== dc ||
        typeof ev.data !== 'string' ||
        ev.data.length > 750_000 || !budget.allow('total', 64) ||
        (ev.data.length > 16_384 && !budget.allow('large', 4, 5000))
      )
        return;
      let d: Record<string, unknown>;
      try {
        const parsed = JSON.parse(ev.data) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        d = parsed as Record<string, unknown>;
      } catch {
        return;
      }
      if (d.t === 'watchState' && !budget.allow('watch', 8)) return;
      if ((d.t === 'activity' || d.t === 'activityVote') && !budget.allow('activity', 16)) return;
      if (d.t === 'state') {
        this.applyPeerState(m, d);
        return;
      }
      if (d.t === 'ping' && typeof d.n === 'number') {
        this.sendTo(m, { t: 'pong', n: d.n });
        return;
      }
      if (d.t === 'pong' && typeof d.n === 'number') {
        m.rttMs = Math.max(0, Date.now() - d.n);
        m.lastPongAt = Date.now();
        this.cb.onMembersChange();
        return;
      }
      this.cb.onDataPacket(m, d);
    };
    dc.onclose = () => {
      if (gen !== this.generation || m.dc !== dc) return;
      this.cb.onMembersChange();
    };
  }

  private handleSignal(m: RoomMember, payload: Record<string, unknown>): Promise<void> {
    if (!payload || typeof payload !== 'object') return Promise.resolve();
    if (!m.pc || m.pc.signalingState === 'closed') this.ensurePeerConnection(m, false);
    const prev = m.signalQueue ?? Promise.resolve();
    const gen = this.generation;
    const connection = m.pc;
    const next = prev.then(() => {
      if (gen !== this.generation || this.members.get(m.peerId) !== m || m.pc !== connection) return;
      return this.processSignal(m, payload);
    }).catch(() => {});
    m.signalQueue = next;
    return next;
  }

  private async processSignal(m: RoomMember, payload: Record<string, unknown>): Promise<void> {
    const currentEpoch = this.rebuildEpochs.get(m.peerId) ?? 0;
    const incomingEpoch =
      typeof payload.epoch === 'number' && Number.isFinite(payload.epoch) ? payload.epoch : null;
    if (incomingEpoch !== null && incomingEpoch < currentEpoch) {
      // Ignore stale signals belonging to an older rebuild epoch.
      return;
    }

    if (payload.type === 'rebuild') {
      this.rebuildPeerConnection(m, false, incomingEpoch ?? currentEpoch + 1);
      return;
    }

    const pc = m.pc;
    if (!pc) return;
    const polite = isPolitePeer(this.myPeerId, m.peerId);

    if (payload.renegotiate === true) {
      if (pc.signalingState === 'stable' && !m.makingOffer) {
        try {
          m.makingOffer = true;
          const offer = await pc.createOffer({ iceRestart: true });
          await pc.setLocalDescription(offer);
          if (m.pc === pc && this.members.get(m.peerId) === m && pc.localDescription) {
            this.sendSignal(m.peerId, { description: pc.localDescription });
          }
        } catch {
          // Next watchdog tick will retry
        } finally {
          m.makingOffer = false;
        }
      }
      return;
    }

    try {
      const description = payload.description as RTCSessionDescriptionInit | undefined;
      if (description) {
        const { ignoreOffer } = evaluateOfferCollision(description.type, {
          polite,
          makingOffer: m.makingOffer,
          signalingState: pc.signalingState,
          isSettingRemoteAnswerPending: m.isSettingRemoteAnswerPending,
        });
        m.ignoreOffer = ignoreOffer;
        if (m.ignoreOffer) return;

        m.ignoreOffer = false;
        m.isSettingRemoteAnswerPending = description.type === 'answer';
        try {
          await pc.setRemoteDescription(description);
        } finally {
          m.isSettingRemoteAnswerPending = false;
        }

        if (m.pc !== pc || this.members.get(m.peerId) !== m) return;
        // Immediately flush ICE candidates queued before remoteDescription resolved
        await this.iceQueue.flush(m.peerId, async (cand) => {
          await pc.addIceCandidate(cand);
        });

        if (description.type === 'offer') {
          await pc.setLocalDescription();
          if (m.pc === pc && this.members.get(m.peerId) === m && pc.localDescription) {
            this.sendSignal(m.peerId, { description: pc.localDescription });
          }
        }
      } else if (payload.candidate) {
        const cand = payload.candidate as RTCIceCandidateInit;
        if (!pc.remoteDescription || m.isSettingRemoteAnswerPending) {
          this.iceQueue.enqueue(m.peerId, cand);
          return;
        }
        try {
          await pc.addIceCandidate(cand);
        } catch (err) {
          if (!m.ignoreOffer) throw err;
        }
      }
    } catch {
      // Recover gently via per-peer watchdog ICE restart / rebuild
    }
  }

  private triggerIceRestart(m: RoomMember): void {
    const now = Date.now();
    if (!m.pc || m.pc.signalingState === 'closed' || now - m.lastIceRestartAt < 4000) return;
    m.lastIceRestartAt = now;
    m.iceRestartAttempts = (m.iceRestartAttempts ?? 0) + 1;
    const pc = m.pc;
    const gen = this.generation;
    const polite = isPolitePeer(this.myPeerId, m.peerId);

    const doRestart = () => {
      if (gen !== this.generation || m.pc !== pc || pc.signalingState === 'closed') return;
      try {
        pc.restartIce();
        // Impolite peer actively emits an iceRestart offer so recovery never stalls
        if (!polite && pc.signalingState === 'stable' && !m.makingOffer) {
          m.makingOffer = true;
          void pc
            .createOffer({ iceRestart: true })
            .then((offer) => pc.setLocalDescription(offer))
            .then(() => {
              if (m.pc === pc && this.members.get(m.peerId) === m && pc.localDescription) {
                this.sendSignal(m.peerId, { description: pc.localDescription });
              }
            })
            .catch(() => {})
            .finally(() => {
              m.makingOffer = false;
            });
        }
      } catch {
        // Next watchdog tick escalates to per-peer rebuild
      }
    };

    if (isIceConfigExpiringSoon(this.iceExpiresAtMs) || (this.nextIceRetry && Date.now() >= this.nextIceRetry)) {
      void this.refreshIceIfNeeded(true).then((fresh) => {
        if (gen !== this.generation || m.pc !== pc || pc.signalingState === 'closed') return;
        this.applyIceConfig(pc, fresh);
        doRestart();
      });
      return;
    }
    doRestart();
  }

  private rebuildPeerConnection(
    m: RoomMember,
    notifyRemote = true,
    incomingEpoch?: number
  ): void {
    const prevEpoch = this.rebuildEpochs.get(m.peerId) ?? 0;
    const nextEpoch = Math.max(prevEpoch + 1, incomingEpoch ?? 0);
    this.rebuildEpochs.set(m.peerId, nextEpoch);
    this.iceQueue.clear(m.peerId);
    try {
      m.audioSource?.disconnect();
      m.dc?.close();
      m.pc?.close();
    } catch {}
    m.pc = null;
    m.dc = null;
    m.screenSender = null;
    m.audioSource = null;
    m.analyser = null;
    m.ready = false;
    m.makingOffer = false;
    m.ignoreOffer = false;
    m.isSettingRemoteAnswerPending = false;
    m.connectingSince = Date.now();
    m.failedSince = 0;
    m.iceRestartAttempts = 0;
    m.lastIceRestartAt = Date.now();

    const shouldCreateDc = !isPolitePeer(this.myPeerId, m.peerId);
    this.ensurePeerConnection(m, shouldCreateDc);
    if (notifyRemote) {
      this.sendSignal(m.peerId, { type: 'rebuild', epoch: nextEpoch });
    }
    this.cb.onMembersChange();
  }

  private startWatchdog(): void {
    if (this.watchdogTimer !== null) window.clearInterval(this.watchdogTimer);
    this.watchdogTimer = window.setInterval(() => {
      if (!this.joined) return;
      const now = Date.now();
      for (const m of this.members.values()) {
        if (!m.pc || m.pc.signalingState === 'closed') continue;
        const action = getWatchdogAction({
          connectionState: m.pc.connectionState,
          iceConnectionState: m.pc.iceConnectionState,
          connectingSince: m.connectingSince ?? 0,
          failedSince: m.failedSince ?? 0,
          iceRestartAttempts: m.iceRestartAttempts ?? 0,
          lastRecoveryAt: m.lastIceRestartAt,
          now,
        });
        if (action === 'ice-restart') {
          this.triggerIceRestart(m);
        } else if (action === 'rebuild') {
          this.rebuildPeerConnection(m, true);
        }
      }
    }, 1000);
  }

  reconnectAllPeers(): void {
    if (!this.joined) return;
    for (const m of this.members.values()) {
      m.lastIceRestartAt = 0;
      m.iceRestartAttempts = 0;
      this.triggerIceRestart(m);
    }
  }

  private removeMember(peerId: string, silent = false): void {
    const m = this.members.get(peerId);
    if (!m) return;
    this.clearPeerGain(peerId);
    this.iceQueue.clear(peerId);
    this.members.delete(peerId);
    try {
      m.audioSource?.disconnect();
      m.dc?.close();
      m.pc?.close();
    } catch {
      // Ignore
    }
    m.pc = null;
    m.dc = null;
    this.cb.onRemoteScreenStream?.(m, null);
    if (!silent) {
      const gen = this.generation;
      const name = m.name;
      const timer = window.setTimeout(() => {
        this.departures.delete(peerId);
        if (gen === this.generation && this.joined && !this.members.has(peerId)) {
          this.cb.onSystemMessage(`${name} left the room.`);
          this.cb.onStatusChange(
            this.wsConnected ? 'live' : 'reconnecting',
            this.wsConnected ? 'Live' : 'Reconnecting'
          );
        }
      }, 3200);
      this.departures.set(peerId, timer);
      this.cb.onStatusChange('peer-left', 'Peer Left');
    }
    this.applyMeshScaling();
    this.cb.onMembersChange();
  }

  private startWsKeepalive(): void {
    if (this.wsKeepaliveTimer !== null) window.clearInterval(this.wsKeepaliveTimer);
    // Raw 'ping' matches RoomSessionDO setWebSocketAutoResponse('ping','pong') without waking the DO.
    this.wsKeepaliveTimer = window.setInterval(() => {
      if (!this.joined) return;
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send('ping');
        } catch {}
      }
    }, 25_000);
  }

  private async acquireWakeLock(): Promise<void> {
    try {
      const nav = navigator as Navigator & {
        wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> };
      };
      if (!nav.wakeLock || !this.joined || document.hidden) return;
      this.wakeLock = await nav.wakeLock.request('screen');
    } catch {
      this.wakeLock = null;
    }
  }

  private releaseWakeLock(): void {
    const wl = this.wakeLock;
    this.wakeLock = null;
    if (wl) void wl.release().catch(() => {});
  }

  private resumeMediaAfterBackground(): void {
    if (!this.joined || document.hidden) return;
    if (!this.wakeLock) void this.acquireWakeLock();
    const suspended = Boolean(this.audioCtx && needsAudioResume(this.audioCtx.state));
    if (suspended) {
      void this.audioCtx?.resume().catch(() => {});
    }
    // iOS Safari fallback: unmute & nudge remote <video>/<audio> elements if Web Audio stays suspended
    const els = document.querySelectorAll<HTMLMediaElement>('#grid video, #grid audio');
    for (const el of els) {
      const isLocal = Boolean(el.closest('.tile[data-id="me"]'));
      if (!isLocal && suspended && el.muted) {
        el.muted = false;
      }
      if (el.paused) {
        void el.play().catch(() => {});
      }
    }
  }

  private attachBackgroundRecovery(): void {
    this.detachBackgroundRecovery();
    this.onVisibilityResumeBound = () => this.resumeMediaAfterBackground();
    document.addEventListener('visibilitychange', this.onVisibilityResumeBound);
    window.addEventListener('pageshow', this.onVisibilityResumeBound);
  }

  private detachBackgroundRecovery(): void {
    if (!this.onVisibilityResumeBound) return;
    document.removeEventListener('visibilitychange', this.onVisibilityResumeBound);
    window.removeEventListener('pageshow', this.onVisibilityResumeBound);
    this.onVisibilityResumeBound = null;
  }

  private startHeartbeat(): void {
    if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
    this.pingTimer = window.setInterval(async () => {
      if (!this.joined) return;
      const now = Date.now();
      let poor = false;
      let changed = false;
      for (const m of this.members.values()) {
        const prevRtt = m.rttMs;
        if (m.dc?.readyState === 'open') {
          m.firstPingAt = m.firstPingAt || now;
          this.sendTo(m, { t: 'ping', n: now });
        }
        if (m.pc) {
          try {
            const stats = await m.pc.getStats();
            stats.forEach((s) => {
              if (
                s.type === 'candidate-pair' &&
                s.state === 'succeeded' &&
                s.nominated &&
                typeof s.currentRoundTripTime === 'number'
              ) {
                m.rttMs = Math.round(s.currentRoundTripTime * 1000);
                if (m.rttMs > 420) poor = true;
              }
            });
          } catch {
            // Ignore
          }
        }
        if (m.rttMs !== prevRtt) changed = true;
      }

      if (this.autoQuality && this.camOn && !this.sharing && !this.adaptationBusy) {
        this.poorSamples = poor ? this.poorSamples + 1 : 0;
        if ((this.members.size >= 3 || this.poorSamples >= 3) && this.quality !== 'light') {
          this.adaptationBusy = true;
          changed = true;
          this.quality = this.quality === 'clear' ? 'balanced' : 'light';
          void this.setCamera(true, true, true).finally(() => {
            this.adaptationBusy = false;
            this.cb.onControlsSync();
          });
        }
      }
      if (changed) this.cb.onMembersChange();
    }, 3000);
  }

  private startMeterLoop(): void {
    window.cancelAnimationFrame(this.meterRaf);
    // Speaking indicators need occasional samples, not one buffer per display refresh.
    let lastSample = -Infinity;
    const loop = (now: number) => {
      if (!this.joined) return;
      this.meterRaf = window.requestAnimationFrame(loop);
      if (document.hidden || now - lastSample < 80) return;
      lastSample = now;
      this.cb.onSpeakingChange('me', sampleLevel(this.localAnalyser) > 0.08 && Boolean(this.micTrack?.enabled));
      for (const m of this.members.values()) {
        this.cb.onSpeakingChange(m.peerId, sampleLevel(m.analyser) > 0.08);
      }
    };
    loop(performance.now());
  }

  leave(): void {
    this.stage.reset();
    this.stopAllSfx();
    try {
      this.sfxMicSource?.disconnect();
      this.sfxMicGain?.disconnect();
      this.sfxBusGain?.disconnect();
    } catch {}
    this.sfxMicSource = null;
    this.sfxMicGain = null;
    this.sfxBusGain = null;
    this.sfxDest = null;
    for (const id of this.peerGains.keys()) this.clearPeerGain(id);
    this.voiceFxEngine.dispose();
    this.customVideoTrack = null;
    this.voiceFx = 'off';
    this.generation++;
    this.micSeq++;
    this.camSeq++;
    this.shareSeq++;
    this.joined = false;
    this.joining = false;
    this.wsConnected = false;
    this.myPeerId = '';
    this.mySlot = 0;
    this.pressed = false;
    this.ptt = false;
    this.micOn = false;
    this.camOn = false;
    this.sharing = false;

    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.wsKeepaliveTimer !== null) {
      window.clearInterval(this.wsKeepaliveTimer);
      this.wsKeepaliveTimer = null;
    }
    if (this.watchdogTimer !== null) {
      window.clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    this.detachBackgroundRecovery();
    this.releaseWakeLock();
    this.rebuildEpochs.clear();
    this.roomTicket = '';
    setActiveRoomTicket('');
    window.cancelAnimationFrame(this.meterRaf);
    this.hasConnectedOnce = false;
    this.iceServers = [];
    this.nextIceRetry = 0;
    this.iceExpiresAtMs = null;
    this.iceRefreshPromise = null;
    this.iceQueue.clearAll();

    for (const timer of this.departures.values()) window.clearTimeout(timer);
    this.departures.clear();

    try {
      this.ws?.close();
    } catch {
      // Ignore
    }
    this.ws = null;

    for (const m of this.members.values()) {
      try {
        m.audioSource?.disconnect();
        m.dc?.close();
        m.pc?.close();
      } catch {
        // Ignore
      }
    }
    this.members.clear();

    for (const t of [
      this.rawMicTrack,
      this.micTrack,
      this.camTrack,
      this.displayTrack,
      this.silentAudioTrack,
      this.blankVideoTrack,
    ]) {
      t?.stop();
    }
    this.outStream?.getTracks().forEach((t) => t.stop());
    this.screenStream = null;
    this.rawMicTrack = this.micTrack = this.camTrack = this.displayTrack = this.silentAudioTrack = this.blankVideoTrack = this.outStream = null;

    try {
      this.localSource?.disconnect();
      this.osc?.stop();
      this.audioCtx?.close().catch(() => {});
    } catch {
      // Ignore
    }
    this.localSource = null;
    this.localAnalyser = null;
    this.osc = null;
    this.audioCtx = null;

    this.cb.onStatusChange('idle', 'Ready');
    this.cb.onPreviewUpdate();
    this.cb.onControlsSync();
  }
}

export function sampleLevel(analyser: AnalyserNode | null): number {
  if (!analyser) return 0;
  const data = new Uint8Array(analyser.fftSize);
  analyser.getByteTimeDomainData(data);
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    const v = (data[i] - 128) / 128;
    sum += v * v;
  }
  return Math.min(1, Math.sqrt(sum / data.length) * 5);
}

export function formatMediaError(error: unknown, kind = 'Microphone'): string {
  return formatMediaErrorAccurate(error, kind === 'Camera' ? 'Camera' : 'Microphone', null);
}
