export type CameraFilterId =
  | 'off'
  | 'noir-bw'
  | 'thermal'
  | 'vhs-90s'
  | 'dispo-film'
  | 'night-vision'
  | 'fisheye'
  | 'comic-ink'
  | 'cyber-glitch'
  | 'mirror-twin'
  | 'pixel-8bit'
  | 'arctic-frost';

export interface CameraFilterSpec {
  id: CameraFilterId;
  label: string;
  shortLabel: string;
  desc: string;
  shaderMode: number;
  isBlackAndWhite: boolean;
  overlay: 'none' | 'vhs' | 'night-vision' | 'arctic-frost';
  wallStockTag: string;
}

/**
 * `off` (zero-shader passthrough) + 11 live GPU filters (incl. Holiday Arctic Frost).
 * Strictly ONE black-and-white filter (`noir-bw`).
 */
export const CAMERA_FILTERS: ReadonlyArray<CameraFilterSpec> = [
  {
    id: 'off',
    label: 'Original',
    shortLabel: 'Original',
    desc: 'Direct zero-shader passthrough',
    shaderMode: 0,
    isBlackAndWhite: false,
    overlay: 'none',
    wallStockTag: 'ORIGINAL',
  },
  {
    id: 'noir-bw',
    label: 'Noir B&W',
    shortLabel: 'Noir B&W',
    desc: 'High-contrast mono + fine grain',
    shaderMode: 1,
    isBlackAndWhite: true,
    overlay: 'none',
    wallStockTag: 'SILVER-HALIDE',
  },
  {
    id: 'thermal',
    label: 'Thermal FLIR',
    shortLabel: 'Thermal',
    desc: 'Smooth ironbow heat-map LUT',
    shaderMode: 2,
    isBlackAndWhite: false,
    overlay: 'none',
    wallStockTag: 'THERMAL',
  },
  {
    id: 'vhs-90s',
    label: '90s VHS',
    shortLabel: 'VHS 90s',
    desc: 'Scanlines, chroma bleed & wobble',
    shaderMode: 3,
    isBlackAndWhite: false,
    overlay: 'vhs',
    wallStockTag: 'VHS-90S',
  },
  {
    id: 'dispo-film',
    label: 'Dispo Film',
    shortLabel: 'Dispo',
    desc: 'Warm Kodak tint & light leak',
    shaderMode: 4,
    isBlackAndWhite: false,
    overlay: 'none',
    wallStockTag: 'DISPO-FILM',
  },
  {
    id: 'night-vision',
    label: 'Night Vision',
    shortLabel: 'Night Vis',
    desc: 'Phosphor green gain & CCTV vignette',
    shaderMode: 5,
    isBlackAndWhite: false,
    overlay: 'night-vision',
    wallStockTag: 'NIGHT-VISION',
  },
  {
    id: 'fisheye',
    label: 'Fisheye Warp',
    shortLabel: 'Fisheye',
    desc: 'Radial barrel funhouse lens',
    shaderMode: 6,
    isBlackAndWhite: false,
    overlay: 'none',
    wallStockTag: 'FISHEYE',
  },
  {
    id: 'comic-ink',
    label: 'Comic Ink',
    shortLabel: 'Comic',
    desc: 'Sobel ink outlines + cel shade',
    shaderMode: 7,
    isBlackAndWhite: false,
    overlay: 'none',
    wallStockTag: 'COMIC-INK',
  },
  {
    id: 'cyber-glitch',
    label: 'Cyber Glitch',
    shortLabel: 'Glitch',
    desc: 'RGB split & scanline slices',
    shaderMode: 8,
    isBlackAndWhite: false,
    overlay: 'none',
    wallStockTag: 'CYBER-GLITCH',
  },
  {
    id: 'mirror-twin',
    label: 'Mirror Twin',
    shortLabel: 'Mirror',
    desc: 'Live left-right symmetry split',
    shaderMode: 9,
    isBlackAndWhite: false,
    overlay: 'none',
    wallStockTag: 'MIRROR-TWIN',
  },
  {
    id: 'pixel-8bit',
    label: '8-Bit Pixel',
    shortLabel: '8-Bit',
    desc: 'Retro mosaic & quantized color',
    shaderMode: 10,
    isBlackAndWhite: false,
    overlay: 'none',
    wallStockTag: 'PIXEL-8BIT',
  },
  {
    id: 'arctic-frost',
    label: 'Arctic Frost',
    shortLabel: 'Frost',
    desc: 'Subtle ice vignette & drifting snow',
    shaderMode: 11,
    isBlackAndWhite: false,
    overlay: 'arctic-frost',
    wallStockTag: 'ARCTIC-FROST',
  },
];

export const CAMERA_FILTER_MAP: ReadonlyMap<CameraFilterId, CameraFilterSpec> = new Map(
  CAMERA_FILTERS.map((f) => [f.id, f])
);

export function getFilterSpec(id: CameraFilterId): CameraFilterSpec {
  return CAMERA_FILTER_MAP.get(id) ?? CAMERA_FILTERS[0];
}

export function shouldMirrorCamera(facing: 'user' | 'environment', isStaticImage = false): boolean {
  if (isStaticImage) return false;
  return facing === 'user';
}

export function computeTargetDimensions(
  srcW: number,
  srcH: number,
  maxLongEdge = 1280,
  maxShortEdge = 720,
  dpr = 1
): { width: number; height: number } {
  const safeDpr = Math.max(1, Math.min(1.5, Number.isFinite(dpr) ? dpr : 1));
  const w = Math.max(16, Math.round(srcW || 640));
  const h = Math.max(16, Math.round(srcH || 480));
  const scale =
    w >= h
      ? Math.min(1, maxLongEdge / w, maxShortEdge / h)
      : Math.min(1, maxShortEdge / w, maxLongEdge / h);
  // Keep even pixel dimensions for WebRTC encoders / hardware decoders
  const outW = Math.max(2, Math.round((w * scale * Math.min(1, safeDpr)) / 2) * 2);
  const outH = Math.max(2, Math.round((h * scale * Math.min(1, safeDpr)) / 2) * 2);
  return { width: outW, height: outH };
}

export interface DisposableFilterHandles {
  gl?: {
    deleteTexture(tex: unknown): void;
    deleteBuffer(buf: unknown): void;
    deleteProgram(prog: unknown): void;
    deleteShader(shader: unknown): void;
    getExtension?(name: string): { loseContext?: () => void } | null;
  } | null;
  texture?: unknown;
  buffer?: unknown;
  program?: unknown;
  shaders?: unknown[];
  cancelFrame?: () => void;
  removeListeners?: () => void;
  stopTracks?: () => void;
  loseContext?: boolean;
}

export function releaseFilterHandles(handles: DisposableFilterHandles): void {
  try {
    handles.cancelFrame?.();
  } catch {}
  try {
    handles.removeListeners?.();
  } catch {}
  try {
    handles.stopTracks?.();
  } catch {}
  const gl = handles.gl;
  if (gl) {
    try {
      if (handles.texture) gl.deleteTexture(handles.texture);
    } catch {}
    try {
      if (handles.buffer) gl.deleteBuffer(handles.buffer);
    } catch {}
    try {
      if (handles.program) gl.deleteProgram(handles.program);
    } catch {}
    if (handles.shaders) {
      for (const s of handles.shaders) {
        try {
          if (s) gl.deleteShader(s);
        } catch {}
      }
    }
    if (handles.loseContext) {
      try {
        gl.getExtension?.('WEBGL_lose_context')?.loseContext?.();
      } catch {}
    }
  }
}

const VERTEX_SHADER_SRC = `#version 300 es
precision mediump float;
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  v_uv.y = 1.0 - v_uv.y;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

uniform sampler2D u_tex;
uniform vec2 u_res;
uniform vec2 u_cropScale;
uniform vec2 u_cropOffset;
uniform float u_time;
uniform float u_mirror;
uniform int u_mode;

in vec2 v_uv;
out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec2 mapUv(vec2 uv) {
  if (u_mirror > 0.5) uv.x = 1.0 - uv.x;
  return clamp(uv * u_cropScale + u_cropOffset, 0.0, 1.0);
}

vec3 sampleSrc(vec2 uv) {
  return texture(u_tex, mapUv(uv)).rgb;
}

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

// Smooth ironbow FLIR heat-map palette
vec3 ironbow(float t) {
  t = clamp(t, 0.0, 1.0);
  vec3 c0 = vec3(0.02, 0.03, 0.09);
  vec3 c1 = vec3(0.08, 0.22, 0.62);
  vec3 c2 = vec3(0.04, 0.68, 0.88);
  vec3 c3 = vec3(0.16, 0.94, 0.54);
  vec3 c4 = vec3(0.98, 0.78, 0.16);
  vec3 c5 = vec3(1.00, 0.98, 0.92);
  if (t < 0.22) return mix(c0, c1, t / 0.22);
  if (t < 0.44) return mix(c1, c2, (t - 0.22) / 0.22);
  if (t < 0.66) return mix(c2, c3, (t - 0.44) / 0.22);
  if (t < 0.86) return mix(c3, c4, (t - 0.66) / 0.20);
  return mix(c4, c5, (t - 0.86) / 0.14);
}

void main() {
  vec2 uv = v_uv;
  vec2 texel = 1.0 / max(u_res, vec2(1.0));
  vec3 col = vec3(0.0);

  if (u_mode == 1) {
    // Noir B&W (sole black-and-white filter): high-contrast mono + fine film grain
    vec3 src = sampleSrc(uv);
    float y = luma(src);
    float scurve = smoothstep(0.08, 0.94, y);
    scurve = pow(scurve, 1.18);
    float vig = 1.0 - smoothstep(0.42, 0.95, length((uv - 0.5) * vec2(1.15, 1.0))) * 0.45;
    float grain = (hash21(uv * u_res + fract(u_time * 7.3) * 19.1) - 0.5) * 0.085;
    float g = clamp(scurve * vig + grain, 0.0, 1.0);
    col = vec3(g * 0.98, g * 0.99, g);
  } else if (u_mode == 2) {
    // Thermal FLIR (ironbow heat map + slight edge glow)
    vec3 src = sampleSrc(uv);
    float y = luma(src);
    vec3 blur = (
      sampleSrc(uv + vec2(texel.x, 0.0)) +
      sampleSrc(uv - vec2(texel.x, 0.0)) +
      sampleSrc(uv + vec2(0.0, texel.y)) +
      sampleSrc(uv - vec2(0.0, texel.y))
    ) * 0.25;
    float heat = clamp(mix(y, luma(blur), 0.35) * 1.12 - 0.04, 0.0, 1.0);
    col = ironbow(heat);
  } else if (u_mode == 3) {
    // 90s VHS: horizontal tape wobble, chromatic bleed, scanlines & tracking noise
    float wobble = sin(uv.y * 16.0 + u_time * 3.1) * 0.0022;
    float jitter = step(0.965, hash21(vec2(floor(uv.y * 42.0), floor(u_time * 11.0)))) *
      (hash21(vec2(u_time, uv.y)) - 0.5) * 0.035;
    vec2 wuv = vec2(uv.x + wobble + jitter, uv.y);
    float r = sampleSrc(wuv + vec2(0.0065, 0.0)).r;
    float g = sampleSrc(wuv).g;
    float b = sampleSrc(wuv - vec2(0.0065, 0.0)).b;
    col = vec3(r, g, b);
    // Warm magnetic tape curve
    col = mix(vec3(0.05, 0.06, 0.09), col * vec3(1.06, 0.98, 1.08), 0.94);
    float scan = 0.86 + 0.14 * sin(uv.y * u_res.y * 1.55);
    float bar = smoothstep(0.0, 0.025, abs(fract(uv.y - u_time * 0.18) - 0.5));
    float noise = (hash21(uv * u_res + u_time * 60.0) - 0.5) * 0.08;
    col = col * scan * mix(1.22, 1.0, bar) + noise;
  } else if (u_mode == 4) {
    // Dispo Film: 90s disposable film tint, subtle soft glow, corner light leak & grain
    vec3 src = sampleSrc(uv);
    vec3 bloom = (
      sampleSrc(uv + vec2(texel.x * 3.0, 0.0)) +
      sampleSrc(uv - vec2(texel.x * 3.0, 0.0)) +
      sampleSrc(uv + vec2(0.0, texel.y * 3.0)) +
      sampleSrc(uv - vec2(0.0, texel.y * 3.0))
    ) * 0.25;
    col = mix(src, bloom, 0.18);
    // Lifted shadows and cool highlights
    col = col * vec3(0.94, 1.02, 1.06) + vec3(0.015, 0.032, 0.035);
    col = clamp(mix(col, smoothstep(0.0, 1.0, col), 0.3), 0.0, 1.0);
    // Corner ice cyan light leak
    float leakDist = length(uv - vec2(0.02, 0.18));
    float leak = smoothstep(0.62, 0.0, leakDist) * (0.34 + 0.08 * sin(u_time * 0.9));
    col += vec3(0.22, 0.74, 0.97) * leak;
    float grain = (hash21(uv * u_res + fract(u_time * 4.7) * 31.3) - 0.5) * 0.065;
    float vig = 1.0 - smoothstep(0.42, 0.98, length(uv - 0.5)) * 0.32;
    col = clamp(col * vig + grain, 0.0, 1.0);
  } else if (u_mode == 5) {
    // Night Vision: green phosphor gain, CCTV vignette & subtle noise
    vec3 src = sampleSrc(uv);
    float y = clamp(pow(luma(src) * 1.45, 0.88), 0.0, 1.0);
    float scan = 0.9 + 0.1 * sin(uv.y * u_res.y * 1.25);
    float noise = (hash21(uv * u_res + u_time * 43.0) - 0.5) * 0.14;
    float vig = 1.0 - smoothstep(0.28, 0.88, length((uv - 0.5) * vec2(1.05, 1.0))) * 0.72;
    float p = clamp((y + noise) * scan * vig, 0.0, 1.0);
    col = vec3(p * 0.12, p * 1.08, p * 0.42);
  } else if (u_mode == 6) {
    // Fisheye Warp: radial barrel-bulge distortion
    vec2 p = uv * 2.0 - 1.0;
    float r = length(p);
    float power = 1.48;
    vec2 warped = p;
    if (r < 1.38) {
      float theta = atan(p.y, p.x);
      float nr = pow(min(r / 1.12, 1.0), power) * 1.06;
      warped = vec2(cos(theta), sin(theta)) * nr;
    }
    vec2 fuv = warped * 0.5 + 0.5;
    if (fuv.x < 0.0 || fuv.x > 1.0 || fuv.y < 0.0 || fuv.y > 1.0) {
      col = vec3(0.024, 0.031, 0.043);
    } else {
      col = sampleSrc(fuv);
      float lensRim = 1.0 - smoothstep(0.84, 1.08, r) * 0.35;
      col *= lensRim;
    }
  } else if (u_mode == 7) {
    // Comic Ink: real-time Sobel edge outlines + quantized cel-shaded colors
    float tl = luma(sampleSrc(uv + vec2(-texel.x, -texel.y)));
    float tc = luma(sampleSrc(uv + vec2(0.0, -texel.y)));
    float tr = luma(sampleSrc(uv + vec2(texel.x, -texel.y)));
    float ml = luma(sampleSrc(uv + vec2(-texel.x, 0.0)));
    float mr = luma(sampleSrc(uv + vec2(texel.x, 0.0)));
    float bl = luma(sampleSrc(uv + vec2(-texel.x, texel.y)));
    float bc = luma(sampleSrc(uv + vec2(0.0, texel.y)));
    float br = luma(sampleSrc(uv + vec2(texel.x, texel.y)));
    float gx = -tl + tr - 2.0 * ml + 2.0 * mr - bl + br;
    float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
    float edge = smoothstep(0.18, 0.36, length(vec2(gx, gy)));
    vec3 src = sampleSrc(uv);
    // Boost saturation slightly & quantize into crisp comic tones
    float y = luma(src);
    vec3 sat = clamp(mix(vec3(y), src, 1.38), 0.0, 1.0);
    vec3 cel = floor(sat * 4.5 + 0.35) / 4.5;
    // Slight halftone shadow modulation
    float dotPat = step(0.32, length(fract(uv * u_res / 6.0) - 0.5));
    if (y < 0.28) cel *= mix(0.68, 1.0, dotPat);
    col = mix(cel, vec3(0.025, 0.035, 0.055), edge);
  } else if (u_mode == 8) {
    // Cyber Glitch: RGB channel split + periodic horizontal scanline slice displacement
    float band = floor(uv.y * 20.0);
    float trig = step(0.76, sin(u_time * 4.2) * 0.5 + 0.5);
    float sliceMask = step(0.72, hash21(vec2(band, floor(u_time * 12.0))));
    float shift = trig * sliceMask * (hash21(vec2(band, u_time)) - 0.5) * 0.09;
    float split = (0.008 + trig * 0.012);
    vec2 suv = vec2(uv.x + shift, uv.y);
    float r = sampleSrc(suv + vec2(split, 0.0)).r;
    float g = sampleSrc(suv).g;
    float b = sampleSrc(suv - vec2(split, 0.0)).b;
    col = vec3(r * 1.04, g * 1.08, b * 1.15);
    float scan = 0.88 + 0.12 * sin(uv.y * u_res.y * 1.8);
    // Cyan/mint digital tint edge on active glitch slices
    col = col * scan + vec3(0.0, 0.18, 0.22) * (sliceMask * trig * 0.55);
  } else if (u_mode == 9) {
    // Mirror Twin: live vertical left-right symmetry reflection
    vec2 muv = vec2(uv.x < 0.5 ? uv.x : 1.0 - uv.x, uv.y);
    col = sampleSrc(muv);
    float seam = smoothstep(0.004, 0.0, abs(uv.x - 0.5));
    col = mix(col, vec3(0.22, 0.74, 0.97), seam * 0.38);
  } else if (u_mode == 10) {
    // 8-Bit Pixel: crisp retro mosaic + arcade color quantization
    float cell = max(5.0, round(min(u_res.x, u_res.y) / 68.0));
    vec2 grid = max(vec2(1.0), floor(u_res / cell));
    vec2 puv = (floor(uv * grid) + 0.5) / grid;
    vec3 src = sampleSrc(puv);
    col = floor(src * 5.0 + 0.35) / 5.0;
    vec2 inCell = fract(uv * grid);
    float edgeMask = step(0.08, inCell.x) * step(0.08, inCell.y);
    col *= mix(0.84, 1.0, edgeMask);
  } else if (u_mode == 11) {
    // Arctic Frost: crisp winter ice grade + frost rim vignette
    vec3 src = sampleSrc(uv);
    float y = luma(src);
    vec3 cool = mix(src, vec3(y * 0.90, y * 1.00, y * 1.12), 0.34);
    cool = cool * vec3(0.92, 0.99, 1.10) + vec3(0.0, 0.015, 0.038);
    float rim = smoothstep(0.46, 0.96, length((uv - 0.5) * vec2(1.12, 1.0)));
    float iceNoise = 0.7 + 0.3 * hash21(floor(uv * u_res * 0.35));
    col = mix(cool, vec3(0.76, 0.91, 1.00), rim * iceNoise * 0.42);
  } else {
    col = sampleSrc(uv);
  }

  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

export interface FilterEngineStats {
  backend: 'webgl2' | 'canvas2d';
  width: number;
  height: number;
  fpsTarget: number;
  filterId: CameraFilterId;
}

function getSourceDims(source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement): { w: number; h: number } {
  if (typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement) {
    return { w: source.videoWidth, h: source.videoHeight };
  }
  if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
    return { w: source.naturalWidth, h: source.naturalHeight };
  }
  return { w: source.width, h: source.height };
}

function computeCoverCrop(srcW: number, srcH: number, dstW: number, dstH: number): {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
} {
  const srcRatio = srcW / Math.max(1, srcH);
  const dstRatio = dstW / Math.max(1, dstH);
  if (srcRatio > dstRatio) {
    const sw = srcH * dstRatio;
    const sx = (srcW - sw) * 0.5;
    return {
      sx,
      sy: 0,
      sw,
      sh: srcH,
      scaleX: sw / srcW,
      scaleY: 1,
      offsetX: sx / srcW,
      offsetY: 0,
    };
  }
  const sh = srcW / dstRatio;
  const sy = (srcH - sh) * 0.5;
  return {
    sx: 0,
    sy,
    sw: srcW,
    sh,
    scaleX: 1,
    scaleY: sh / srcH,
    offsetX: 0,
    offsetY: sy / srcH,
  };
}

function formatOverlayTimestamp(d: Date, style: 'vhs' | 'night-vision'): string {
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  if (style === 'vhs') {
    const yr = 1994 + (d.getFullYear() % 5);
    return `${months[d.getMonth()]} ${String(d.getDate()).padStart(2, '0')} ${yr}  ${hh}:${mm}`;
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hh}:${mm}:${ss}`;
}

export class CameraFilterEngine {
  readonly outputCanvas: HTMLCanvasElement;
  private outCtx: CanvasRenderingContext2D;
  private glCanvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private texture: WebGLTexture | null = null;
  private vbo: WebGLBuffer | null = null;
  private shaders: WebGLShader[] = [];
  private uniforms: {
    tex: WebGLUniformLocation | null;
    res: WebGLUniformLocation | null;
    cropScale: WebGLUniformLocation | null;
    cropOffset: WebGLUniformLocation | null;
    time: WebGLUniformLocation | null;
    mirror: WebGLUniformLocation | null;
    mode: WebGLUniformLocation | null;
  } | null = null;

  private backend: 'webgl2' | 'canvas2d' = 'canvas2d';
  private filterId: CameraFilterId = 'off';
  private facing: 'user' | 'environment' = 'user';
  private isStaticSource = false;
  private source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | null = null;
  private raf = 0;
  private running = false;
  private pausedByVisibility = false;
  private lastDrawMs = 0;
  private startMs = performance.now();
  private disposed = false;
  private captureStream: MediaStream | null = null;
  private fallbackWorkCanvas: HTMLCanvasElement | null = null;

  private onVisibilityBound: () => void;
  private onContextLostBound: (e: Event) => void;
  private onVisibilityFallback: ((hidden: boolean) => void) | null = null;

  setVisibilityFallback(cb: ((hidden: boolean) => void) | null): void {
    this.onVisibilityFallback = cb;
  }

  constructor(outputCanvas: HTMLCanvasElement) {
    this.outputCanvas = outputCanvas;
    const ctx = outputCanvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('Could not initialize 2D output canvas context.');
    }
    this.outCtx = ctx;

    this.onVisibilityBound = () => {
      if (document.hidden) {
        this.pausedByVisibility = true;
        window.cancelAnimationFrame(this.raf);
        this.raf = 0;
        this.onVisibilityFallback?.(true);
      } else if (this.pausedByVisibility) {
        this.pausedByVisibility = false;
        this.onVisibilityFallback?.(false);
        if (this.running && !this.disposed) {
          this.scheduleNextFrame();
        }
      }
    };
    this.onContextLostBound = (e: Event) => {
      e.preventDefault();
      this.teardownWebGL(false);
      this.backend = 'canvas2d';
    };

    document.addEventListener('visibilitychange', this.onVisibilityBound);
    this.initWebGL2();
  }

  private initWebGL2(): void {
    try {
      const glCanvas = document.createElement('canvas');
      glCanvas.width = 640;
      glCanvas.height = 480;
      const gl = glCanvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: true,
        powerPreference: 'low-power',
      });
      if (!gl) {
        this.backend = 'canvas2d';
        return;
      }

      const compile = (type: number, src: string): WebGLShader => {
        const shader = gl.createShader(type);
        if (!shader) throw new Error('Shader alloc failed');
        gl.shaderSource(shader, src);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
          const log = gl.getShaderInfoLog(shader) || 'compile error';
          gl.deleteShader(shader);
          throw new Error(log);
        }
        return shader;
      };

      const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
      const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
      const program = gl.createProgram();
      if (!program) {
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        throw new Error('Program alloc failed');
      }
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(program) || 'link error';
        gl.deleteProgram(program);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        throw new Error(log);
      }

      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
        gl.STATIC_DRAW
      );
      const loc = gl.getAttribLocation(program, 'a_pos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      glCanvas.addEventListener('webglcontextlost', this.onContextLostBound);

      this.glCanvas = glCanvas;
      this.gl = gl;
      this.program = program;
      this.vbo = vbo;
      this.texture = texture;
      this.shaders = [vs, fs];
      this.uniforms = {
        tex: gl.getUniformLocation(program, 'u_tex'),
        res: gl.getUniformLocation(program, 'u_res'),
        cropScale: gl.getUniformLocation(program, 'u_cropScale'),
        cropOffset: gl.getUniformLocation(program, 'u_cropOffset'),
        time: gl.getUniformLocation(program, 'u_time'),
        mirror: gl.getUniformLocation(program, 'u_mirror'),
        mode: gl.getUniformLocation(program, 'u_mode'),
      };
      this.backend = 'webgl2';
    } catch {
      this.teardownWebGL(false);
      this.backend = 'canvas2d';
    }
  }

  private getTargetFps(): number {
    const mobile =
      (typeof window !== 'undefined' && window.innerWidth < 768) ||
      (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches);
    return mobile ? 30 : 60;
  }

  getStats(): FilterEngineStats {
    return {
      backend: this.backend,
      width: this.outputCanvas.width,
      height: this.outputCanvas.height,
      fpsTarget: this.getTargetFps(),
      filterId: this.filterId,
    };
  }

  getFilter(): CameraFilterId {
    return this.filterId;
  }

  setFilter(id: CameraFilterId): void {
    this.filterId = CAMERA_FILTER_MAP.has(id) ? id : 'off';
    if (this.source && !this.disposed) {
      this.renderOnce(true);
    }
  }

  setFacing(facing: 'user' | 'environment'): void {
    this.facing = facing;
    if (this.source && !this.disposed) {
      this.renderOnce(true);
    }
  }

  setSource(
    source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | null,
    isStatic = false
  ): void {
    this.source = source;
    this.isStaticSource = isStatic;
    if (source && !this.disposed) {
      this.renderOnce(true);
    }
  }

  start(): void {
    if (this.disposed || this.running) return;
    this.running = true;
    this.pausedByVisibility = document.hidden;
    if (!this.pausedByVisibility) {
      this.scheduleNextFrame();
    }
  }

  stop(): void {
    this.running = false;
    window.cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private scheduleNextFrame(): void {
    window.cancelAnimationFrame(this.raf);
    const loop = (now: number) => {
      if (this.disposed || !this.running || this.pausedByVisibility) return;
      const minInterval = 1000 / this.getTargetFps();
      if (now - this.lastDrawMs >= minInterval - 1) {
        this.lastDrawMs = now;
        this.renderOnce(false, now);
      }
      this.raf = window.requestAnimationFrame(loop);
    };
    this.raf = window.requestAnimationFrame(loop);
  }

  renderOnce(force = false, nowMs = performance.now()): boolean {
    if (this.disposed || !this.source) return false;
    if (
      typeof HTMLVideoElement !== 'undefined' &&
      this.source instanceof HTMLVideoElement &&
      this.source.readyState < 2
    ) {
      return false;
    }

    const { w: srcW, h: srcH } = getSourceDims(this.source);
    if (!srcW || !srcH) return false;

    const dpr = Math.min(1.5, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const target = computeTargetDimensions(
      srcW,
      srcH,
      this.isStaticSource ? 1280 : 1280,
      this.isStaticSource ? 960 : 720,
      dpr
    );
    const outW = target.width;
    const outH = target.height;

    if (this.outputCanvas.width !== outW || this.outputCanvas.height !== outH) {
      this.outputCanvas.width = outW;
      this.outputCanvas.height = outH;
    }

    const spec = getFilterSpec(this.filterId);
    const mirror = shouldMirrorCamera(this.facing, this.isStaticSource);
    const crop = computeCoverCrop(srcW, srcH, outW, outH);
    const elapsedSec = (nowMs - this.startMs) * 0.001;

    // Zero shader overhead for Original / Off
    if (spec.id === 'off') {
      this.drawDirect2D(this.source, crop, outW, outH, mirror);
      return true;
    }

    if (this.backend === 'webgl2' && this.gl && this.glCanvas && this.program && this.uniforms) {
      if (this.glCanvas.width !== outW || this.glCanvas.height !== outH) {
        this.glCanvas.width = outW;
        this.glCanvas.height = outH;
      }
      const gl = this.gl;
      gl.viewport(0, 0, outW, outH);
      gl.useProgram(this.program);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.source);
      } catch {
        this.drawCanvas2DFallback(this.source, spec, crop, outW, outH, mirror, elapsedSec);
        return true;
      }

      gl.uniform1i(this.uniforms.tex, 0);
      gl.uniform2f(this.uniforms.res, outW, outH);
      gl.uniform2f(this.uniforms.cropScale, crop.scaleX, crop.scaleY);
      gl.uniform2f(this.uniforms.cropOffset, crop.offsetX, crop.offsetY);
      gl.uniform1f(this.uniforms.time, elapsedSec);
      gl.uniform1f(this.uniforms.mirror, mirror ? 1.0 : 0.0);
      gl.uniform1i(this.uniforms.mode, spec.shaderMode);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      this.outCtx.drawImage(this.glCanvas, 0, 0, outW, outH);
    } else if (force || !this.isStaticSource) {
      this.drawCanvas2DFallback(this.source, spec, crop, outW, outH, mirror, elapsedSec);
    }

    if (spec.overlay !== 'none') {
      this.drawOverlay(spec.overlay, outW, outH, nowMs);
    }
    return true;
  }

  private drawDirect2D(
    src: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
    crop: ReturnType<typeof computeCoverCrop>,
    w: number,
    h: number,
    mirror: boolean
  ): void {
    const ctx = this.outCtx;
    ctx.save();
    if (mirror) {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(src, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, w, h);
    ctx.restore();
  }

  private drawCanvas2DFallback(
    src: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
    spec: CameraFilterSpec,
    crop: ReturnType<typeof computeCoverCrop>,
    w: number,
    h: number,
    mirror: boolean,
    t: number
  ): void {
    const ctx = this.outCtx;
    if (spec.id === 'mirror-twin') {
      this.drawDirect2D(src, crop, w, h, mirror);
      ctx.save();
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(this.outputCanvas, 0, 0, w * 0.5, h, 0, 0, w * 0.5, h);
      ctx.restore();
      return;
    }

    if (spec.id === 'pixel-8bit') {
      if (!this.fallbackWorkCanvas) this.fallbackWorkCanvas = document.createElement('canvas');
      const pw = Math.max(32, Math.round(w / 10));
      const ph = Math.max(24, Math.round(h / 10));
      this.fallbackWorkCanvas.width = pw;
      this.fallbackWorkCanvas.height = ph;
      const pctx = this.fallbackWorkCanvas.getContext('2d')!;
      pctx.save();
      if (mirror) {
        pctx.translate(pw, 0);
        pctx.scale(-1, 1);
      }
      pctx.drawImage(src, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, pw, ph);
      pctx.restore();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.fallbackWorkCanvas, 0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      return;
    }

    this.drawDirect2D(src, crop, w, h, mirror);
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      if (spec.id === 'noir-bw') {
        const c = Math.max(0, Math.min(255, (y - 128) * 1.35 + 128));
        d[i] = d[i + 1] = d[i + 2] = c;
      } else if (spec.id === 'thermal') {
        const n = y / 255;
        d[i] = Math.round(n > 0.55 ? 255 * Math.min(1, (n - 0.55) / 0.35) : 14);
        d[i + 1] = Math.round(n < 0.7 ? 240 * (n / 0.7) : 240 - 40 * (n - 0.7));
        d[i + 2] = Math.round(n < 0.5 ? 220 * (1 - n) : 30);
      } else if (spec.id === 'night-vision') {
        d[i] = Math.round(y * 0.14);
        d[i + 1] = Math.min(255, Math.round(y * 1.25));
        d[i + 2] = Math.round(y * 0.42);
      } else if (spec.id === 'dispo-film') {
        d[i] = Math.min(255, Math.round(r * 1.08 + 10));
        d[i + 1] = Math.min(255, Math.round(g * 1.02 + 8));
        d[i + 2] = Math.min(255, Math.round(b * 0.86 + 4));
      } else if (spec.id === 'comic-ink') {
        d[i] = Math.round(r / 51) * 51;
        d[i + 1] = Math.round(g / 51) * 51;
        d[i + 2] = Math.round(b / 51) * 51;
      } else if (spec.id === 'vhs-90s' || spec.id === 'cyber-glitch') {
        const scan = ((i / 4 / w) | 0) % 3 === 0 ? 0.82 : 1.0;
        const pulse = spec.id === 'cyber-glitch' && Math.sin(t * 5) > 0.5 ? 1.15 : 1.0;
        d[i] = Math.min(255, Math.round(r * scan * 1.04));
        d[i + 1] = Math.min(255, Math.round(g * scan));
        d[i + 2] = Math.min(255, Math.round(b * scan * pulse));
      } else if (spec.id === 'arctic-frost') {
        d[i] = Math.min(255, Math.round(r * 0.90 + y * 0.04));
        d[i + 1] = Math.min(255, Math.round(g * 0.99 + 6));
        d[i + 2] = Math.min(255, Math.round(b * 1.10 + 18));
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  private drawOverlay(
    kind: 'vhs' | 'night-vision' | 'arctic-frost',
    w: number,
    h: number,
    nowMs: number
  ): void {
    const ctx = this.outCtx;
    if (kind === 'arctic-frost') {
      ctx.save();
      const grad = ctx.createRadialGradient(
        w * 0.5,
        h * 0.5,
        Math.min(w, h) * 0.28,
        w * 0.5,
        h * 0.5,
        Math.max(w, h) * 0.72
      );
      grad.addColorStop(0, 'rgba(56, 189, 248, 0)');
      grad.addColorStop(1, 'rgba(186, 230, 253, 0.28)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      const t = nowMs * 0.001;
      for (let i = 0; i < 24; i++) {
        const seed = i * 13.37;
        const speed = 0.06 + (i % 5) * 0.025;
        const x = ((Math.sin(seed * 2.1) * 0.5 + 0.5) + Math.sin(t * 0.6 + seed) * 0.03) * w;
        const y = (((seed * 0.19) + t * speed) % 1) * h;
        const r = 1.2 + (i % 3) * 0.9;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = i % 3 === 0 ? 'rgba(125, 211, 252, 0.62)' : 'rgba(243, 246, 250, 0.52)';
        ctx.fill();
      }
      ctx.restore();
      return;
    }
    const scale = Math.max(0.75, Math.min(1.6, w / 640));
    const padX = Math.round(20 * scale);
    const padY = Math.round(22 * scale);
    const fontSize = Math.round(18 * scale);
    const now = new Date();
    const blinkOn = Math.floor(nowMs / 550) % 2 === 0;

    ctx.save();
    ctx.font = `700 ${fontSize}px "JetBrains Mono Variable", ui-monospace, monospace`;
    ctx.textBaseline = 'top';

    if (kind === 'vhs') {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
      ctx.shadowBlur = 4;
      ctx.fillStyle = '#EEF2F6';
      ctx.textAlign = 'left';
      ctx.fillText(blinkOn ? 'PLAY ▶' : 'PLAY  ', padX, padY);
      ctx.fillText('SP · HI-FI', padX, padY + Math.round(24 * scale));

      ctx.textAlign = 'right';
      ctx.fillStyle = '#E2E8F0';
      ctx.fillText(formatOverlayTimestamp(now, 'vhs'), w - padX, h - padY - fontSize);
    } else {
      // Night Vision CCTV brackets + REC dot + timestamp
      ctx.strokeStyle = 'rgba(0, 240, 160, 0.65)';
      ctx.lineWidth = Math.max(1.5, 2 * scale);
      const bl = Math.round(22 * scale);
      const m = Math.round(12 * scale);
      ctx.beginPath();
      ctx.moveTo(m, m + bl); ctx.lineTo(m, m); ctx.lineTo(m + bl, m);
      ctx.moveTo(w - m - bl, m); ctx.lineTo(w - m, m); ctx.lineTo(w - m, m + bl);
      ctx.moveTo(m, h - m - bl); ctx.lineTo(m, h - m); ctx.lineTo(m + bl, h - m);
      ctx.moveTo(w - m - bl, h - m); ctx.lineTo(w - m, h - m); ctx.lineTo(w - m, h - m - bl);
      ctx.stroke();

      ctx.shadowColor = 'rgba(0, 240, 160, 0.7)';
      ctx.shadowBlur = 6;
      ctx.fillStyle = '#00F0A0';
      ctx.textAlign = 'left';
      ctx.fillText(blinkOn ? 'REC ●' : 'REC ○', padX, padY);

      ctx.textAlign = 'right';
      ctx.fillText(formatOverlayTimestamp(now, 'night-vision'), w - padX, h - padY - fontSize);
    }
    ctx.restore();
  }

  /**
   * Returns a live MediaStreamVideoTrack capturing the filtered output canvas at 30 FPS
   * for piping into active WebRTC peers via sender.replaceTrack().
   */
  getOrCreateCaptureTrack(fps = 30): MediaStreamTrack | null {
    if (this.disposed || typeof this.outputCanvas.captureStream !== 'function') return null;
    if (!this.captureStream || this.captureStream.getVideoTracks().every((t) => t.readyState === 'ended')) {
      this.captureStream = this.outputCanvas.captureStream(fps);
    }
    return this.captureStream.getVideoTracks()[0] ?? null;
  }

  stopCaptureTrack(): void {
    if (this.captureStream) {
      for (const t of this.captureStream.getTracks()) {
        try {
          t.stop();
        } catch {}
      }
      this.captureStream = null;
    }
  }

  snapshotCanvas(): HTMLCanvasElement {
    this.renderOnce(true);
    const snap = document.createElement('canvas');
    snap.width = this.outputCanvas.width || 640;
    snap.height = this.outputCanvas.height || 480;
    snap.getContext('2d')?.drawImage(this.outputCanvas, 0, 0);
    return snap;
  }

  private teardownWebGL(loseContext: boolean): void {
    const gl = this.gl;
    const glCanvas = this.glCanvas;
    if (glCanvas) {
      glCanvas.removeEventListener('webglcontextlost', this.onContextLostBound);
    }
    releaseFilterHandles({
      gl,
      texture: this.texture,
      buffer: this.vbo,
      program: this.program,
      shaders: this.shaders,
      loseContext,
    });
    this.gl = null;
    this.glCanvas = null;
    this.program = null;
    this.texture = null;
    this.vbo = null;
    this.shaders = [];
    this.uniforms = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    releaseFilterHandles({
      cancelFrame: () => this.stop(),
      removeListeners: () => {
        document.removeEventListener('visibilitychange', this.onVisibilityBound);
      },
      stopTracks: () => this.stopCaptureTrack(),
    });
    this.teardownWebGL(true);
    this.source = null;
    this.fallbackWorkCanvas = null;
  }

  isDisposed(): boolean {
    return this.disposed;
  }
}
