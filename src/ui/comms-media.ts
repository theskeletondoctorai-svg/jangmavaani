import { buildMediaUrl } from '../net/comms-api';

const MAX_VOICE_MS = 30_000;
const MAX_VOICE_BYTES = 250 * 1024;

export interface ActiveVoiceRecording {
  stop: () => Promise<File | null>;
  cancel: () => void;
}

export function pickVoiceMime(): string {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  if (typeof MediaRecorder === 'undefined') return '';
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c)) return c;
  }
  return '';
}

export async function startVoiceRecording(
  onTick?: (elapsedSec: number) => void,
  onAutoStop?: (file: File | null) => void
): Promise<ActiveVoiceRecording> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    throw new Error('Voice recording is not supported on this browser.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const preferredMime = pickVoiceMime();
  const options: MediaRecorderOptions = preferredMime
    ? { mimeType: preferredMime, audioBitsPerSecond: 24_000 }
    : { audioBitsPerSecond: 24_000 };

  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, options);
  } catch {
    recorder = new MediaRecorder(stream);
  }

  const chunks: Blob[] = [];
  let stopped = false;
  let canceled = false;
  const startedAt = Date.now();

  const stopTracks = () => {
    for (const track of stream.getTracks()) track.stop();
  };

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const finishPromise = new Promise<File | null>((resolve) => {
    recorder.onstop = () => {
      window.clearInterval(timer);
      stopTracks();
      if (canceled || chunks.length === 0) {
        resolve(null);
        return;
      }
      const rawMime = (recorder.mimeType || preferredMime || 'audio/webm').split(';')[0];
      const ext = rawMime.includes('ogg') ? 'ogg' : rawMime.includes('mp4') ? 'mp4' : 'webm';
      const blob = new Blob(chunks, { type: rawMime });
      if (blob.size > MAX_VOICE_BYTES) {
        resolve(null);
        return;
      }
      resolve(new File([blob], `voice.${ext}`, { type: rawMime }));
    };
  });

  const timer = window.setInterval(() => {
    const elapsed = Date.now() - startedAt;
    onTick?.(Math.min(30, Math.floor(elapsed / 1000)));
    if (elapsed >= MAX_VOICE_MS && !stopped) {
      stopped = true;
      try {
        recorder.stop();
      } catch {}
      void finishPromise.then((file) => onAutoStop?.(file));
    }
  }, 250);

  recorder.start(250);

  return {
    stop: async () => {
      if (!stopped) {
        stopped = true;
        try {
          recorder.stop();
        } catch {}
      }
      return finishPromise;
    },
    cancel: () => {
      canceled = true;
      if (!stopped) {
        stopped = true;
        try {
          recorder.stop();
        } catch {}
      } else {
        stopTracks();
      }
      window.clearInterval(timer);
    },
  };
}

export function buildAvatarNode(
  displayName: string,
  avatarKey?: string | null,
  sizeClass = ''
): HTMLElement {
  const wrap = document.createElement('span');
  wrap.className = `comms-avatar ${sizeClass}`.trim();
  if (avatarKey) {
    const img = document.createElement('img');
    img.src = buildMediaUrl(avatarKey);
    img.alt = displayName;
    img.loading = 'lazy';
    wrap.appendChild(img);
  } else {
    const initial = (displayName.trim()[0] || '?').toUpperCase();
    wrap.textContent = initial;
  }
  return wrap;
}

export function buildVoicePlayer(mediaKey: string): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'comms-voice-player';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'comms-voice-btn';
  btn.setAttribute('aria-label', 'Play voice note');
  btn.textContent = '▶';

  const track = document.createElement('div');
  track.className = 'comms-voice-track';
  const fill = document.createElement('i');
  track.appendChild(fill);

  const timeEl = document.createElement('span');
  timeEl.className = 'comms-voice-time mono';
  timeEl.textContent = 'Voice';

  let audio: HTMLAudioElement | null = null;
  let objectUrl: string | null = null;

  const fmt = (sec: number) => {
    if (!Number.isFinite(sec) || sec <= 0) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  btn.addEventListener('click', async () => {
    try {
      if (!audio) {
        btn.textContent = '…';
        const res = await fetch(buildMediaUrl(mediaKey), { credentials: 'same-origin' });
        if (!res.ok) throw new Error('Audio unavailable');
        const blob = await res.blob();
        objectUrl = URL.createObjectURL(blob);
        audio = new Audio(objectUrl);
        audio.addEventListener('loadedmetadata', () => {
          timeEl.textContent = fmt(audio!.duration);
        });
        audio.addEventListener('timeupdate', () => {
          if (audio!.duration > 0) {
            fill.style.width = `${Math.min(100, (audio!.currentTime / audio!.duration) * 100)}%`;
            timeEl.textContent = fmt(audio!.currentTime);
          }
        });
        audio.addEventListener('ended', () => {
          btn.textContent = '▶';
          fill.style.width = '0%';
          timeEl.textContent = fmt(audio!.duration);
        });
      }
      if (audio.paused) {
        await audio.play();
        btn.textContent = '❚❚';
        btn.setAttribute('aria-label', 'Pause voice note');
      } else {
        audio.pause();
        btn.textContent = '▶';
        btn.setAttribute('aria-label', 'Play voice note');
      }
    } catch {
      btn.textContent = '!';
      timeEl.textContent = 'Err';
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    }
  });

  wrap.append(btn, track, timeEl);
  return wrap;
}
