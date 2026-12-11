import { FocusRadio } from "../audio/focus-radio";
import type { RoomRtcEngine } from "../net/rtc";
import { button, element, panel, field, select } from "./instrument-panel";
export function openFocus(
  rtc: RoomRtcEngine,
  radio: FocusRadio,
  selection: { mode: string },
) {
  const dialog = panel("Focus radio & sprint");
  const bed = select(["Off", "Studio Rain", "Analog Vinyl", "Alpha Focus"]);
  bed.value = selection.mode;
  bed.onchange = () => {
    selection.mode = bed.value;
    radio.play(bed.value);
  };
  const volume = element("input");
  volume.type = "range";
  volume.min = "0";
  volume.max = "100";
  volume.value = String(100 * radio.volume);
  volume.oninput = () => radio.setVolume(Number(volume.value) / 100);
  const clock = element("output");
  clock.className = "sprint-clock";
  let timer = 0;
  const tick = () => {
    clearTimeout(timer);
    if (document.hidden) return;
    const c = rtc.stage.clock();
    if (c) {
      const sec = Math.ceil(c.remaining / 1000);
      clock.textContent =
        c.phase +
        " · " +
        Math.floor(sec / 60) +
        ":" +
        String(sec % 60).padStart(2, "0");
      timer = window.setTimeout(tick, Math.max(30, (c.remaining % 1000) + 5));
    } else clock.textContent = "Ready";
  };
  const close = () => dialog.close();
  rtc.stage.addEventListener("change", tick);
  rtc.stage.addEventListener("leave", close);
  document.addEventListener("visibilitychange", tick);
  dialog.addEventListener("close", () => {
    clearTimeout(timer);
    rtc.stage.removeEventListener("change", tick);
    rtc.stage.removeEventListener("leave", close);
    document.removeEventListener("visibilitychange", tick);
  });
  dialog.append(
    field("Ambient bed", bed),
    field("Radio volume", volume),
    clock,
  );
  for (const minutes of [25, 50])
    dialog.append(
      button(minutes + "m focus / " + minutes / 5 + "m break", () =>
        rtc.sendWs({ type: "sprint:start", minutes }),
      ),
    );
  dialog.showModal();
  tick();
}
const radio = new FocusRadio();
const selection = { mode: "Off" };
export function showFocus(rtc: RoomRtcEngine) {
  rtc.stage.removeEventListener("leave", resetFocus);
  rtc.stage.addEventListener("leave", resetFocus, { once: true });
  openFocus(rtc, radio, selection);
}
function resetFocus() {
  radio.stop();
  selection.mode = "Off";
}
