import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Color, PieceSymbol, Square } from 'chess.js';

export type CameraPreset = '3d' | 'top' | 'flip';

export interface ChessBoardSquareState {
  square: Square;
  type: PieceSymbol;
  color: Color;
}

export interface ChessMoveVisual {
  from: Square;
  to: Square;
  piece: PieceSymbol;
  color: Color;
}

export interface Chess3DCallbacks {
  onSquareTap: (square: Square) => void;
}

interface PieceMeshRecord {
  group: THREE.Group;
  square: Square;
  type: PieceSymbol;
  color: Color;
  baseY: number;
}

interface ActiveMoveAnim {
  record: PieceMeshRecord;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startTime: number;
  duration: number;
}

const SQUARE_SIZE = 1.0;
const BOARD_HALF = 4 * SQUARE_SIZE;
const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;

export function squareToWorld(square: Square): THREE.Vector3 {
  const fileIdx = square.charCodeAt(0) - 97; // 0..7 (a..h)
  const rankIdx = Number(square[1]) - 1; // 0..7 (1..8)
  const x = (fileIdx - 3.5) * SQUARE_SIZE;
  const z = (3.5 - rankIdx) * SQUARE_SIZE;
  return new THREE.Vector3(x, 0.04, z);
}

function createCoordinateTexture(label: string, colorHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 64, 64);
    ctx.fillStyle = colorHex;
    ctx.font = '600 28px "JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 32, 32);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createLatheProfile(points: Array<[number, number]>): THREE.LatheGeometry {
  const vectors = points.map(([r, y]) => new THREE.Vector2(r, y));
  return new THREE.LatheGeometry(vectors, 24);
}

function buildPieceGeometries(): Record<PieceSymbol, THREE.BufferGeometry[]> {
  const pawn = [
    createLatheProfile([
      [0.0, 0.0],
      [0.34, 0.0],
      [0.34, 0.07],
      [0.27, 0.13],
      [0.21, 0.18],
      [0.14, 0.42],
      [0.19, 0.48],
      [0.11, 0.54],
      [0.17, 0.68],
      [0.15, 0.78],
      [0.06, 0.84],
      [0.0, 0.86],
    ]),
  ];

  const rook = [
    createLatheProfile([
      [0.0, 0.0],
      [0.37, 0.0],
      [0.37, 0.08],
      [0.29, 0.16],
      [0.23, 0.24],
      [0.2, 0.68],
      [0.28, 0.76],
      [0.28, 0.96],
      [0.2, 0.96],
      [0.2, 0.88],
      [0.0, 0.88],
    ]),
  ];

  const bishop = [
    createLatheProfile([
      [0.0, 0.0],
      [0.36, 0.0],
      [0.36, 0.08],
      [0.28, 0.15],
      [0.18, 0.24],
      [0.13, 0.56],
      [0.22, 0.64],
      [0.17, 0.84],
      [0.12, 0.98],
      [0.05, 1.07],
      [0.06, 1.13],
      [0.0, 1.16],
    ]),
  ];

  const queen = [
    createLatheProfile([
      [0.0, 0.0],
      [0.39, 0.0],
      [0.39, 0.08],
      [0.31, 0.16],
      [0.22, 0.28],
      [0.15, 0.72],
      [0.25, 0.84],
      [0.21, 0.94],
      [0.27, 1.12],
      [0.16, 1.2],
      [0.08, 1.28],
      [0.0, 1.32],
    ]),
  ];

  const kingBase = createLatheProfile([
    [0.0, 0.0],
    [0.4, 0.0],
    [0.4, 0.09],
    [0.32, 0.17],
    [0.23, 0.3],
    [0.16, 0.82],
    [0.27, 0.94],
    [0.22, 1.04],
    [0.27, 1.22],
    [0.12, 1.28],
    [0.0, 1.29],
  ]);
  const crossV = new THREE.BoxGeometry(0.07, 0.22, 0.07);
  crossV.translate(0, 1.38, 0);
  const crossH = new THREE.BoxGeometry(0.18, 0.06, 0.07);
  crossH.translate(0, 1.4, 0);
  const king = [kingBase, crossV, crossH];

  const knightBase = createLatheProfile([
    [0.0, 0.0],
    [0.37, 0.0],
    [0.37, 0.08],
    [0.29, 0.16],
    [0.22, 0.24],
    [0.0, 0.24],
  ]);
  // Sculpted beveled equine Staunton profile in XY, extruded along Z then oriented toward -Z for White
  const knightShape = new THREE.Shape();
  knightShape.moveTo(-0.18, 0.0);
  knightShape.lineTo(0.20, 0.0);
  knightShape.bezierCurveTo(0.24, 0.18, 0.14, 0.34, 0.19, 0.50);
  knightShape.bezierCurveTo(0.32, 0.54, 0.34, 0.62, 0.25, 0.67);
  knightShape.lineTo(0.11, 0.72);
  knightShape.lineTo(0.06, 0.85);
  knightShape.lineTo(-0.02, 0.77);
  knightShape.lineTo(-0.10, 0.86);
  knightShape.lineTo(-0.13, 0.74);
  knightShape.bezierCurveTo(-0.27, 0.54, -0.28, 0.24, -0.18, 0.0);

  const knightSilhouette = new THREE.ExtrudeGeometry(knightShape, {
    depth: 0.16,
    bevelEnabled: true,
    bevelThickness: 0.032,
    bevelSize: 0.028,
    bevelSegments: 3,
    curveSegments: 10,
  });
  knightSilhouette.translate(0, 0, -0.08);
  knightSilhouette.rotateY(Math.PI / 2);
  knightSilhouette.translate(0, 0.22, 0);
  knightSilhouette.computeVertexNormals();
  const knight = [knightBase, knightSilhouette];

  return { p: pawn, r: rook, n: knight, b: bishop, q: queen, k: king };
}

function createStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x0b111b);

  const overheadGeo = new THREE.BoxGeometry(10, 0.4, 10);
  const overheadMat = new THREE.MeshBasicMaterial({ color: 0xeaf4ff });
  const overhead = new THREE.Mesh(overheadGeo, overheadMat);
  overhead.position.set(0, 6, 0);

  const cyanPanelGeo = new THREE.BoxGeometry(0.4, 5, 10);
  const cyanPanelMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const cyanPanel = new THREE.Mesh(cyanPanelGeo, cyanPanelMat);
  cyanPanel.position.set(-7, 2.5, 0);

  const mintPanelGeo = new THREE.BoxGeometry(0.4, 5, 10);
  const mintPanelMat = new THREE.MeshBasicMaterial({ color: 0x00f0a0 });
  const mintPanel = new THREE.Mesh(mintPanelGeo, mintPanelMat);
  mintPanel.position.set(7, 2.5, 0);

  const frontFillGeo = new THREE.BoxGeometry(8, 3, 0.4);
  const frontFillMat = new THREE.MeshBasicMaterial({ color: 0x64748b });
  const frontFill = new THREE.Mesh(frontFillGeo, frontFillMat);
  frontFill.position.set(0, 2, 7);

  envScene.add(overhead, cyanPanel, mintPanel, frontFill);
  const rt = pmrem.fromScene(envScene, 0.04);
  overheadGeo.dispose();
  overheadMat.dispose();
  cyanPanelGeo.dispose();
  cyanPanelMat.dispose();
  mintPanelGeo.dispose();
  mintPanelMat.dispose();
  frontFillGeo.dispose();
  frontFillMat.dispose();
  pmrem.dispose();
  return rt.texture;
}

export class Chess3DArena {
  private container: HTMLElement;
  private callbacks: Chess3DCallbacks;
  private moveArc = new THREE.Line(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.42 })
  );
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private controls: OrbitControls;
  private boardGroup = new THREE.Group();
  private piecesGroup = new THREE.Group();
  private markersGroup = new THREE.Group();

  private squareMeshes = new Map<Square, THREE.Mesh>();
  private squareBaseColors = new Map<Square, number>();
  private pieceRecords = new Map<Square, PieceMeshRecord>();
  private legalRingMeshes: THREE.Mesh[] = [];
  private checkRing: THREE.Mesh;

  private pieceGeos: Record<PieceSymbol, THREE.BufferGeometry[]>;
  private dotGeo: THREE.CircleGeometry;
  private captureRingGeo: THREE.RingGeometry;
  private collarGeo: THREE.TorusGeometry;
  private squareGeo: THREE.BoxGeometry;

  private whiteMat: THREE.MeshStandardMaterial;
  private blackMat: THREE.MeshStandardMaterial;
  private whiteCollarMat: THREE.MeshStandardMaterial;
  private blackCollarMat: THREE.MeshStandardMaterial;
  private legalMat: THREE.MeshBasicMaterial;
  private captureMat: THREE.MeshBasicMaterial;
  private checkMat: THREE.MeshBasicMaterial;
  private disposableTextures: THREE.Texture[] = [];
  private disposableMaterials: THREE.Material[] = [];
  private disposableGeos: THREE.BufferGeometry[] = [];

  private selectedSquare: Square | null = null;
  private lastMove: { from: Square; to: Square } | null = null;
  private checkSquare: Square | null = null;
  private activeAnim: ActiveMoveAnim | null = null;

  private perspective: Color = 'w';
  private isTopDown = false;
  private cameraGoalPos: THREE.Vector3 | null = null;
  private cameraGoalTarget = new THREE.Vector3(0, 0, 0);

  private rafId: number | null = null;
  private disposed = false;
  private paused = false;
  private reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  private pointerDownPos: { x: number; y: number; id: number } | null = null;
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private resizeObserver: ResizeObserver;

  constructor(container: HTMLElement, callbacks: Chess3DCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.scene.add(this.moveArc);
    this.scene.background = new THREE.Color(0x06080b);

    const width = Math.max(container.clientWidth, 300);
    const height = Math.max(container.clientHeight, 280);

    this.camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 60);
    this.camera.position.set(0, 7.8, 7.6);
    this.updateResponsiveFov(width, height);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    this.container.replaceChildren(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = 6.4;
    this.controls.maxDistance = 14.5;
    this.controls.minPolarAngle = 0.06;
    this.controls.maxPolarAngle = Math.PI * 0.44;
    this.controls.target.set(0, 0, 0);

    // Studio key + rim lighting + baked PMREM reflections
    const envTex = createStudioEnvironment(this.renderer);
    this.scene.environment = envTex;
    this.disposableTextures.push(envTex);

    const ambient = new THREE.AmbientLight(0xdce8f8, 0.84);
    const keyLight = new THREE.DirectionalLight(0xf8fbff, 1.75);
    keyLight.position.set(5, 11, 6);
    const cyanRim = new THREE.DirectionalLight(0x38bdf8, 0.78);
    cyanRim.position.set(-7, 5, -6);
    const mintRim = new THREE.DirectionalLight(0x00f0a0, 0.65);
    mintRim.position.set(7, 4, -7);
    this.scene.add(ambient, keyLight, cyanRim, mintRim);

    this.whiteMat = new THREE.MeshStandardMaterial({
      color: 0xe6edf6,
      metalness: 0.58,
      roughness: 0.24,
      envMapIntensity: 1.25,
    });
    this.blackMat = new THREE.MeshStandardMaterial({
      color: 0x252f42,
      metalness: 0.46,
      roughness: 0.28,
      envMapIntensity: 1.35,
    });
    this.whiteCollarMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.56,
      metalness: 0.4,
      roughness: 0.28,
    });
    this.blackCollarMat = new THREE.MeshStandardMaterial({
      color: 0x00f0a0,
      emissive: 0x00f0a0,
      emissiveIntensity: 0.62,
      metalness: 0.4,
      roughness: 0.28,
    });

    this.legalMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
    });
    this.captureMat = new THREE.MeshBasicMaterial({
      color: 0x00f0a0,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
    });
    this.checkMat = new THREE.MeshBasicMaterial({
      color: 0xe5484d,
      transparent: true,
      opacity: 0.94,
      side: THREE.DoubleSide,
    });

    this.pieceGeos = buildPieceGeometries();
    this.dotGeo = new THREE.CircleGeometry(0.16, 24);
    this.dotGeo.rotateX(-Math.PI / 2);
    this.captureRingGeo = new THREE.RingGeometry(0.41, 0.485, 32);
    this.captureRingGeo.rotateX(-Math.PI / 2);
    this.collarGeo = new THREE.TorusGeometry(0.32, 0.026, 10, 24);
    this.collarGeo.rotateX(Math.PI / 2);
    this.squareGeo = new THREE.BoxGeometry(SQUARE_SIZE * 0.985, 0.08, SQUARE_SIZE * 0.985);

    this.checkRing = new THREE.Mesh(new THREE.RingGeometry(0.41, 0.495, 32), this.checkMat);
    this.checkRing.geometry.rotateX(-Math.PI / 2);
    this.checkRing.position.y = 0.059;
    this.checkRing.visible = false;
    this.disposableGeos.push(this.checkRing.geometry);
    this.markersGroup.add(this.checkRing);

    this.buildBoard();
    this.scene.add(this.boardGroup, this.piecesGroup, this.markersGroup);

    this.bindEvents();
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);
    this.startLoop();
  }

  private buildBoard(): void {
    const chassisGeo = new THREE.BoxGeometry(8.92, 0.28, 8.92);
    const chassisMat = new THREE.MeshStandardMaterial({
      color: 0x090d14,
      metalness: 0.65,
      roughness: 0.42,
    });
    const chassis = new THREE.Mesh(chassisGeo, chassisMat);
    chassis.position.y = -0.14;
    this.boardGroup.add(chassis);

    const trimGeo = new THREE.BoxGeometry(9.0, 0.04, 9.0);
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.14,
      metalness: 0.7,
      roughness: 0.35,
    });
    const trim = new THREE.Mesh(trimGeo, trimMat);
    trim.position.y = -0.26;
    this.boardGroup.add(trim);
    this.disposableGeos.push(chassisGeo, trimGeo);
    this.disposableMaterials.push(chassisMat, trimMat);

    for (let rank = 0; rank < 8; rank++) {
      for (let file = 0; file < 8; file++) {
        const isLight = (rank + file) % 2 === 1;
        const baseColor = isLight ? 0x263245 : 0x0e141f;
        const mat = new THREE.MeshStandardMaterial({
          color: baseColor,
          metalness: isLight ? 0.32 : 0.24,
          roughness: isLight ? 0.42 : 0.56,
        });
        const mesh = new THREE.Mesh(this.squareGeo, mat);
        const sq = `${FILES[file]}${rank + 1}` as Square;
        const pos = squareToWorld(sq);
        mesh.position.set(pos.x, 0, pos.z);
        mesh.userData.square = sq;
        this.boardGroup.add(mesh);
        this.squareMeshes.set(sq, mesh);
        this.squareBaseColors.set(sq, baseColor);
        this.disposableMaterials.push(mat);
      }
    }

    // Coordinate decals along bottom/left rim
    const decalGeo = new THREE.PlaneGeometry(0.32, 0.32);
    decalGeo.rotateX(-Math.PI / 2);
    this.disposableGeos.push(decalGeo);

    for (let i = 0; i < 8; i++) {
      const fTex = createCoordinateTexture(FILES[i], '#7dd3fc');
      const fMat = new THREE.MeshBasicMaterial({ map: fTex, transparent: true, opacity: 0.68 });
      const fMesh = new THREE.Mesh(decalGeo, fMat);
      fMesh.position.set((i - 3.5) * SQUARE_SIZE, 0.005, BOARD_HALF + 0.24);
      this.boardGroup.add(fMesh);

      const rTex = createCoordinateTexture(String(i + 1), '#5eead4');
      const rMat = new THREE.MeshBasicMaterial({ map: rTex, transparent: true, opacity: 0.68 });
      const rMesh = new THREE.Mesh(decalGeo, rMat);
      rMesh.position.set(-BOARD_HALF - 0.24, 0.005, (3.5 - i) * SQUARE_SIZE);
      this.boardGroup.add(rMesh);

      this.disposableTextures.push(fTex, rTex);
      this.disposableMaterials.push(fMat, rMat);
    }
  }

  private createPieceGroup(type: PieceSymbol, color: Color): THREE.Group {
    const group = new THREE.Group();
    const mat = color === 'w' ? this.whiteMat : this.blackMat;
    const collarMat = color === 'w' ? this.whiteCollarMat : this.blackCollarMat;

    for (const geo of this.pieceGeos[type]) {
      const mesh = new THREE.Mesh(geo, mat);
      group.add(mesh);
    }

    const collar = new THREE.Mesh(this.collarGeo, collarMat);
    collar.position.y = 0.095;
    group.add(collar);

    if (type === 'n') {
      group.rotation.y = color === 'w' ? 0 : Math.PI;
    }

    return group;
  }

  syncBoard(
    squares: ChessBoardSquareState[],
    options?: {
      lastMove?: { from: Square; to: Square } | null;
      checkSquare?: Square | null;
      animateMove?: ChessMoveVisual | null;
    }
  ): void {
    if (this.disposed) return;

    this.lastMove = options?.lastMove ?? null;
    this.moveArc.visible = Boolean(this.lastMove);
    if (this.lastMove) {
      const start=squareToWorld(this.lastMove.from), end=squareToWorld(this.lastMove.to);
      start.y+=0.25; end.y+=0.25;
      const apex=start.clone().lerp(end,0.5); apex.y+=start.distanceTo(end)*0.35;
      this.moveArc.geometry.dispose();
      this.moveArc.geometry=new THREE.BufferGeometry().setFromPoints(new THREE.QuadraticBezierCurve3(start,apex,end).getPoints(24));
    }
    this.checkSquare = options?.checkSquare ?? null;

    // Clear previous piece meshes
    for (const rec of this.pieceRecords.values()) {
      this.piecesGroup.remove(rec.group);
    }
    this.pieceRecords.clear();
    this.activeAnim = null;

    const animMove = !this.reducedMotion ? options?.animateMove ?? null : null;

    for (const item of squares) {
      const group = this.createPieceGroup(item.type, item.color);
      const targetPos = squareToWorld(item.square);
      group.position.copy(targetPos);
      group.userData.square = item.square;
      this.piecesGroup.add(group);

      const rec: PieceMeshRecord = {
        group,
        square: item.square,
        type: item.type,
        color: item.color,
        baseY: targetPos.y,
      };
      this.pieceRecords.set(item.square, rec);

      if (animMove && animMove.to === item.square) {
        const startPos = squareToWorld(animMove.from);
        group.position.copy(startPos);
        this.activeAnim = {
          record: rec,
          startPos,
          endPos: targetPos,
          startTime: performance.now(),
          duration: 240,
        };
      }
    }

    this.refreshHighlights();
  }

  setSelection(square: Square | null, legalTargets: Array<{ to: Square; isCapture: boolean }>): void {
    this.selectedSquare = square;
    for (const ring of this.legalRingMeshes) {
      this.markersGroup.remove(ring);
    }
    this.legalRingMeshes = [];

    for (const target of legalTargets) {
      const marker = new THREE.Mesh(
        target.isCapture ? this.captureRingGeo : this.dotGeo,
        target.isCapture ? this.captureMat : this.legalMat
      );
      const pos = squareToWorld(target.to);
      marker.position.set(pos.x, target.isCapture ? 0.058 : 0.055, pos.z);
      marker.userData.square = target.to;
      this.markersGroup.add(marker);
      this.legalRingMeshes.push(marker);
    }

    // Lift selected piece slightly
    for (const rec of this.pieceRecords.values()) {
      if (this.activeAnim?.record === rec) continue;
      rec.group.position.y = rec.square === square ? rec.baseY + 0.34 : rec.baseY;
    }

    this.refreshHighlights();
  }

  setPerspective(color: Color): void {
    this.perspective = color;
    this.applyPreset(this.isTopDown ? 'top' : '3d');
  }

  applyPreset(preset: CameraPreset): void {
    if (preset === 'flip') {
      this.perspective = this.perspective === 'w' ? 'b' : 'w';
      preset = this.isTopDown ? 'top' : '3d';
    }

    const zSign = this.perspective === 'w' ? 1 : -1;
    if (preset === 'top') {
      this.isTopDown = true;
      this.cameraGoalPos = new THREE.Vector3(0, 12.6, 1.05 * zSign);
    } else {
      this.isTopDown = false;
      this.cameraGoalPos = new THREE.Vector3(0, 7.6, 7.4 * zSign);
    }

    if (this.reducedMotion && this.cameraGoalPos) {
      this.camera.position.copy(this.cameraGoalPos);
      this.controls.target.copy(this.cameraGoalTarget);
      this.controls.update();
      this.cameraGoalPos = null;
    }
  }

  private refreshHighlights(): void {
    for (const [sq, mesh] of this.squareMeshes.entries()) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      const base = this.squareBaseColors.get(sq) ?? 0x0d121b;
      mat.color.setHex(base);
      mat.emissive.setHex(0x000000);
      mat.emissiveIntensity = 0;

      if (this.lastMove && (sq === this.lastMove.from || sq === this.lastMove.to)) {
        mat.emissive.setHex(0x38bdf8);
        mat.emissiveIntensity = 0.24;
      }
      if (this.selectedSquare === sq) {
        mat.emissive.setHex(0x00f0a0);
        mat.emissiveIntensity = 0.38;
      }
    }

    if (this.checkSquare) {
      const pos = squareToWorld(this.checkSquare);
      this.checkRing.position.set(pos.x, 0.059, pos.z);
      this.checkRing.visible = true;
    } else {
      this.checkRing.visible = false;
    }

    if (this.lastMove) {
      const fromPos = squareToWorld(this.lastMove.from);
      const toPos = squareToWorld(this.lastMove.to);
      const mid = new THREE.Vector3()
        .addVectors(fromPos, toPos)
        .multiplyScalar(0.5);
      mid.y += 0.56;
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(fromPos.x, 0.14, fromPos.z),
        mid,
        new THREE.Vector3(toPos.x, 0.14, toPos.z)
      );
      this.moveArc.geometry.setFromPoints(curve.getPoints(18));
      this.moveArc.visible = true;
    } else {
      this.moveArc.visible = false;
    }
  }

  private bindEvents(): void {
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('pointerup', this.onPointerUp);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  private onPointerDown = (ev: PointerEvent): void => {
    this.cameraGoalPos = null;
    this.pointerDownPos = { x: ev.clientX, y: ev.clientY, id: ev.pointerId };
  };

  private onPointerUp = (ev: PointerEvent): void => {
    if (!this.pointerDownPos || this.pointerDownPos.id !== ev.pointerId) return;
    const dist = Math.hypot(ev.clientX - this.pointerDownPos.x, ev.clientY - this.pointerDownPos.y);
    this.pointerDownPos = null;
    if (dist > 8) return; // Orbit drag — ignore tap

    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    this.pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    const hits = this.raycaster.intersectObjects(
      [...this.squareMeshes.values(), this.piecesGroup],
      true
    );
    for (const hit of hits) {
      let obj: THREE.Object3D | null = hit.object;
      while (obj) {
        const sq = obj.userData?.square as Square | undefined;
        if (sq) {
          this.callbacks.onSquareTap(sq);
          return;
        }
        obj = obj.parent;
      }
    }
  };

  private onVisibilityChange = (): void => {
    this.paused = document.hidden;
    if (!this.paused && !this.disposed && this.rafId === null) {
      this.startLoop();
    }
  };

  private updateResponsiveFov(width: number, height: number): void {
    const aspect = width / height;
    this.camera.aspect = aspect;
    // Widen vertical FOV on narrow portrait viewports so corner rooks remain inside frame
    this.camera.fov = aspect < 1.35 ? Math.min(54, 40 * (1.35 / Math.max(0.75, aspect))) : 40;
    this.camera.updateProjectionMatrix();
  }

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(this.container.clientWidth, 300);
    const height = Math.max(this.container.clientHeight, 260);
    this.updateResponsiveFov(width, height);
    this.renderer.setSize(width, height);
  }

  private startLoop(): void {
    const curSpherical = new THREE.Spherical();
    const goalSpherical = new THREE.Spherical();
    const offset = new THREE.Vector3();
    const tick = (now: number) => {
      if (this.disposed || this.paused) {
        this.rafId = null;
        return;
      }

      if (this.activeAnim) {
        const rawT = Math.min(1, (now - this.activeAnim.startTime) / this.activeAnim.duration);
        const eased = 1 - Math.pow(1 - rawT, 3);
        const pos = this.activeAnim.record.group.position;
        pos.lerpVectors(this.activeAnim.startPos, this.activeAnim.endPos, eased);
        pos.y = this.activeAnim.record.baseY + Math.sin(rawT * Math.PI) * 0.52;
        if (rawT >= 1) {
          pos.copy(this.activeAnim.endPos);
          this.activeAnim = null;
        }
      }

      if (this.cameraGoalPos) {
        this.controls.target.lerp(this.cameraGoalTarget, 0.16);
        offset.copy(this.camera.position).sub(this.controls.target);
        curSpherical.setFromVector3(offset);
        goalSpherical.setFromVector3(this.cameraGoalPos);
        let dTheta = goalSpherical.theta - curSpherical.theta;
        while (dTheta > Math.PI) dTheta -= Math.PI * 2;
        while (dTheta < -Math.PI) dTheta += Math.PI * 2;
        // Nudge away from straight-0 ambiguity on 180deg flip
        if (Math.abs(Math.abs(dTheta) - Math.PI) < 0.001) dTheta = Math.PI;
        curSpherical.radius += (goalSpherical.radius - curSpherical.radius) * 0.16;
        curSpherical.phi += (goalSpherical.phi - curSpherical.phi) * 0.16;
        curSpherical.theta += dTheta * 0.16;
        offset.setFromSpherical(curSpherical).add(this.controls.target);
        this.camera.position.copy(offset);
        if (this.camera.position.distanceTo(this.cameraGoalPos) < 0.05) {
          this.camera.position.copy(this.cameraGoalPos);
          this.controls.target.copy(this.cameraGoalTarget);
          this.cameraGoalPos = null;
        }
      }

      if (this.checkRing.visible && !this.reducedMotion) {
        const pulse = 0.5 + 0.4 * Math.sin(now * 0.008);
        this.checkMat.opacity = pulse;
      }
      if (this.legalRingMeshes.length > 0 && !this.reducedMotion) {
        this.captureMat.opacity = 0.68 + 0.28 * Math.sin(now * 0.007);
      }

      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.resizeObserver.disconnect();
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.onPointerDown);
    el.removeEventListener('pointerup', this.onPointerUp);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);

    this.controls.dispose();
    for (const list of Object.values(this.pieceGeos)) {
      for (const geo of list) geo.dispose();
    }
    this.dotGeo.dispose();
    this.captureRingGeo.dispose();
    this.collarGeo.dispose();
    this.squareGeo.dispose();
    for (const geo of this.disposableGeos) geo.dispose();
    for (const tex of this.disposableTextures) tex.dispose();

    this.whiteMat.dispose();
    this.blackMat.dispose();
    this.whiteCollarMat.dispose();
    this.blackCollarMat.dispose();
    this.legalMat.dispose();
    this.captureMat.dispose();
    this.checkMat.dispose();
    for (const mat of this.disposableMaterials) mat.dispose();

    this.moveArc.material.dispose(); this.moveArc.geometry.dispose();
    this.renderer.dispose();
    this.container.replaceChildren();
  }
}
