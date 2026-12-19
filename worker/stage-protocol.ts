export const pens = ["cyan", "mint", "chalk", "eraser"] as const;
export type Pen = (typeof pens)[number];
export const shapeKinds = ["line", "arrow", "rect", "circle", "text", "sticky"] as const;
export type ShapeKind = (typeof shapeKinds)[number];
export const blueprintTemplates = ["grid", "mindmap", "compare", "pictionary"] as const;
export type BlueprintTemplate = (typeof blueprintTemplates)[number];

export interface Segment {
  id: string;
  owner: string;
  pen: Pen;
  points: number[];
  seq?: number;
}
export interface BlueprintShape {
  id: string;
  owner: string;
  kind: ShapeKind;
  pen: Exclude<Pen, "eraser">;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  text?: string;
  seq?: number;
}
export interface Sprint {
  minutes: 25 | 50;
  startedAt: number;
}
export interface StageState {
  segments: Segment[];
  shapes?: BlueprintShape[];
  template?: BlueprintTemplate;
  sprint: Sprint | null;
}
export function emptyStage(): StageState {
  return { segments: [], shapes: [], template: "grid", sprint: null };
}
function isValidCoord(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1024;
}
function nextStageSeq(state: StageState): number {
  let maxSeq = 0;
  for (const s of state.segments) if (typeof s.seq === "number" && s.seq > maxSeq) maxSeq = s.seq;
  for (const sh of state.shapes ?? []) if (typeof sh.seq === "number" && sh.seq > maxSeq) maxSeq = sh.seq;
  return maxSeq + 1;
}
export function updateStage(
  state: StageState,
  data: Record<string, unknown>,
  owner: string,
  now: number,
) {
  state.shapes ??= [];
  state.template ??= "grid";

  if (
    data.type === "sprint:start" &&
    (data.minutes === 25 || data.minutes === 50)
  ) {
    state.sprint = { minutes: data.minutes, startedAt: now };
    return { type: "sprint:state", sprint: state.sprint, now };
  }
  if (data.type === "blueprint:clear") {
    state.segments = [];
    state.shapes = [];
    return { type: data.type };
  }
  if (
    data.type === "blueprint:template" &&
    typeof data.template === "string" &&
    blueprintTemplates.includes(data.template as BlueprintTemplate)
  ) {
    state.template = data.template as BlueprintTemplate;
    return { type: data.type, template: state.template };
  }
  if (data.type === "blueprint:undo") {
    let lastSegIdx = -1;
    let lastSegSeq = -1;
    for (let i = state.segments.length - 1; i >= 0; i--) {
      if (state.segments[i].owner === owner) {
        lastSegIdx = i;
        lastSegSeq = state.segments[i].seq ?? i;
        break;
      }
    }
    let lastShapeIdx = -1;
    let lastShapeSeq = -1;
    for (let i = state.shapes.length - 1; i >= 0; i--) {
      if (state.shapes[i].owner === owner) {
        lastShapeIdx = i;
        lastShapeSeq = state.shapes[i].seq ?? i;
        break;
      }
    }
    if (lastSegIdx === -1 && lastShapeIdx === -1) return null;
    if (lastShapeIdx !== -1 && (lastSegIdx === -1 || lastShapeSeq > lastSegSeq)) {
      const id = state.shapes[lastShapeIdx].id;
      state.shapes = state.shapes.filter((s) => s.owner !== owner || s.id !== id);
      return { type: data.type, id, owner, kind: "shape" };
    }
    const id = state.segments[lastSegIdx].id;
    state.segments = state.segments.filter(
      (s) => s.owner !== owner || s.id !== id,
    );
    return { type: data.type, id, owner };
  }
  if (data.type === "blueprint:shape") {
    if (
      typeof data.id !== "string" ||
      !/^[a-zA-Z0-9-]{1,40}$/.test(data.id) ||
      !shapeKinds.includes(data.kind as ShapeKind) ||
      !pens.includes(data.pen as Pen) ||
      data.pen === "eraser" ||
      !isValidCoord(data.x1) ||
      !isValidCoord(data.y1) ||
      !isValidCoord(data.x2) ||
      !isValidCoord(data.y2)
    ) {
      return null;
    }
    const cleanText =
      typeof data.text === "string"
        ? data.text.replace(/\r/g, "").trim().slice(0, 140)
        : undefined;
    if ((data.kind === "text" || data.kind === "sticky") && !cleanText) return null;
    const shape: BlueprintShape = {
      id: data.id,
      owner,
      kind: data.kind as ShapeKind,
      pen: data.pen as Exclude<Pen, "eraser">,
      x1: data.x1,
      y1: data.y1,
      x2: data.x2,
      y2: data.y2,
      ...(cleanText ? { text: cleanText } : {}),
      seq: nextStageSeq(state),
    };
    state.shapes = [...state.shapes, shape].slice(-128);
    return { type: data.type, shape };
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
    !data.points.every((n) => isValidCoord(n))
  )
    return null;
  const segment: Segment = {
    id: data.id,
    owner,
    pen: data.pen as Pen,
    points: data.points,
    seq: nextStageSeq(state),
  };
  state.segments = [...state.segments, segment].slice(-192);
  return { type: data.type, segment };
}
