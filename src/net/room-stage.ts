import type { BlueprintShape, BlueprintTemplate, Segment, StageState, Sprint } from "../../worker/stage-protocol";
import { synth } from "../audio/synth";
export class RoomStage extends EventTarget {
  state: StageState = { segments: [], shapes: [], template: "grid", sprint: null };
  offset = 0;
  private chime?: number;
  receive(packet: Record<string, unknown>) {
    switch (packet.type) {
      case "stage:snapshot": {
        const snap = packet.stage as StageState;
        this.state = {
          segments: Array.isArray(snap?.segments) ? snap.segments : [],
          shapes: Array.isArray(snap?.shapes) ? snap.shapes : [],
          template: snap?.template ?? "grid",
          sprint: snap?.sprint ?? null,
        };
        break;
      }
      case "blueprint:stroke":
        this.state.segments = [
          ...this.state.segments,
          packet.segment as Segment,
        ].slice(-192);
        break;
      case "blueprint:shape":
        this.state.shapes = [
          ...(this.state.shapes ?? []),
          packet.shape as BlueprintShape,
        ].slice(-128);
        break;
      case "blueprint:template":
        this.state.template = (packet.template as BlueprintTemplate) ?? "grid";
        break;
      case "blueprint:undo":
        if (packet.kind === "shape") {
          this.state.shapes = (this.state.shapes ?? []).filter(
            (s) => s.id !== packet.id || s.owner !== packet.owner,
          );
        } else {
          this.state.segments = this.state.segments.filter(
            (s) => s.id !== packet.id || s.owner !== packet.owner,
          );
        }
        break;
      case "blueprint:clear":
        this.state.segments = [];
        this.state.shapes = [];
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
    this.state = { segments: [], shapes: [], template: "grid", sprint: null };
    this.offset = 0;
    this.dispatchEvent(new Event("leave"));
  }
}
