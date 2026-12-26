export type FacingMode = 'user' | 'environment';

export interface OfferCollisionState {
  polite: boolean;
  makingOffer: boolean;
  signalingState: RTCSignalingState | string;
  isSettingRemoteAnswerPending: boolean;
}

export interface WatchdogSnapshot {
  connectionState: string;
  iceConnectionState: string;
  connectingSince: number;
  failedSince: number;
  iceRestartAttempts: number;
  lastRecoveryAt: number;
  now: number;
}

export const CONNECTING_WATCHDOG_MS = 8_000;
export const FAILED_WATCHDOG_MS = 4_000;
export const RECOVERY_COOLDOWN_MS = 4_000;

/**
 * Deterministic W3C Perfect Negotiation role assignment.
 * Exactly one peer in any pair is polite (true) and the other is impolite (false).
 */
export function isPolitePeer(myPeerId: string, remotePeerId: string): boolean {
  // Peer IDs are ASCII. Locale-sensitive ordering can disagree across browsers.
  return myPeerId < remotePeerId;
}

/**
 * Evaluates offer glare per the W3C Perfect Negotiation pattern.
 */
export function evaluateOfferCollision(
  descriptionType: RTCSdpType | string,
  state: OfferCollisionState
): { offerCollision: boolean; ignoreOffer: boolean } {
  const readyForOffer =
    !state.makingOffer &&
    (state.signalingState === 'stable' || state.isSettingRemoteAnswerPending);
  const offerCollision = descriptionType === 'offer' && !readyForOffer;
  const ignoreOffer = !state.polite && offerCollision;
  return { offerCollision, ignoreOffer };
}

/**
 * Per-peer ICE candidate buffer so candidates arriving before remoteDescription
 * are never dropped during signaling races or renegotiations.
 */
export class IceCandidateQueue<T = RTCIceCandidateInit> {
  private readonly queues = new Map<string, T[]>();

  enqueue(peerId: string, candidate: T, maxPerPeer = 128): void {
    let q = this.queues.get(peerId);
    if (!q) {
      q = [];
      this.queues.set(peerId, q);
    }
    if (q.length >= maxPerPeer) q.shift();
    q.push(candidate);
  }

  size(peerId: string): number {
    return this.queues.get(peerId)?.length ?? 0;
  }

  clear(peerId: string): void {
    this.queues.delete(peerId);
  }

  clearAll(): void {
    this.queues.clear();
  }

  async flush(peerId: string, addCandidate: (candidate: T) => Promise<void>): Promise<number> {
    const q = this.queues.get(peerId);
    if (!q || q.length === 0) return 0;
    const batch = q.splice(0);
    let applied = 0;
    for (const candidate of batch) {
      try {
        await addCandidate(candidate);
        applied++;
      } catch {
        // Ignore stale candidate belonging to a superseded generation/offer
      }
    }
    if (q.length === 0) this.queues.delete(peerId);
    return applied;
  }
}

export function nextFacingMode(current: FacingMode): FacingMode {
  return current === 'user' ? 'environment' : 'user';
}

/**
 * Mirror local video preview horizontally ONLY for front-facing camera when not screen sharing.
 */
export function shouldMirrorLocalVideo(
  facing: FacingMode,
  sharing: boolean,
  mirrorSetting = true
): boolean {
  return Boolean(mirrorSetting && !sharing && facing === 'user');
}

/**
 * Pure per-peer auto-recovery decision engine:
 * - checking/connecting > 8s OR disconnected/failed > 4s triggers ice-restart once.
 * - If still stuck after 1 ICE restart retry, rebuild ONLY that peer's RTCPeerConnection.
 */
export function getWatchdogAction(s: WatchdogSnapshot): 'none' | 'ice-restart' | 'rebuild' {
  if (s.connectionState === 'connected' || s.iceConnectionState === 'connected' || s.iceConnectionState === 'completed') {
    return 'none';
  }
  if (s.now - s.lastRecoveryAt < RECOVERY_COOLDOWN_MS) {
    return 'none';
  }
  const failedTooLong = s.failedSince > 0 && s.now - s.failedSince >= FAILED_WATCHDOG_MS;
  const connectingTooLong = s.connectingSince > 0 && s.now - s.connectingSince >= CONNECTING_WATCHDOG_MS;
  if (!failedTooLong && !connectingTooLong) {
    return 'none';
  }
  return s.iceRestartAttempts === 0 ? 'ice-restart' : 'rebuild';
}
