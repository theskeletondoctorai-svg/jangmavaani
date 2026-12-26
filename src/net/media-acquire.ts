import type { FacingMode } from './webrtc-helpers';

export interface MediaDevicesLike {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
}

export interface CameraAcquireOptions {
  preferredDeviceId: string;
  idealWidth: number;
  idealHeight: number;
  idealFps: number;
  facing: FacingMode;
  isMobileHint: boolean;
  onResetDevice?: () => void;
  mediaDevices: MediaDevicesLike;
}

export interface MicAcquireOptions {
  preferredDeviceId: string;
  onResetDevice?: () => void;
  mediaDevices: MediaDevicesLike;
}

export interface AcquireResult {
  stream: MediaStream;
  resetToDefault: boolean;
  deviceCount: number | null;
}

const HARD_FAIL_NAMES = new Set(['NotAllowedError', 'SecurityError', 'NotReadableError']);
const RECOVERABLE_NAMES = new Set(['NotFoundError', 'OverconstrainedError', 'AbortError']);

function errName(err: unknown): string {
  return (err as { name?: string } | undefined)?.name ?? '';
}

export function isLikelyMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) {
    return window.innerWidth < 1024;
  }
  return false;
}

export function concreteDeviceId(id?: string): string {
  const value = id?.trim() ?? '';
  return value === 'default' || value === 'communications' ? '' : value;
}

// Permission prompts must never depend on device enumeration. A browser can silently
// substitute another camera for a stale ideal device, so check the track after grant.
function acquired(stream: MediaStream, requested: string, reset: boolean, notify?: () => void): AcquireResult {
  const actual = concreteDeviceId(stream.getTracks()[0]?.getSettings?.().deviceId);
  if (!reset && requested && actual && actual !== requested) {
    reset = true;
    notify?.();
  }
  return { stream, resetToDefault: reset, deviceCount: null };
}

export async function inputCount(kind: MediaDeviceKind, media?: MediaDevicesLike): Promise<number | null> {
  if (!media?.enumerateDevices) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      media.enumerateDevices().then(list => list.filter(d => d.kind === kind).length),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 400); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function acquireResilientCameraStream(opts: CameraAcquireOptions): Promise<AcquireResult> {
  const { mediaDevices, idealWidth, idealHeight, idealFps, facing, isMobileHint, onResetDevice } = opts;
  const activeId = concreteDeviceId(opts.preferredDeviceId);
  let resetToDefault = false;

  // Step 1: preferred deviceId (never exact!) or facingMode ONLY on mobile/multi-cam
  const step1Video: MediaTrackConstraints = {
    width: { ideal: idealWidth },
    height: { ideal: idealHeight },
    frameRate: { ideal: idealFps, max: idealFps },
    ...(activeId
      ? { deviceId: { ideal: activeId } }
      : isMobileHint
        ? { facingMode: { ideal: facing } }
        : {}),
  };

  let lastError: unknown;
  try {
    const stream = await mediaDevices.getUserMedia({ audio: false, video: step1Video });
    return acquired(stream, activeId, resetToDefault, onResetDevice);
  } catch (err) {
    lastError = err;
    const name = errName(err);
    if (HARD_FAIL_NAMES.has(name)) throw err;
    if (RECOVERABLE_NAMES.has(name) && activeId) {
      resetToDefault = true;
      onResetDevice?.();
    }
  }

  // Step 2: System default 640x360 ideal (zero deviceId, zero facingMode)
  try {
    const stream = await mediaDevices.getUserMedia({
      audio: false,
      video: { width: { ideal: 640 }, height: { ideal: 360 } },
    });
    return acquired(stream, activeId, resetToDefault, onResetDevice);
  } catch (err) {
    lastError = err;
    const name = errName(err);
    if (HARD_FAIL_NAMES.has(name)) throw err;
  }

  // Step 3: bare { video: true } fallback
  if (RECOVERABLE_NAMES.has(errName(lastError))) {
    const stream = await mediaDevices.getUserMedia({ audio: false, video: true });
    return acquired(stream, activeId, resetToDefault, onResetDevice);
  }

  throw lastError;
}

export async function acquireResilientMicStream(opts: MicAcquireOptions): Promise<AcquireResult> {
  const { mediaDevices, onResetDevice } = opts;
  const activeId = concreteDeviceId(opts.preferredDeviceId);
  let resetToDefault = false;

  const step1Audio: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    ...(activeId ? { deviceId: { ideal: activeId } } : {}),
  };

  try {
    const stream = await mediaDevices.getUserMedia({ audio: step1Audio, video: false });
    return acquired(stream, activeId, resetToDefault, onResetDevice);
  } catch (err) {
    const name = errName(err);
    if (HARD_FAIL_NAMES.has(name)) throw err;
    if (RECOVERABLE_NAMES.has(name)) {
      if (activeId) {
        resetToDefault = true;
        onResetDevice?.();
      }
      const stream = await mediaDevices.getUserMedia({ audio: true, video: false });
      return acquired(stream, activeId, resetToDefault, onResetDevice);
    }
    throw err;
  }
}

export function formatMediaErrorAccurate(
  error: unknown,
  kind: 'Camera' | 'Microphone' = 'Microphone',
  deviceCount: number | null = null
): string {
  const err = error as { name?: string; message?: string } | undefined;
  const n = err?.name ?? '';
  if (n === 'NotAllowedError' || n === 'SecurityError') {
    return `${kind} permission blocked — allow access in your browser/OS settings.`;
  }
  if (n === 'NotReadableError') {
    return `${kind} is in use by another app or tab.`;
  }
  if (n === 'NotFoundError' || n === 'OverconstrainedError') {
    if (deviceCount === 0) {
      return kind === 'Camera'
        ? 'No camera detected — connect a webcam or Continuity Camera and retry.'
        : 'No microphone detected — connect a mic and retry.';
    }
    return `${kind} could not start with the selected device. Reset to System default or check OS settings.`;
  }
  if (n === 'AbortError') {
    return `${kind} startup was interrupted. Please try again.`;
  }
  return `${kind} could not start. ${err?.message ?? ''}`.trim();
}
