export interface CameraCue {
  id: 'hero' | 'closeup' | 'apart' | 'around' | 'rebuild';
  at: number; // Scroll progress 0..1
  shot: {
    frame: number; // Physical target frame size in mm
    polar: number; // Polar angle in degrees from vertical
    azimuth: number; // Horizontal orbit angle in degrees
    offsetX: number; // Screen-space horizontal shift (desktop)
    offsetY: number;
    timeScale: number;
    explode: number; // 0..1
  };
}

export const CUES: CameraCue[] = [
  {
    id: 'hero',
    at: 0.0,
    shot: {
      frame: 52,
      polar: 58,
      azimuth: -24,
      offsetX: 0.16,
      offsetY: 0.02,
      timeScale: 1,
      explode: 0,
    },
  },
  {
    id: 'closeup',
    at: 0.25,
    shot: {
      frame: 22,
      polar: 38,
      azimuth: 18,
      offsetX: -0.14,
      offsetY: 0,
      timeScale: 1 / 12,
      explode: 0.15,
    },
  },
  {
    id: 'apart',
    at: 0.52,
    shot: {
      frame: 88,
      polar: 66,
      azimuth: -30,
      offsetX: 0,
      offsetY: 0.04,
      timeScale: 0.35,
      explode: 1,
    },
  },
  {
    id: 'around',
    at: 0.77,
    shot: {
      frame: 62,
      polar: 48,
      azimuth: 145,
      offsetX: 0.14,
      offsetY: 0.02,
      timeScale: 0.85,
      explode: 0.45,
    },
  },
  {
    id: 'rebuild',
    at: 1.0,
    shot: {
      frame: 50,
      polar: 52,
      azimuth: 360 - 20,
      offsetX: 0,
      offsetY: -0.02,
      timeScale: 1.15,
      explode: 0,
    },
  },
];

export interface InterpolatedShot {
  frame: number;
  polar: number;
  azimuth: number;
  offsetX: number;
  offsetY: number;
  timeScale: number;
  explode: number;
  activeCueId: CameraCue['id'];
}

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

export function sampleCues(progress: number): InterpolatedShot {
  const p = Math.max(0, Math.min(1, progress));
  let a = CUES[0];
  let b = CUES[CUES.length - 1];

  for (let i = 0; i < CUES.length - 1; i++) {
    if (p >= CUES[i].at && p <= CUES[i + 1].at) {
      a = CUES[i];
      b = CUES[i + 1];
      break;
    }
  }

  const span = b.at - a.at || 1;
  const t = smoothstep01((p - a.at) / span);
  const lerp = (x: number, y: number) => x + (y - x) * t;

  let activeCueId: CameraCue['id'] = a.id;
  let bestDist = Math.abs(p - a.at);
  for (const cue of CUES) {
    const d = Math.abs(p - cue.at);
    if (d < bestDist) {
      bestDist = d;
      activeCueId = cue.id;
    }
  }

  return {
    frame: lerp(a.shot.frame, b.shot.frame),
    polar: lerp(a.shot.polar, b.shot.polar),
    azimuth: lerp(a.shot.azimuth, b.shot.azimuth),
    offsetX: lerp(a.shot.offsetX, b.shot.offsetX),
    offsetY: lerp(a.shot.offsetY, b.shot.offsetY),
    timeScale: lerp(a.shot.timeScale, b.shot.timeScale),
    explode: lerp(a.shot.explode, b.shot.explode),
    activeCueId,
  };
}

export function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}
