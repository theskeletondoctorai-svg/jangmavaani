import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type Sdf2D = (x: number, y: number) => number;

export const sdfCircle = (cx: number, cy: number, r: number): Sdf2D => (x, y) =>
  Math.hypot(x - cx, y - cy) - r;

export const sdfRoundedBox = (
  cx: number,
  cy: number,
  hx: number,
  hy: number,
  r: number
): Sdf2D => (x, y) => {
  const qx = Math.abs(x - cx) - hx + r;
  const qy = Math.abs(y - cy) - hy + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};

export const sdfCapsule = (
  ax: number,
  ay: number,
  bx: number,
  by: number,
  r: number
): Sdf2D => {
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay || 1e-6;
  return (x, y) => {
    const pax = x - ax;
    const pay = y - ay;
    const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / denom));
    return Math.hypot(pax - bax * h, pay - bay * h) - r;
  };
};

/** Polynomial smooth union for organic machined fillets (in mm) */
export const sdfSmoothUnion = (k: number, ...shapes: Sdf2D[]): Sdf2D => (x, y) => {
  let d = shapes[0](x, y);
  for (let i = 1; i < shapes.length; i++) {
    const b = shapes[i](x, y);
    const h = Math.max(k - Math.abs(d - b), 0) / k;
    d = Math.min(d, b) - h * h * k * 0.25;
  }
  return d;
};

/**
 * Traces the 0-isocontour of a 2D SDF via Marching Squares with linear edge interpolation,
 * returning ordered closed loops as THREE.Path / THREE.Shape.
 */
export function traceSdfShape(
  sdf: Sdf2D,
  halfExtent: number,
  gridRes = 96,
  holeSdfs: Sdf2D[] = []
): THREE.Shape {
  const outer = extractLargestLoop(sdf, halfExtent, gridRes);
  const shape = new THREE.Shape();
  if (outer.length > 2) {
    shape.moveTo(outer[0][0], outer[0][1]);
    for (let i = 1; i < outer.length; i++) {
      shape.lineTo(outer[i][0], outer[i][1]);
    }
    shape.closePath();
  } else {
    shape.absarc(0, 0, halfExtent * 0.8, 0, Math.PI * 2, false);
  }

  for (const holeSdf of holeSdfs) {
    const loop = extractLargestLoop(holeSdf, halfExtent, Math.max(48, Math.floor(gridRes * 0.65)));
    if (loop.length > 2) {
      const path = new THREE.Path();
      path.moveTo(loop[0][0], loop[0][1]);
      for (let i = 1; i < loop.length; i++) {
        path.lineTo(loop[i][0], loop[i][1]);
      }
      path.closePath();
      shape.holes.push(path);
    }
  }
  return shape;
}

function extractLargestLoop(
  sdf: Sdf2D,
  halfExtent: number,
  res: number
): Array<[number, number]> {
  const step = (halfExtent * 2) / res;
  const field = new Float32Array((res + 1) * (res + 1));
  for (let iy = 0; iy <= res; iy++) {
    const y = -halfExtent + iy * step;
    for (let ix = 0; ix <= res; ix++) {
      const x = -halfExtent + ix * step;
      field[iy * (res + 1) + ix] = sdf(x, y);
    }
  }

  type Seg = [[number, number], [number, number]];
  const segments: Seg[] = [];

  const interp = (x1: number, y1: number, v1: number, x2: number, y2: number, v2: number): [number, number] => {
    const t = Math.abs(v2 - v1) < 1e-7 ? 0.5 : -v1 / (v2 - v1);
    return [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t];
  };

  // Edge table for marching squares (0=bottom, 1=right, 2=top, 3=left)
  const cases: Record<number, Array<[number, number]>> = {
    1: [[3, 0]],
    2: [[0, 1]],
    3: [[3, 1]],
    4: [[1, 2]],
    5: [[3, 0], [1, 2]],
    6: [[0, 2]],
    7: [[3, 2]],
    8: [[2, 3]],
    9: [[2, 0]],
    10: [[0, 1], [2, 3]],
    11: [[2, 1]],
    12: [[1, 3]],
    13: [[1, 0]],
    14: [[0, 3]],
  };

  for (let iy = 0; iy < res; iy++) {
    const y0 = -halfExtent + iy * step;
    const y1 = y0 + step;
    for (let ix = 0; ix < res; ix++) {
      const x0 = -halfExtent + ix * step;
      const x1 = x0 + step;
      const v0 = field[iy * (res + 1) + ix]; // BL
      const v1 = field[iy * (res + 1) + ix + 1]; // BR
      const v2 = field[(iy + 1) * (res + 1) + ix + 1]; // TR
      const v3 = field[(iy + 1) * (res + 1) + ix]; // TL

      const mask =
        (v0 < 0 ? 1 : 0) |
        (v1 < 0 ? 2 : 0) |
        (v2 < 0 ? 4 : 0) |
        (v3 < 0 ? 8 : 0);

      const pairs = cases[mask];
      if (!pairs) continue;

      const edgePt = (e: number): [number, number] => {
        if (e === 0) return interp(x0, y0, v0, x1, y0, v1);
        if (e === 1) return interp(x1, y0, v1, x1, y1, v2);
        if (e === 2) return interp(x1, y1, v2, x0, y1, v3);
        return interp(x0, y1, v3, x0, y0, v0);
      };

      for (const [eA, eB] of pairs) {
        segments.push([edgePt(eA), edgePt(eB)]);
      }
    }
  }

  if (segments.length === 0) return [];

  // Chain segments into closed loops by snapped vertex key
  const keyOf = (p: [number, number]) =>
    `${Math.round(p[0] * 1000)}_${Math.round(p[1] * 1000)}`;

  const adj = new Map<string, number[]>();
  segments.forEach((seg, idx) => {
    const k0 = keyOf(seg[0]);
    const k1 = keyOf(seg[1]);
    if (!adj.has(k0)) adj.set(k0, []);
    if (!adj.has(k1)) adj.set(k1, []);
    adj.get(k0)!.push(idx);
    adj.get(k1)!.push(idx);
  });

  const used = new Uint8Array(segments.length);
  let bestLoop: Array<[number, number]> = [];

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const loop: Array<[number, number]> = [segments[i][0], segments[i][1]];
    let currKey = keyOf(segments[i][1]);

    while (true) {
      const candidates = adj.get(currKey);
      if (!candidates) break;
      let nextIdx = -1;
      for (const c of candidates) {
        if (!used[c]) {
          nextIdx = c;
          break;
        }
      }
      if (nextIdx === -1) break;
      used[nextIdx] = 1;
      const seg = segments[nextIdx];
      const nextPt = keyOf(seg[0]) === currKey ? seg[1] : seg[0];
      loop.push(nextPt);
      currKey = keyOf(nextPt);
    }

    if (loop.length > bestLoop.length) {
      bestLoop = loop;
    }
  }

  return simplifyLoop(bestLoop, 0.03);
}

function simplifyLoop(pts: Array<[number, number]>, minStep: number): Array<[number, number]> {
  if (pts.length < 4) return pts;
  const out: Array<[number, number]> = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const prev = out[out.length - 1];
    if (Math.hypot(pts[i][0] - prev[0], pts[i][1] - prev[1]) >= minStep) {
      out.push(pts[i]);
    }
  }
  return out;
}

/**
 * Builds an extruded SDF plate with 0.05 mm polished bevels, centered in XY and resting in Z.
 */
export function buildBeveledPlateGeometry(
  shape: THREE.Shape,
  depthMm: number
): THREE.BufferGeometry {
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: depthMm,
    bevelEnabled: true,
    bevelSize: 0.05,
    bevelThickness: 0.05,
    bevelSegments: 3,
    curveSegments: 36,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, -depthMm * 0.5, 0);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a LatheGeometry from a counter-clockwise (bottom-to-top) profile,
 * welding seam vertices so normals interpolate smoothly with zero vertical seam.
 */
export function buildSmoothLathe(
  profileCCW: Array<[number, number]>,
  segments = 72
): THREE.BufferGeometry {
  const points = profileCCW.map(([r, y]) => new THREE.Vector2(Math.max(0.001, r), y));
  const raw = new THREE.LatheGeometry(points, segments);
  const welded = mergeVertices(raw, 1e-4);
  raw.dispose();
  welded.computeVertexNormals();
  return welded;
}

/**
 * Builds the 5 procedural parts of the Jangamavaani Acoustic Transceiver / Precision Dial (in mm).
 */
export function createTransceiverGeometries() {
  // 1. Machined Chassis Plate (outer base: ~38 mm footprint with sculpted acoustic mounting lugs)
  const chassisSdf = sdfSmoothUnion(
    2.4,
    sdfRoundedBox(0, 0, 15.5, 13.5, 5.2),
    sdfCapsule(-17, 0, 17, 0, 5.4),
    sdfCircle(0, 0, 15.8)
  );
  const chassisHole = sdfCircle(0, 0, 8.2);
  const chassisShape = traceSdfShape(chassisSdf, 23, 96, [chassisHole]);
  const chassisGeo = buildBeveledPlateGeometry(chassisShape, 3.6);

  // 2. Internal Acoustic Resonator Core + Copper Coil Housing (CCW bottom-to-top Lathe)
  const coreGeo = buildSmoothLathe(
    [
      [0.01, -2.2],
      [7.4, -2.2],
      [7.8, -1.6],
      [7.8, -0.4],
      [6.4, 0.2],
      [6.4, 1.4],
      [8.2, 2.0],
      [8.2, 3.0],
      [5.2, 3.4],
      [3.4, 4.1],
      [0.01, 4.1],
    ],
    64
  );

  // 3. Acoustic Grille & Stepped Precision Bezel Ring (CCW Lathe)
  const bezelGeo = buildSmoothLathe(
    [
      [10.2, -0.6],
      [14.8, -0.6],
      [15.2, 0.0],
      [15.2, 2.4],
      [14.4, 3.1],
      [11.4, 3.1],
      [10.6, 2.2],
      [10.2, 0.2],
      [10.2, -0.6],
    ],
    80
  );

  // 4. Knurled Frequency Dial Ring (SDF ring + radial knurl ribs extruded with 0.05 mm bevels)
  const dialLugs: Sdf2D[] = [sdfCircle(0, 0, 13.4)];
  const teeth = 28;
  for (let i = 0; i < teeth; i++) {
    const a = (i / teeth) * Math.PI * 2;
    dialLugs.push(sdfCircle(Math.cos(a) * 13.6, Math.sin(a) * 13.6, 0.68));
  }
  const dialSdf = sdfSmoothUnion(0.35, ...dialLugs);
  const dialHole = sdfCircle(0, 0, 10.6);
  const dialShape = traceSdfShape(dialSdf, 16, 104, [dialHole]);
  const dialGeo = buildBeveledPlateGeometry(dialShape, 2.2);

  // 5. Optical Glass Lens Dome (CCW bottom-to-top profile for clean outward normals)
  const lensPts: Array<[number, number]> = [[0.01, 0.0]];
  const domeR = 10.4;
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const r = domeR * (1 - t * 0.999);
    const y = Math.cos((1 - t) * Math.PI * 0.38) * 2.1 - 0.6;
    if (i === 0) {
      lensPts.push([domeR, -0.35]);
      lensPts.push([domeR, 0.15]);
    } else {
      lensPts.push([Math.max(0.01, r), y]);
    }
  }
  // Ensure strict CCW bottom-to-top ordering
  const lensCCW: Array<[number, number]> = [
    [0.01, -0.45],
    [10.35, -0.45],
    [10.45, -0.1],
    [10.2, 0.45],
    [9.1, 1.05],
    [7.2, 1.55],
    [4.6, 1.92],
    [2.1, 2.12],
    [0.01, 2.18],
  ];
  void lensPts;
  const lensGeo = buildSmoothLathe(lensCCW, 72);

  // Index Pip (tiny 1.2 mm brass marker embedded in dial)
  const pipShape = traceSdfShape(sdfCapsule(0, 0, 0, 2.1, 0.42), 3, 32);
  const pipGeo = buildBeveledPlateGeometry(pipShape, 0.55);

  return {
    chassisGeo,
    coreGeo,
    bezelGeo,
    dialGeo,
    lensGeo,
    pipGeo,
  };
}
