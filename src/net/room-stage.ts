import type { Segment, StageState, Sprint } from "../../worker/stage-protocol";
import { synth } from "../audio/synth";
export class RoomStage extends EventTarget {
  state: StageState = { segments: [], sprint: null };
  offset = 0;
  private chime?: number;
  receive(packet: Record<string, unknown>) {
    switch (packet.type) {
      case "stage:snapshot":
        this.state = packet.stage as StageState;
        break;
      case "blueprint:stroke":
        this.state.segments = [
          ...this.state.segments,
          packet.segment as Segment,
        ].slice(-192);
        break;
      case "blueprint:undo":
        this.state.segments = this.state.segments.filter(
          (s) => s.id !== packet.id || s.owner !== packet.owner,
        );
        break;
      case "blueprint:clear":
        this.state.segments = [];
        break;
      case "sprint:state":
        this.state.sprint = packet.sprint as Sprint;
        break;
      default:
        return;
    }
    if (typeof packet.now === "number") {
      this.offset = packet.now - Date.now();
      this.scheduleChime();
    }
    this.dispatchEvent(new Event("change"));
  }
  clock() {
    const sprint = this.state.sprint;
    if (!sprint) return null;
    const focus = sprint.minutes * 60000;
    const elapsed =
      Math.max(0, Date.now() + this.offset - sprint.startedAt) % (focus * 1.2);
    return {
      phase: elapsed < focus ? "Focus" : "Break",
      remaining: Math.ceil((elapsed < focus ? focus : focus * 1.2) - elapsed),
    };
  }
  private scheduleChime() {
    window.clearTimeout(this.chime);
    const clock = this.clock();
    if (clock)
      this.chime = window.setTimeout(() => {
        synth.chessCheck();
        this.scheduleChime();
      }, clock.remaining + 5);
  }
  reset() {
    window.clearTimeout(this.chime);
    this.state = { segments: [], sprint: null };
    this.offset = 0;
    this.dispatchEvent(new Event("leave"));
  }
}
