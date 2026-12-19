import { RoomStage } from './room-stage';
import { buildSignalingWsUrl, fetchIceServers } from './api';
import type { ConnectionStatus, RoomMember, VideoQuality } from '../types';

export interface RtcCallbacks {
  onStatusChange(status: ConnectionStatus, detail: string): void;
  onMembersChange(): void;
  onRemoteStream(member: RoomMember, stream: MediaStream): void;
  onSpeakingChange(id: string, speaking: boolean): void;
  onDataPacket(member: RoomMember, packet: Record<string, unknown>): void;
  onWsPacket?(packet: Record<string, unknown>): void;
  onSystemMessage(text: string): void;
  onNotice(text: string): void;
  onPreviewUpdate(): void;
  onControlsSync(): void;
}

export type VoiceFxId = 'clean' | 'walkie' | 'deep' | 'echo' | 'chipmunk';

export class RoomRtcEngine {
  readonly stage = new RoomStage();
  voiceFx: VoiceFxId = 'clean';
  private peerGains = new Map<string, GainNode>();
  private rawMicTrack: MediaStreamTrack | null = null;
  private fxSource: MediaStreamAudioSourceNode | null = null;
  private fxDest: MediaStreamAudioDestinationNode | null = null;
  private fxCleanup: (() => void) | null = null;

  isWebAudioRouted(id: string): boolean {
    return this.peerGains.has(id);
  }

  setPeerMix(id: string, volume: number, localMuted = false): void {
    const member = this.members.get(id);
    const vol = Math.max(0, Math.min(1.5, Number.isFinite(volume) ? volume : 1));
    if (member) {
      member.volume = vol;
      member.localMuted = localMuted;
      if (this.audioCtx?.state === 'suspended') {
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
  private iceServers: RTCIceServer[] = [];

  private readonly cb: RtcCallbacks;

  constructor(cb: RtcCallbacks) {
    this.cb = cb;
  }

  private getAudioContext(): AudioContext {
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new AC();
    }
    if (this.audioCtx.state === 'suspended') {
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

  private constraints(kind: 'audio' | 'video'): MediaStreamConstraints {
    if (kind === 'audio') {
      return {
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(this.micDevice ? { deviceId: { exact: this.micDevice } } : {}),
        },
        video: false,
      };
    }
    const sizes: Record<VideoQuality, [number, number, number]> = {
      light: [320, 180, 12],
      balanced: [640, 360, 20],
      clear: [1280, 720, 24],
    };
    const [w, h, fps] = sizes[this.quality];
    return {
      audio: false,
      video: {
        width: { ideal: w },
        height: { ideal: h },
        frameRate: { ideal: fps, max: fps },
        ...(this.camDevice
          ? { deviceId: { exact: this.camDevice } }
          : { facingMode: { ideal: this.facing } }),
      },
    };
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
      let sender = m.pc.getSenders().find((s) => s.track?.kind === kind);
      if (!sender) {
        sender = m.pc
          .getTransceivers()
          .find((t) => t.receiver.track?.kind === kind)?.sender;
      }
      if (sender) {
        tasks.push(
          sender.replaceTrack(track).catch(() => {
            this.restartPeerIce(m);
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
    try {
      this.fxCleanup?.();
    } catch {}
    this.fxCleanup = null;
    try {
      this.fxSource?.disconnect();
    } catch {}
    this.fxSource = null;
    try {
      this.fxDest?.stream.getTracks().forEach((t) => {
        if (t !== this.rawMicTrack) t.stop();
      });
    } catch {}
    this.fxDest = null;
  }

  private buildProcessedMicTrack(mode: VoiceFxId, raw: MediaStreamTrack): MediaStreamTrack {
    this.teardownFxChain();
    if (mode === 'clean') return raw;

    const ctx = this.getAudioContext();
    const src = ctx.createMediaStreamSource(new MediaStream([raw]));
    const dest = ctx.createMediaStreamDestination();
    this.fxSource = src;
    this.fxDest = dest;
    const extras: AudioNode[] = [];
    const stops: Array<() => void> = [];

    if (mode === 'walkie') {
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 460;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1480;
      bp.Q.value = 1.45;
      const shaper = ctx.createWaveShaper();
      const curve = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        const x = (i * 2) / 256 - 1;
        curve[i] = ((3 + 16) * x * 20 * (Math.PI / 180)) / (Math.PI + 16 * Math.abs(x));
      }
      shaper.curve = curve;
      const comp = ctx.createDynamicsCompressor();
      const outGain = ctx.createGain();
      outGain.gain.value = 1.25;
      src.connect(hp);
      hp.connect(bp);
      bp.connect(shaper);
      shaper.connect(comp);
      comp.connect(outGain);
      outGain.connect(dest);
      extras.push(hp, bp, shaper, comp, outGain);
    } else if (mode === 'deep') {
      const low = ctx.createBiquadFilter();
      low.type = 'lowshelf';
      low.frequency.value = 180;
      low.gain.value = 10;
      const midCut = ctx.createBiquadFilter();
      midCut.type = 'peaking';
      midCut.frequency.value = 1100;
      midCut.gain.value = -3;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 3400;
      const comp = ctx.createDynamicsCompressor();
      const outGain = ctx.createGain();
      outGain.gain.value = 1.1;
      src.connect(low);
      low.connect(midCut);
      midCut.connect(lp);
      lp.connect(comp);
      comp.connect(outGain);
      outGain.connect(dest);
      extras.push(low, midCut, lp, comp, outGain);
    } else if (mode === 'echo') {
      const dry = ctx.createGain();
      dry.gain.value = 0.92;
      const delay = ctx.createDelay(0.6);
      delay.delayTime.value = 0.24;
      const fb = ctx.createGain();
      fb.gain.value = 0.36;
      const damp = ctx.createBiquadFilter();
      damp.type = 'lowpass';
      damp.frequency.value = 2100;
      const wet = ctx.createGain();
      wet.gain.value = 0.48;
      src.connect(dry);
      dry.connect(dest);
      src.connect(delay);
      delay.connect(damp);
      damp.connect(fb);
      fb.connect(delay);
      damp.connect(wet);
      wet.connect(dest);
      extras.push(dry, delay, fb, damp, wet);
    } else {
      // Chipmunk / Bright Pitch Vibe: dual modulated fractional-delay pitch grain + formant lift
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 220;
      const bright = ctx.createBiquadFilter();
      bright.type = 'peaking';
      bright.frequency.value = 2700;
      bright.Q.value = 1.1;
      bright.gain.value = 9;

      const d1 = ctx.createDelay(0.2);
      const d2 = ctx.createDelay(0.2);
      const g1 = ctx.createGain();
      const g2 = ctx.createGain();
      g1.gain.value = 0;
      g2.gain.value = 0;

      // Procedural dual sawtooth delay-time sweep (raises pitch ~+45%)
      const len = Math.floor(ctx.sampleRate * 0.08);
      const buf1 = ctx.createBuffer(1, len, ctx.sampleRate);
      const buf2 = ctx.createBuffer(1, len, ctx.sampleRate);
      const env1 = ctx.createBuffer(1, len, ctx.sampleRate);
      const env2 = ctx.createBuffer(1, len, ctx.sampleRate);
      const b1d = buf1.getChannelData(0);
      const b2d = buf2.getChannelData(0);
      const e1d = env1.getChannelData(0);
      const e2d = env2.getChannelData(0);
      for (let i = 0; i < len; i++) {
        const p1 = i / len;
        const p2 = (p1 + 0.5) % 1;
        b1d[i] = 0.042 * (1 - p1);
        b2d[i] = 0.042 * (1 - p2);
        e1d[i] = Math.sin(p1 * Math.PI);
        e2d[i] = Math.sin(p2 * Math.PI);
      }
      const makeLoop = (buf: AudioBuffer, target: AudioParam) => {
        const node = ctx.createBufferSource();
        node.buffer = buf;
        node.loop = true;
        node.connect(target);
        node.start();
        stops.push(() => {
          try { node.stop(); node.disconnect(); } catch {}
        });
      };
      makeLoop(buf1, d1.delayTime);
      makeLoop(buf2, d2.delayTime);
      makeLoop(env1, g1.gain);
      makeLoop(env2, g2.gain);

      src.connect(hp);
      hp.connect(d1);
      hp.connect(d2);
      d1.connect(g1);
      d2.connect(g2);
      g1.connect(bright);
      g2.connect(bright);
      bright.connect(dest);
      extras.push(hp, d1, d2, g1, g2, bright);
    }

    this.fxCleanup = () => {
      for (const s of stops) s();
      for (const n of extras) {
        try { n.disconnect(); } catch {}
      }
    };
    return dest.stream.getAudioTracks()[0];
  }

  async setVoiceFx(mode: VoiceFxId): Promise<void> {
    this.voiceFx = mode;
    if (!this.micOn || !this.rawMicTrack) return;
    if (mode !== 'clean') {
      const ctx = this.getAudioContext();
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
    }
    const nextTrack = this.buildProcessedMicTrack(mode, this.rawMicTrack);
    this.micTrack = nextTrack;
    const enabled = !this.ptt || this.pressed;
    this.rawMicTrack.enabled = enabled;
    this.micTrack.enabled = enabled;
    if (this.outStream) {
      await this.replaceTrack('audio', this.micTrack);
    }
    this.watchLocalMic();
    this.cb.onControlsSync();
    this.broadcastState();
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
        await this.replaceTrack('audio', this.silentAudioTrack);
      }
      old?.stop();
      oldRaw?.stop();
      this.watchLocalMic();
      this.cb.onControlsSync();
      this.broadcastState();
      return;
    }

    if (this.micTrack && !force) {
      this.micOn = true;
      this.gateMic();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia(this.constraints('audio'));
      if (gen !== this.generation || seq !== this.micSeq) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const oldRaw = this.rawMicTrack;
      const old = this.micTrack;
      const raw = stream.getAudioTracks()[0];
      this.rawMicTrack = raw;
      this.micTrack = this.buildProcessedMicTrack(this.voiceFx, raw);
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
        await this.replaceTrack('audio', this.micTrack);
      }
      if (old && old !== raw) old.stop();
      if (oldRaw && oldRaw !== raw) oldRaw.stop();
      this.watchLocalMic();
      this.cb.onControlsSync();
      this.broadcastState();
      this.cb.onNotice('');
    } catch (e) {
      if (seq !== this.micSeq || gen !== this.generation) return;
      this.cb.onNotice(formatMediaError(e, 'Microphone'));
      this.cb.onControlsSync();
    }
  }

  async setCamera(on: boolean, force = false, autoAdjust = false): Promise<void> {
    if (this.sharing) return;
    if (!autoAdjust && this.joined) {
      this.manualCamChoice = on;
    }
    const seq = ++this.camSeq;
    const gen = this.generation;

    if (!on) {
      this.camOn = false;
      const old = this.camTrack;
      this.camTrack = null;
      if (old) old.enabled = false;
      if (this.outStream && this.blankVideoTrack) {
        await this.replaceTrack('video', this.blankVideoTrack);
      }
      old?.stop();
      this.cb.onPreviewUpdate();
      this.cb.onControlsSync();
      this.broadcastState();
      return;
    }

    if (this.camTrack && !force) {
      this.camOn = true;
      this.camTrack.enabled = true;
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
      const stream = await navigator.mediaDevices.getUserMedia(this.constraints('video'));
      if (gen !== this.generation || seq !== this.camSeq) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const old = this.camTrack;
      this.camTrack = stream.getVideoTracks()[0];
      const fm = this.camTrack.getSettings().facingMode;
      if (fm === 'user' || fm === 'environment') this.facing = fm;
      this.camOn = true;
      this.camTrack.onended = () => {
        if (this.camTrack === stream.getVideoTracks()[0]) {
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
      if (this.outStream) {
        await this.replaceTrack('video', this.camTrack);
      }
      old?.stop();
      this.cb.onPreviewUpdate();
      this.cb.onControlsSync();
      this.broadcastState();
      this.cb.onNotice('');
    } catch (e) {
      if (seq !== this.camSeq || gen !== this.generation) return;
      this.cb.onNotice(formatMediaError(e, 'Camera'));
      this.cb.onControlsSync();
    }
  }

  async switchCamera(): Promise<void> {
    if (this.camBusy || this.sharing) return;
    this.camBusy = true;
    const gen = this.generation;
    const previous = this.facing;
    this.facing = previous === 'user' ? 'environment' : 'user';
    this.camDevice = '';
    this.cb.onControlsSync();
    try {
      await this.setCamera(true, true);
      if (gen === this.generation && !this.camTrack) {
        this.facing = previous;
        await this.setCamera(true);
      }
    } finally {
      this.camBusy = false;
      this.cb.onControlsSync();
    }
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
      this.displayTrack = capture.getVideoTracks()[0];
      this.restoreCam = this.camOn;
      this.sharing = true;
      if (this.camTrack) this.camTrack.enabled = false;
      this.displayTrack.onended = () => {
        if (this.sharing) void this.stopSharing();
      };
      await this.replaceTrack('video', this.displayTrack);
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
    this.sharing = false;
    this.camOn = Boolean(this.camTrack && this.restoreCam);
    if (this.camTrack) this.camTrack.enabled = this.camOn;
    if (this.outStream) {
      const next = this.camOn && this.camTrack ? this.camTrack : this.blankVideoTrack;
      if (next) await this.replaceTrack('video', next);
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
      cam: this.camOn || this.sharing,
      screen: this.sharing,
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
    if (this.joined) {
      this.broadcast(this.ownState());
    }
  }

  async connectRoom(code: string, name: string): Promise<void> {
    if (this.joined || this.joining) return;
    this.code = code;
    this.name = name;
    this.joining = true;
    this.manualCamChoice = false;
    this.reconnectAttempt = 0;
    const gen = ++this.generation;

    this.ensureBaseMedia();
    this.cb.onStatusChange('connecting', 'Connecting');
    this.iceServers = await fetchIceServers();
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
          this.startMeterLoop();
          this.startHeartbeat();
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

    const ws = new WebSocket(buildSignalingWsUrl(this.code, this.name));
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
        this.myPeerId = String(msg.peerId ?? '');
        this.mySlot = Number(msg.slot ?? 1);
        this.cb.onStatusChange('live', 'Live');
        this.cb.onNotice('');

        const peers = Array.isArray(msg.peers) ? msg.peers : [];
        for (const p of peers) {
          const peer = p as { peerId: string; slot: number; name: string };
          if (!peer.peerId || peer.peerId === this.myPeerId) continue;
          const member = this.ensureMember(peer.peerId, peer.slot, peer.name);
          this.ensurePeerConnection(member, true);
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
        if (msg.chessState && typeof msg.chessState === 'object') {
          this.cb.onWsPacket?.({ type: 'chess', state: msg.chessState, serverNow: Date.now() });
        }
        if (msg.impostorView && typeof msg.impostorView === 'object') {
          this.cb.onWsPacket?.({ type: 'activity:impostor-state', state: msg.impostorView });
        }
        if (msg.drawGuessView && typeof msg.drawGuessView === 'object') {
          this.cb.onWsPacket?.({ type: 'activity:drawguess-state', state: msg.drawGuessView });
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
        onFirstWelcome?.();
        return;
      }

      if (
        /^(blueprint|sprint|activity|dj|scoreboard):/.test(String(msg.type)) ||
        msg.type === 'deutsch' ||
        msg.type === 'thermal' ||
        msg.type === 'chess' ||
        msg.type === 'room-chat' ||
        msg.type === 'room-chat-ack' ||
        msg.type === 'watch' ||
        msg.type === 'radio:sync'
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
      if (gen === this.generation && this.joined) {
        this.openSignalingSocket(gen);
      }
    }, delayMs);
  }

  onOnline(): void {
    if (!this.joined) return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempt = 0;
    if (!this.wsConnected) {
      this.openSignalingSocket(this.generation);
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
      this.ws.send(JSON.stringify({ type: 'signal', to, payload }));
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
        analyser: null,
        audioSource: null,
        makingOffer: false,
        ignoreOffer: false,
        isSettingRemoteAnswerPending: false,
        lastIceRestartAt: 0,
        lastDataRate: [],
        pendingCandidates: [],
      };
      this.members.set(peerId, m);
    }
    return m;
  }

  private ensurePeerConnection(m: RoomMember, createOfferer: boolean): void {
    if (m.pc && m.pc.signalingState !== 'closed') return;
    const gen = this.generation;
    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceTransportPolicy: this.relayOnly ? 'relay' : 'all',
    });
    m.pc = pc;

    if (this.outStream) {
      for (const track of this.outStream.getTracks()) {
        pc.addTrack(track, this.outStream);
      }
    }

    const polite = this.myPeerId < m.peerId;

    pc.onnegotiationneeded = async () => {
      if (gen !== this.generation || m.pc !== pc) return;
      if (!createOfferer && !pc.currentRemoteDescription) return;
      if (m.makingOffer || pc.signalingState !== 'stable') return;
      try {
        m.makingOffer = true;
        await pc.setLocalDescription();
        if (pc.localDescription) {
          this.sendSignal(m.peerId, { description: pc.localDescription });
        }
      } catch {
        // Ignore transient negotiation race
      } finally {
        m.makingOffer = false;
      }
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        this.sendSignal(m.peerId, { candidate });
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (gen !== this.generation || m.pc !== pc) return;
      if (pc.iceConnectionState === 'failed') {
        this.restartPeerIce(m);
      }
    };

    pc.onconnectionstatechange = () => {
      if (gen !== this.generation || m.pc !== pc) return;
      if (pc.connectionState === 'connected') {
        m.ready = true;
      } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
        m.ready = false;
        this.restartPeerIce(m);
      }
      this.cb.onMembersChange();
    };

    pc.ontrack = (ev) => {
      if (gen !== this.generation || m.pc !== pc) return;
      let stream = ev.streams[0];
      if (!stream) {
        stream = m.stream ?? new MediaStream();
        if (!stream.getTracks().some((t) => t.id === ev.track.id)) {
          stream.addTrack(ev.track);
        }
      }
      m.stream = stream;
      m.ready = true;
      if (ev.track.kind === 'audio' || stream.getAudioTracks().length > 0) {
        try {
          m.audioSource?.disconnect();
          const ctx = this.getAudioContext();
          m.audioSource = ctx.createMediaStreamSource(stream);
          m.analyser = ctx.createAnalyser();
          m.analyser.fftSize = 256;
          m.audioSource.connect(m.analyser);
        } catch {
          // Ignore
        }
      }
      this.routePeerAudio(m);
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
    dc.onmessage = (ev) => {
      if (
        gen !== this.generation ||
        m.dc !== dc ||
        typeof ev.data !== 'string' ||
        ev.data.length > 750_000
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
      if (d.t === 'state') {
        if (typeof d.name === 'string') m.name = d.name.slice(0, 24) || 'Friend';
        m.mic = d.mic === true;
        m.cam = d.cam === true;
        m.screen = d.screen === true;
        this.cb.onMembersChange();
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

  private async handleSignal(m: RoomMember, payload: Record<string, unknown>): Promise<void> {
    if (!m.pc) {
      this.ensurePeerConnection(m, false);
    }
    const pc = m.pc;
    if (!pc) return;
    const polite = this.myPeerId < m.peerId;

    try {
      const description = payload.description as RTCSessionDescriptionInit | undefined;
      if (description) {
        const readyForOffer =
          !m.makingOffer &&
          (pc.signalingState === 'stable' || m.isSettingRemoteAnswerPending);
        const offerCollision = description.type === 'offer' && !readyForOffer;
        m.ignoreOffer = !polite && offerCollision;
        if (m.ignoreOffer) return;

        m.ignoreOffer = false;
        m.isSettingRemoteAnswerPending = description.type === 'answer';
        await pc.setRemoteDescription(description);
        m.isSettingRemoteAnswerPending = false;

        if (m.pendingCandidates?.length) {
          const queued = m.pendingCandidates.splice(0);
          for (const cand of queued) {
            await pc.addIceCandidate(cand).catch(() => {});
          }
        }

        if (description.type === 'offer') {
          await pc.setLocalDescription();
          if (pc.localDescription) {
            this.sendSignal(m.peerId, { description: pc.localDescription });
          }
        }
      } else if (payload.candidate) {
        const cand = payload.candidate as RTCIceCandidateInit;
        if (!pc.remoteDescription) {
          m.pendingCandidates = m.pendingCandidates ?? [];
          m.pendingCandidates.push(cand);
          return;
        }
        try {
          await pc.addIceCandidate(cand);
        } catch (err) {
          if (!m.ignoreOffer) throw err;
        }
      }
    } catch {
      // Recover gently via next reconcile/ICE restart
    }
  }

  private restartPeerIce(m: RoomMember): void {
    const now = Date.now();
    if (!m.pc || now - m.lastIceRestartAt < 5000) return;
    m.lastIceRestartAt = now;
    try {
      m.pc.restartIce();
    } catch {
      // Ignore
    }
  }

  reconnectAllPeers(): void {
    if (!this.joined) return;
    for (const m of this.members.values()) {
      m.lastIceRestartAt = 0;
      this.restartPeerIce(m);
    }
  }

  private removeMember(peerId: string): void {
    const m = this.members.get(peerId);
    if (!m) return;
    this.clearPeerGain(peerId);
    this.members.delete(peerId);
    try {
      m.audioSource?.disconnect();
      m.dc?.close();
      m.pc?.close();
    } catch {
      // Ignore
    }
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
    this.applyMeshScaling();
    this.cb.onMembersChange();
  }

  private startHeartbeat(): void {
    if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
    this.pingTimer = window.setInterval(async () => {
      if (!this.joined) return;
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'ping' }));
      }
      const now = Date.now();
      let poor = false;
      for (const m of this.members.values()) {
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
      }

      if (this.autoQuality && this.camOn && !this.sharing && !this.adaptationBusy) {
        this.poorSamples = poor ? this.poorSamples + 1 : 0;
        if ((this.members.size >= 3 || this.poorSamples >= 3) && this.quality !== 'light') {
          this.adaptationBusy = true;
          this.quality = this.quality === 'clear' ? 'balanced' : 'light';
          void this.setCamera(true, true, true).finally(() => {
            this.adaptationBusy = false;
            this.cb.onControlsSync();
          });
        }
      }
      this.cb.onMembersChange();
    }, 3000);
  }

  private startMeterLoop(): void {
    window.cancelAnimationFrame(this.meterRaf);
    const loop = () => {
      if (!this.joined) return;
      this.cb.onSpeakingChange('me', sampleLevel(this.localAnalyser) > 0.08 && Boolean(this.micTrack?.enabled));
      for (const m of this.members.values()) {
        this.cb.onSpeakingChange(m.peerId, sampleLevel(m.analyser) > 0.08);
      }
      this.meterRaf = window.requestAnimationFrame(loop);
    };
    loop();
  }

  leave(): void {
    this.stage.reset();
    for (const id of this.peerGains.keys()) this.clearPeerGain(id);
    this.teardownFxChain();
    this.voiceFx = 'clean';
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
    window.cancelAnimationFrame(this.meterRaf);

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
  const err = error as { name?: string; message?: string } | undefined;
  const n = err?.name;
  if (n === 'NotAllowedError' || n === 'SecurityError') {
    return `${kind} permission was denied. Allow access in browser settings and try again.`;
  }
  if (n === 'NotFoundError' || n === 'OverconstrainedError') {
    return `${kind} not found. Select System default or plug in a device.`;
  }
  if (n === 'NotReadableError') {
    return `${kind} is busy in another app. Close it and retry.`;
  }
  return `${kind} could not start. ${err?.message ?? ''}`.trim();
}
