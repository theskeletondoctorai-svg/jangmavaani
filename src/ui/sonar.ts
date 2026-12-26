import { lightMode } from './preferences';

let frame = 0;
export function sonar(x = innerWidth / 2, y = innerHeight / 2, linked = false) {
  const canvas = document.querySelector<HTMLCanvasElement>('#sonar')!;
  const g = canvas.getContext('2d');
  if (!g) return;
  cancelAnimationFrame(frame);
  const w = innerWidth,
    h = innerHeight,
    d = Math.min(devicePixelRatio, 1.5);
  canvas.width = Math.round(w * d);
  canvas.height = Math.round(h * d);
  g.scale(d, d);
  const start = performance.now(),
    simple = lightMode(),
    range = Math.hypot(Math.max(x, w - x), Math.max(y, h - y));
  const rgb = linked ? '52,211,153' : '56, 189, 248';
  canvas.dataset.signal = linked ? 'connected' : 'ping';
  const draw = (now: number) => {
    const p = Math.max(0, Math.min(1, (now - start) / (simple ? 170 : 680))),
      r = Math.max(0.5, simple ? 19 : range * (1 - (1 - p) ** 1.45));
    g.clearRect(0, 0, w, h);
    if (p >= 1) {
      delete canvas.dataset.signal;
      return;
    }
    g.strokeStyle = 'rgba(' + rgb + ',' + (1 - p) * 0.47 + ')';
    g.lineWidth = 1;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.stroke();
    if (!simple) {
      g.fillStyle = 'rgba(' + rgb + ',' + 0.8 * (1 - p) + ')';
      for (
        let py = Math.max(0, Math.floor((y - r - 19) / 18) * 18);
        py < Math.min(h, y + r + 20);
        py += 18
      ) {
        for (
          let px = Math.max(0, Math.floor((x - r - 19) / 18) * 18);
          px < Math.min(w, x + r + 20);
          px += 18
        ) {
          if (Math.abs(Math.hypot(px - x, py - y) - r) > 18) continue;
          if (px % 90 === 0 && py % 90 === 0) {
            g.fillRect(px - 3, py, 7, 1);
            g.fillRect(px, py - 3, 1, 7);
          } else g.fillRect(px, py, 1.5, 1.5);
        }
      }
    }
    frame = requestAnimationFrame(draw);
  };
  draw(start);
}
