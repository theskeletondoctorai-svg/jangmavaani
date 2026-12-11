export const pens = ["cyan", "mint", "chalk", "eraser"] as const;
export type Pen = (typeof pens)[number];
export interface Segment {
  id: string;
  owner: string;
  pen: Pen;
  points: number[];
}
export interface Sprint {
  minutes: 25 | 50;
  startedAt: number;
}
export interface StageState {
  segments: Segment[];
  sprint: Sprint | null;
}
export function emptyStage(): StageState {
  return { segments: [], sprint: null };
}
export function updateStage(
  state: StageState,
  data: Record<string, unknown>,
  owner: string,
  now: number,
) {
  if (
    data.type === "sprint:start" &&
    (data.minutes === 25 || data.minutes === 50)
  ) {
    state.sprint = { minutes: data.minutes, startedAt: now };
    return { type: "sprint:state", sprint: state.sprint, now };
  }
  if (data.type === "blueprint:clear") {
    state.segments = [];
    return { type: data.type };
  }
  if (data.type === "blueprint:undo") {
    const id = state.segments
      .slice()
      .reverse()
      .find((s) => s.owner === owner)?.id;
    if (!id) return null;
    state.segments = state.segments.filter(
      (s) => s.owner !== owner || s.id !== id,
    );
    return { type: data.type, id, owner };
  }
  if (
    data.type !== "blueprint:stroke" ||
    typeof data.id !== "string" ||
    !/^[a-zA-Z0-9-]{1,40}$/.test(data.id) ||
    !pens.includes(data.pen as Pen) ||
    !Array.isArray(data.points) ||
    data.points.length < 4 ||
    data.points.length > 48 ||
    data.points.length % 2 ||
    !data.points.every((n) => Number.isInteger(n) && n >= 0 && n <= 1024)
  )
    return null;
  const segment: Segment = {
    id: data.id,
    owner,
    pen: data.pen as Pen,
    points: data.points,
  };
  state.segments = [...state.segments, segment].slice(-192);
  return { type: data.type, segment };
}
