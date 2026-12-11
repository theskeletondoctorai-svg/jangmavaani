import { element, button, panel } from "./instrument-panel";
import { composeThermalReceipt, renderDitheredFrame } from "./thermal-dither";
import { sendPrint } from "./send-print";
import type { Pen } from "../../worker/stage-protocol";
import type { RoomRtcEngine } from "../net/rtc";
const colors = {
  cyan: "#38BDF8",
  mint: "#00F0A0",
  chalk: "#EEF2F6",
  eraser: "#06080B",
};
export function openBoard(rtc: RoomRtcEngine) {
  const dialog = panel("Vector blueprint");
  const surface = element("canvas");
  surface.width = 800;
  surface.height = 600;
  surface.setAttribute("aria-label", "Shared blueprint drawing area");
  const ctx = surface.getContext("2d")!;
  const tools = element("div");
  tools.className = "panel-tools";
  let pen: Pen = "cyan";
  for (const [key, name] of Object.entries({
    cyan: "Cyan",
    mint: "Mint",
    chalk: "Chalk",
    eraser: "Eraser",
  })) {
    const tool = button(name, () => {
      pen = key as Pen;
      for (const child of tools.querySelectorAll("[aria-pressed]"))
        child.setAttribute("aria-pressed", String(child === tool));
    });
    tool.setAttribute("aria-pressed", String(key === pen));
    tools.append(tool);
  }
  tools.append(
    button("Undo", () => rtc.sendWs({ type: "blueprint:undo" })),
    button("Clear", () => rtc.sendWs({ type: "blueprint:clear" })),
  );
  const ink = element("canvas");
  ink.width = 800;
  ink.height = 600;
  const g = ink.getContext("2d")!;
  function draw() {
    ctx.fillStyle = "#06080B";
    ctx.fillRect(0, 0, 800, 600);
    ctx.lineWidth = 1;
    for (let i = 0; i <= 800; i += 10) {
      ctx.strokeStyle = i % 50 === 0 ? "#253747" : "#12212B";
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 600);
      ctx.moveTo(0, i);
      ctx.lineTo(800, i);
      ctx.stroke();
    }
    g.clearRect(0, 0, 800, 600);
    for (const s of rtc.stage.state.segments) {
      g.globalCompositeOperation =
        s.pen === "eraser" ? "destination-out" : "source-over";
      g.strokeStyle = colors[s.pen];
      g.lineWidth = s.pen === "eraser" ? 22 : 3;
      g.lineCap = g.lineJoin = "round";
      g.beginPath();
      for (let i = 0; i < s.points.length; i += 2) {
        const x = (s.points[i] * 800) / 1024,
          y = (s.points[i + 1] * 600) / 1024;
        if (!i) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.stroke();
    }
    ctx.drawImage(ink, 0, 0);
  }
  let id = "",
    points: number[] = [],
    pointer = -1,
    timer = 0;
  function point(e: PointerEvent) {
    const r = surface.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height].map(
      (v) => Math.round(1024 * Math.max(0, Math.min(1, v))),
    );
  }
  function flush() {
    if (points.length < 4) return;
    rtc.sendWs({ type: "blueprint:stroke", id, pen, points });
    points = points.slice(-2);
  }
  surface.onpointerdown = (e) => {
    if (pointer !== -1) return;
    pointer = e.pointerId;
    surface.setPointerCapture(pointer);
    id = crypto.randomUUID();
    points = point(e);
    timer = window.setInterval(flush, 100);
  };
  surface.onpointermove = (e) => {
    if (e.pointerId !== pointer) return;
    if (points.length >= 46) points.splice(-2);
    points.push(...point(e));
  };
  surface.onlostpointercapture = () => {
    flush();
    clearInterval(timer);
    pointer = -1;
    points = [];
  };
  surface.onpointerup = (e) => {
    if (e.pointerId === pointer) {
      points.push(...point(e));
      surface.releasePointerCapture(pointer);
    }
  };
  const receipt = element("section");
  const print = button("Print to Thermal Strip", () => {
    const frame = element("canvas");
    renderDitheredFrame(surface, frame, "SILVER-HALIDE", false);
    const strip = composeThermalReceipt(
      [frame],
      "SILVER-HALIDE",
      "Vector blueprint",
    );
    const download = element("a", "Download PNG");
    download.className = "btn-glass";
    download.href = strip.toDataURL();
    download.download = "blueprint-strip.png";
    receipt.replaceChildren(
      strip,
      download,
      button("Send to @friend", () =>
        strip.toBlob((blob) => {
          if (blob) sendPrint(blob);
        }),
      ),
    );
    receipt.scrollIntoView({ block: "nearest" });
  });
  const close = () => dialog.close();
  rtc.stage.addEventListener("change", draw);
  rtc.stage.addEventListener("leave", close);
  dialog.addEventListener("close", () => {
    clearInterval(timer);
    rtc.stage.removeEventListener("change", draw);
    rtc.stage.removeEventListener("leave", close);
  });
  dialog.append(tools, surface, print, receipt);
  dialog.showModal();
  draw();
}
