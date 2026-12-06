import type { EchoReturn, Rhythm } from '../net/lab';

function surface(canvas: HTMLCanvasElement) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  const width = Math.round(w * dpr),
    height = Math.round(h * dpr);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const g = canvas.getContext('2d');
  if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  g.font = '9px "JetBrains Mono Variable", monospace';
  g.lineWidth = 1;
  return { g, w, h };
}

export function stereoPan(index: number, width: number) {
  return (((index / 7) * 2 - 1) * width) / 100;
}

export function drawScore(
  canvas: HTMLCanvasElement,
  score: Rhythm,
  position: number,
  accent: string
) {
  const ctx = surface(canvas);
  if (!ctx) return;
  const { g, w, h } = ctx,
    left = 25,
    right = 12,
    span = w - left - right,
    step = span / 8;
  g.strokeStyle = '#25414a';
  for (let i = 0; i <= 8; i++) {
    const x = left + i * step;
    g.beginPath();
    g.moveTo(x, 9);
    g.lineTo(x, h - 12);
    g.stroke();
  }
  for (const channel of [0, 1]) {
    const base = h * (channel === 0 ? 0.29 : 0.73);
    g.fillStyle = '#99afb7';
    g.fillText(channel === 0 ? 'L' : 'R', 5, base + 3);
    g.beginPath();
    g.moveTo(left, base);
    g.lineTo(w - right, base);
    g.strokeStyle = '#38505a';
    g.stroke();
    for (let i = 0; i < 8; i++) {
      const note = score.steps[i];
      if (!note) continue;
      const pan = stereoPan(i, score.width);
      const level =
        channel === 0
          ? Math.cos(((pan + 1) * Math.PI) / 4)
          : Math.sin(((pan + 1) * Math.PI) / 4);
      g.strokeStyle = channel === 0 ? accent : '#97b5bd';
      g.lineWidth = 1.5;
      g.globalAlpha = position < 0 || Math.floor(position) === i ? 1 : 0.55;
      g.beginPath();
      for (let px = 0; px <= Math.ceil(step); px++) {
        const t = Math.min(1, px / step),
          amp = (1 - Math.exp(-t * 39)) * Math.exp(-t * 4.8);
        const y =
          base -
          Math.sin(t * Math.PI * 2 * (6 + note * 2)) * amp * level * h * 0.34;
        if (px === 0) g.moveTo(left + i * step, y);
        else g.lineTo(left + i * step + t * step, y);
      }
      g.stroke();
      g.globalAlpha = 1;
      g.lineWidth = 1;
    }
  }
  if (position >= 0) {
    const x = left + step * position;
    g.fillStyle = accent;
    g.fillRect(x - 1, 5, 2, h - 11);
    g.beginPath();
    g.moveTo(x - 4, 3);
    g.lineTo(x + 4, 3);
    g.lineTo(x, 9);
    g.closePath();
    g.fill();
  }
}

export function drawEcho(
  canvas: HTMLCanvasElement,
  returns: Iterable<EchoReturn>,
  pulse: number,
  accent: string
) {
  const ctx = surface(canvas);
  if (!ctx) return;
  const { g, w, h } = ctx,
    cx = w / 2,
    cy = h / 2,
    r = Math.min(w * 0.43, h * 0.44);
  const radius = (ms: number) =>
    r * (0.13 + 0.87 * Math.min(1, Math.log1p(ms) / Math.log1p(1000)));
  g.setLineDash([2, 4]);
  g.strokeStyle = '#47616a';
  g.beginPath();
  g.moveTo(cx - r - 8, cy);
  g.lineTo(cx + r + 8, cy);
  g.moveTo(cx, cy - r - 8);
  g.lineTo(cx, cy + r + 8);
  g.stroke();
  g.setLineDash([]);
  for (const ms of [10, 100, 1000]) {
    const rr = radius(ms);
    g.strokeStyle = '#36545d';
    g.beginPath();
    g.arc(cx, cy, rr, 0, Math.PI * 2);
    g.stroke();
    g.fillStyle = '#8fa5af';
    g.fillText(
      ms === 1000 ? '1k+' : String(ms),
      cx + rr * 0.7 + 2,
      cy - rr * 0.7 - 2
    );
  }
  for (let i = 0; i < 48; i++) {
    const a = (i * Math.PI) / 24,
      major = i % 4 === 0;
    g.strokeStyle = major ? '#718c96' : '#3a525b';
    g.beginPath();
    g.moveTo(cx + Math.cos(a) * (r + 3), cy + Math.sin(a) * (r + 3));
    g.lineTo(
      cx + Math.cos(a) * (r + (major ? 8 : 5)),
      cy + Math.sin(a) * (r + (major ? 8 : 5))
    );
    g.stroke();
  }
  if (pulse >= 0 && pulse < 1) {
    g.globalAlpha = (1 - pulse) * 0.85;
    g.strokeStyle = accent;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(cx, cy, 3 + pulse * r, 0, Math.PI * 2);
    g.stroke();
    g.globalAlpha = 1;
  }
  g.fillStyle = accent;
  g.fillRect(cx - 2, cy - 2, 4, 4);
  for (const item of returns) {
    if (item.ms === null) continue;
    const a = ((item.member.slot - 1) * Math.PI) / 3 - Math.PI / 2,
      rr = radius(item.ms);
    const x = cx + Math.cos(a) * rr,
      y = cy + Math.sin(a) * rr;
    g.beginPath();
    g.arc(x, y, 4, 0, Math.PI * 2);
    g.fill();
    g.fillText(String(item.member.slot).padStart(2, '0'), x + 7, y + 3);
  }
}
