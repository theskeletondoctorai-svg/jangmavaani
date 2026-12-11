import { element, button, panel } from "./instrument-panel";
import type { RoomRtcEngine } from "../net/rtc";
export function openSpatial(rtc: RoomRtcEngine) {
  const dialog = panel("Spatial audio stage");
  const disc = element("div");
  disc.className = "acoustic-stage";
  disc.append(element("span", "You"));
  const message = element("p");
  const toggle = button("", async () => {
    try {
      await rtc.setSpatial(!rtc.spatial);
      update();
    } catch {
      message.textContent = "Tap to enable audio on this device.";
    }
  });
  const nodes = new Map<string, HTMLButtonElement>();
  function place(id: string, x: number, y: number) {
    const node = nodes.get(id)!;
    node.style.left = 50 + 40 * x + "%";
    node.style.top = 50 + 40 * y + "%";
  }
  function update() {
    toggle.textContent = rtc.spatial
      ? "Disable spatial audio"
      : "Enable spatial audio";
    toggle.setAttribute("aria-pressed", String(rtc.spatial));
    message.textContent = rtc.members.size
      ? "Drag a peer or use the arrow keys to position their voice."
      : "Peer controls appear when someone joins.";
    for (const [id, node] of nodes)
      if (!rtc.members.has(id)) {
        node.remove();
        nodes.delete(id);
      }
    for (const [id, member] of rtc.members) {
      let node = nodes.get(id);
      if (!node) {
        node = element("button");
        nodes.set(id, node);
        disc.append(node);
        const move = (x: number, y: number) => {
          const scale = Math.max(1, Math.hypot(x, y));
          x /= scale;
          y /= scale;
          rtc.setPosition(id, x, y);
          place(id, x, y);
        };
        node.onpointerdown = (e) => node!.setPointerCapture(e.pointerId);
        node.onpointermove = (e) => {
          if (!node!.hasPointerCapture(e.pointerId)) return;
          const r = disc.getBoundingClientRect();
          move(
            ((e.clientX - r.left) / r.width - 0.5) / 0.4,
            ((e.clientY - r.top) / r.height - 0.5) / 0.4,
          );
        };
        node.onkeydown = (e) => {
          const [x, y] = rtc.positions.get(id) ?? [0, 0];
          if (
            !["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp"].includes(e.key)
          )
            return;
          e.preventDefault();
          move(
            x +
              0.1 *
                (Number(e.key === "ArrowRight") -
                  Number(e.key === "ArrowLeft")),
            y +
              0.1 *
                (Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp")),
          );
        };
      }
      node.textContent = member.name;
      place(id, ...(rtc.positions.get(id) ?? [0, 0]));
    }
  }
  const reset = button("Reset center", () => {
    for (const id of rtc.members.keys()) rtc.setPosition(id, 0, 0);
    update();
  });
  const close = () => dialog.close();
  rtc.stage.addEventListener("members", update);
  rtc.stage.addEventListener("leave", close);
  dialog.addEventListener("close", () => {
    rtc.stage.removeEventListener("members", update);
    rtc.stage.removeEventListener("leave", close);
  });
  dialog.append(toggle, disc, reset, message);
  dialog.showModal();
  update();
}
