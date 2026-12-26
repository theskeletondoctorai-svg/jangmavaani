import * as T from 'three';
import { buildStudioEnvironment } from './studio';
import { sampleCues } from './cues';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type Finish = 'titanium' | 'carbon' | 'gold' | 'stealth-chrome';
const tau = 2 * Math.PI;
const finishes = {
  titanium: { face: '#abb7bf', side: '#849499', body: '#48555e', rough: 0.31 },
  carbon: { face: '#424d53', side: '#343e45', body: '#252b32', rough: 0.58 },
  gold: { face: '#38BDF8', side: '#64748B', body: '#334155', rough: 0.34 },
  'stealth-chrome': { face: '#cfd8e3', side: '#8a99ab', body: '#1d242d', rough: 0.16 },
};

function texture(
  size: number,
  paint: (g: CanvasRenderingContext2D, s: number) => void
) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  paint(c.getContext('2d')!, size);
  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function annulus(scale: number, paint: (g: CanvasRenderingContext2D) => void) {
  return texture(scale, (g, s) => {
    g.translate(s / 2, s / 2);
    g.scale(s / 1024, s / 1024);
    paint(g);
  });
}

function drawScale(g: CanvasRenderingContext2D) {
  g.textAlign = 'center';
  g.font = 'bold 30px "JetBrains Mono Variable", monospace';
  for (let i = 0; i < 100; i++) {
    g.save();
    g.rotate((tau * i) / 100);
    g.fillStyle = i === 0 ? '#67ebff' : '#d2dce1';
    g.fillRect(
      -1.6,
      -498,
      i % 10 ? 2 : 5,
      i % 10 === 0 ? 29 : i % 5 === 0 ? 18 : 9
    );
    if (i % 10 === 0) g.fillText(String(i / 10), 0, -433);
    g.restore();
  }
}

function drawLens(g: CanvasRenderingContext2D) {
  const grad = g.createRadialGradient(-100, -150, 20, 0, 0, 510);
  grad.addColorStop(0, '#274856');
  grad.addColorStop(0.44, '#112b36');
  grad.addColorStop(0.73, '#091b24');
  grad.addColorStop(1, '#34616c');
  g.fillStyle = grad;
  g.beginPath();
  g.arc(0, 0, 510, 0, tau);
  g.fill();
  g.save();
  g.clip();
  for (let j = -500; j < 501; j += 31) {
    g.strokeStyle = '#aacdd214';
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(j, -512);
    g.lineTo(j, 512);
    g.moveTo(-512, j);
    g.lineTo(512, j);
    g.stroke();
  }
  for (const r of [480, 459, 423, 387, 254, 190]) {
    g.beginPath();
    g.arc(0, 0, r, 0, tau);
    g.strokeStyle = r > 450 ? '#83c3d0' : '#4f82953d';
    g.lineWidth = r === 480 ? 4 : 2;
    g.stroke();
  }
  for (let i = 0; i < 90; i++) {
    g.save();
    g.rotate((tau * i) / 90);
    g.fillStyle = '#9cd2ddaa';
    g.fillRect(-1, -447, 2, i % 5 === 0 ? 13 : 5);
    g.restore();
  }
  g.fillStyle = '#c1e0e8';
  g.font = '23px "JetBrains Mono Variable", monospace';
  g.textAlign = 'center';
  g.fillText('J A N G A M A V A A N I', 0, -146);
  g.beginPath();
  for (let x = -315; x <= 315; x += 2) {
    const env = Math.exp((-x * x) / 15500);
    const y =
      4 * Math.sin(x * 0.06) +
      env * (68 * Math.sin(x * 0.12) + 42 * Math.sin(x * 0.061));
    if (x === -315) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.shadowColor = '#06dbff';
  g.shadowBlur = 22;
  g.strokeStyle = '#67efff';
  g.lineWidth = 6;
  g.stroke();
  g.shadowBlur = 0;
  g.font = 'bold 30px "JetBrains Mono Variable", monospace';
  g.fillStyle = '#bdeefa';
  g.fillText('TX – 04', 0, 150);
  g.restore();
}

function knurl(radius: number, minY: number, maxY: number) {
  const positions: number[] = [];
  const indices: number[] = [];
  const steps = 144;
  for (let n = 0; n < steps * 2; n++) {
    const angle = (tau * n) / (steps * 2),
      r = radius - (n % 2) * 0.48;
    for (const [y, offset] of [
      [minY, 0],
      [maxY, 0.016],
    ]) {
      positions.push(
        Math.sin(angle + offset) * r,
        y,
        Math.cos(angle + offset) * r
      );
    }
    const a = n * 2,
      b = ((n + 1) % (steps * 2)) * 2;
    indices.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  const flat = geo.toNonIndexed();
  flat.computeVertexNormals();
  geo.dispose();
  return flat;
}

export class Instrument {
  private renderer: T.WebGLRenderer;
  private scene = new T.Scene();
  private camera = new T.OrthographicCamera(-40, 40, 30, -30, 1, 300);
  private root = new T.Group();
  private layers = Array.from({ length: 5 }, () => new T.Group());
  private dial = new T.Group();
  private rotor = new T.Group();
  private ringMaterial = new T.MeshPhysicalMaterial();
  private finishMaterials = new Map<Finish, T.MeshPhysicalMaterial[]>();
  private surfaces: T.Mesh[] = [];
  private wireMaterial = new T.LineBasicMaterial({
    color: '#38bdf8',
    transparent: true,
    opacity: 0.84,
  });
  private wire = new Set<T.LineSegments>();
  private mask = { value: new T.Vector3(-999, -999, 0) };
  private lensOn = { value: 0 };
  private blueprint = false;
  private raf = 0;
  private previous = 0;
  private lastDraw = 0;
  private clock = 0;
  private cue = 0;
  private inspector = false;
  private active = true;
  private observer: ResizeObserver;
  private rotation = 0;
  private activity = 0;
  private treble = 0;
  private turbo = false;
  private cleanupStudio: () => void;
  private onVisibility = () => this.updateLoop();
  private tiltX = 0;
  private tiltY = 0;
  fps = 0;
  private renderCount = 0;
  private windowStart = 0;
  readonly backend = 'WebGL2';
  constructor(
    private canvas: HTMLCanvasElement,
    gl: WebGL2RenderingContext
  ) {
    this.renderer = new T.WebGLRenderer({
      canvas,
      context: gl,
      alpha: true,
      antialias: true,
    });
    this.renderer.setClearColor(0, 0);
    this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.16;
    this.scene.add(this.root);
    const studio = buildStudioEnvironment(this.renderer);
    this.cleanupStudio = studio.dispose;
    this.scene.environment = studio.envTexture;
    this.scene.environmentIntensity = 1.24;
    this.scene.add(new T.HemisphereLight(0xe7f7ff, 0x263947, 1.55));
    const key = new T.DirectionalLight(0xecf3ff, 2.5);
    key.position.set(-20, 40, 18);
    this.scene.add(key);
    const fill = new T.DirectionalLight(0x99cedd, 1.3);
    fill.position.set(25, 18, -30);
    this.scene.add(fill);
    this.model();
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.resize();
    this.updateLoop();
  }
  private clip(material: T.Material, edges = false) {
    material.onBeforeCompile = (s) => {
      s.uniforms.jvLens = this.mask;
      s.uniforms.jvClip = this.lensOn;
      s.fragmentShader =
        'uniform vec3 jvLens; uniform float jvClip;\n' +
        s.fragmentShader.replace(
          '#include <clipping_planes_fragment>',
          '#include <clipping_planes_fragment>\nif(jvClip > 0.5 && distance(gl_FragCoord.xy,jvLens.xy) ' +
            (edges ? '>' : '<') +
            ' jvLens.z) discard;'
        );
    };
    material.customProgramCacheKey = () => (edges ? 'wire-disk' : 'solid-disk');
    return material;
  }
  private model() {
    const metal = (color: string, roughness: number, metalness = 0.86) =>
      new T.MeshPhysicalMaterial({ color, roughness, metalness });
    // Material-local grain preserves the pattern as the bezel rotates in the light.
    const brushed = texture(128, (g, size) => {
      for (let y = 0; y < size; y++) {
        const v = Math.round(
          206 + 23 * Math.sin(y * 19.3) + 14 * Math.cos(y * 3.4)
        );
        g.fillStyle = 'rgb(' + v + ',' + v + ',' + v + ')';
        g.fillRect(0, y, size, 1);
      }
    });
    const carbonFlakes = texture(128, (g, size) => {
      g.fillStyle = '#bdc2c4';
      g.fillRect(0, 0, size, size);
      let seed = 41;
      const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      for (let i = 0; i < 420; i++) {
        g.save();
        g.translate(random() * size, random() * size);
        g.rotate(random() * Math.PI);
        const v = Math.round(105 + random() * 125);
        g.fillStyle = 'rgb(' + v + ',' + v + ',' + v + ')';
        g.fillRect(0, 0, random() * 12 + 2, random() * 3 + 1);
        g.restore();
      }
    });
    for (const tex of [brushed, carbonFlakes]) {
      tex.wrapS = tex.wrapT = T.RepeatWrapping;
      tex.repeat.set(8, 3);
    }
    for (const [id, p] of Object.entries(finishes)) {
      const trio = [
        metal(p.face, p.rough),
        metal(p.side, p.rough - 0.05),
        metal(p.body, p.rough + 0.07),
      ];
      for (const material of trio) {
        material.roughnessMap = id === 'carbon' ? carbonFlakes : brushed;
        material.anisotropy = id === 'carbon' ? 0.08 : 0.55;
        if (id === 'carbon') {
          material.map = carbonFlakes;
          material.metalness = 0.58;
        }
        if (id === 'gold') material.specularColor.set('#bce9ff');
      }
      this.finishMaterials.set(id as Finish, trio);
    }
    const [face, side, body] = this.finishMaterials.get('titanium')!;
    const black = metal('#181f25', 0.34, 0.66),
      steel = metal('#b0c4cc', 0.18),
      dark = metal('#35434d', 0.32);
    const aqua = new T.MeshBasicMaterial({ color: '#65dded' }),
      ceramics = metal('#101b21', 0.25);
    this.ringMaterial = metal('#1c8798', 0.2);
    this.ringMaterial.emissive.set('#26bdd9');
    this.ringMaterial.emissiveIntensity = 0.65;
    this.root.add(...this.layers);
    this.layers[2].add(this.dial);
    this.layers[3].add(this.rotor);
    const mesh = (
      geo: T.BufferGeometry,
      mat: T.Material,
      parent: T.Group,
      edge = true
    ) => {
      this.clip(mat);
      const m = new T.Mesh(geo, mat);
      parent.add(m);
      this.surfaces.push(m);
      if (edge) {
        const line = new T.LineSegments(
          new T.EdgesGeometry(geo, 23),
          this.wireMaterial
        );
        line.visible = false;
        parent.add(line);
        this.wire.add(line);
      }
      return m;
    };
    this.clip(this.wireMaterial, true);
    const lathe = (profile: number[][], mat: T.Material, parent: T.Group) =>
      mesh(
        new T.LatheGeometry(
          profile.map(([r, y]) => new T.Vector2(r, y)),
          144
        ),
        mat,
        parent
      );
    const torus = (
      r: number,
      rad: number,
      y: number,
      mat: T.Material,
      parent: T.Group
    ) => {
      const g = new T.TorusGeometry(r, rad, 8, 144);
      g.rotateX(Math.PI / 2);
      g.translate(0, y, 0);
      return mesh(g, mat, parent);
    };
    const disc = (r: number, y: number, tex: T.Texture, parent: T.Group) => {
      const g = new T.PlaneGeometry(2 * r, 2 * r);
      g.rotateX(-Math.PI / 2);
      g.translate(0, y, 0);
      return mesh(
        g,
        new T.MeshBasicMaterial({
          map: tex,
          transparent: true,
          depthWrite: false,
          toneMapped: false,
        }),
        parent,
        false
      );
    };
    const [base, mount, , resonator, lens] = this.layers;
    // Independent machined profiles keep the moving thumbwheel clear of the fixed chassis.
    lathe(
      [
        [0.01, -5],
        [18.4, -5],
        [19.6, -4.6],
        [20, -4.15],
        [20, -2.65],
        [19.75, -2.5],
        [0.01, -2.5],
      ],
      body,
      base
    );
    torus(19.7, 0.17, -3.8, steel, base);
    lathe(
      [
        [18, -2.7],
        [19.7, -2.55],
        [19.7, -1.85],
        [18.3, -1.7],
        [18.3, -1.32],
        [0.01, -1.32],
      ],
      black,
      mount
    );
    torus(19.68, 0.095, -2.14, aqua, mount);
    lathe(
      [
        [0.01, -1.75],
        [18.7, -1.75],
        [20, -1.3],
        [20.15, -0.9],
        [20.15, 2.3],
        [19.8, 2.75],
        [17.15, 3.1],
        [15.3, 2.9],
        [15.3, 1],
        [0.01, 1],
      ],
      face,
      this.dial
    );
    mesh(knurl(20.54, -0.95, 2.17), side, this.dial);
    torus(20.1, 0.14, 2.35, steel, this.dial);
    lathe(
      [
        [13.4, 2.56],
        [17.7, 2.56],
        [18.15, 3.03],
        [17.8, 3.28],
        [13.5, 3.28],
        [13.4, 3.05],
      ],
      dark,
      this.dial
    );
    disc(17.85, 3.32, annulus(1024, drawScale), this.dial);
    torus(17.9, 0.09, 3.33, steel, this.dial);
    torus(13.67, 0.15, 3.35, steel, this.dial);
    lathe(
      [
        [8.4, 1.4],
        [13.45, 1.4],
        [13.45, 3.11],
        [13.0, 3.5],
        [12.38, 3.53],
        [12.1, 3.31],
        [10.46, 3.3],
        [10.18, 3.65],
        [9.13, 3.65],
        [8.4, 3.22],
      ],
      body,
      resonator
    );
    const ventGeos: T.BufferGeometry[] = [];
    for (let i = 0; i < 72; i++) {
      const a = (tau * i) / 72;
      const geo = new T.BoxGeometry(0.42, 0.12, 1.4);
      geo.translate(0, 3.38, 11.45);
      geo.rotateY(a + 0.09);
      ventGeos.push(geo);
    }
    mesh(mergeGeometries(ventGeos), black, this.rotor);
    ventGeos.forEach((g) => g.dispose());
    torus(12.55, 0.09, 3.52, steel, resonator);
    torus(10.28, 0.19, 3.64, this.ringMaterial, resonator);
    lathe(
      [
        [0.01, 3.25],
        [9.93, 3.25],
        [9.93, 3.72],
        [9.5, 4.05],
        [9.1, 4.08],
        [0.01, 4.08],
      ],
      ceramics,
      lens
    );
    disc(9.12, 4.1, annulus(768, drawLens), lens);
    torus(9.15, 0.095, 4.12, steel, lens);
    // Four recessed fasteners and the index inlay on the outer shoulder.
    const screws: T.BufferGeometry[] = [],
      slots: T.BufferGeometry[] = [];
    for (const a of [0.18, 1.75, 3.32, 4.89]) {
      const x = Math.sin(a) * 18.95,
        z = Math.cos(a) * 18.95;
      const g = new T.CylinderGeometry(0.38, 0.43, 0.14, 16);
      g.translate(x, 2.99, z);
      screws.push(g);
      const slot = new T.BoxGeometry(0.49, 0.12, 0.1);
      slot.rotateY(a + 0.6);
      slot.translate(x, 3.06, z);
      slots.push(slot);
    }
    mesh(mergeGeometries(screws), steel, this.dial);
    mesh(mergeGeometries(slots), black, this.dial);
    [...screws, ...slots].forEach((g) => g.dispose());
    const index = new T.BoxGeometry(0.61, 0.16, 1.22);
    index.translate(0, 2.96, -18.91);
    mesh(index, aqua, this.dial);
  }
  setFinish(id: Finish) {
    for (const m of this.surfaces) {
      const mat = m.material as T.MeshPhysicalMaterial;
      for (const trio of this.finishMaterials.values()) {
        const i = trio.indexOf(mat);
        if (i < 0) continue;
        const next = this.finishMaterials.get(id)![i];
        this.clip(next);
        m.material = next;
        break;
      }
    }
    this.draw();
  }
  setAngle(rad: number) {
    this.rotation = rad;
    this.draw();
  }
  setSpectrum(bass: number, high: number) {
    this.activity = bass;
    this.treble = high;
  }
  setOverclock(on: boolean) {
    this.turbo = on;
    this.ringMaterial.emissive.set(on ? '#c8ff00' : '#26bdd9');
    this.draw();
  }
  setBlueprint(on: boolean) {
    this.blueprint = on;
    this.setLens(null);
  }
  setPalette(themeId: string) {
    const accents: Record<string, string> = {
      'obsidian-cyan': '#38BDF8',
      'oled-stealth': '#E2E8F0',
      'midnight-cobalt': '#3B82F6',
      'void-emerald': '#00F0A0',
      'abyssal-indigo': '#818CF8',
      'crt-phosphor': '#22C55E',
    };
    const hex = accents[themeId] ?? '#38BDF8';
    this.ringMaterial.emissive.set(hex);
    this.ringMaterial.color.set(hex);
    this.wireMaterial.color.set(hex);
    this.draw();
  }
  setLens(point: { x: number; y: number } | null) {
    const box = this.canvas.getBoundingClientRect(),
      ratio = this.renderer.getPixelRatio();
    this.lensOn.value = point && !this.blueprint ? 1 : 0;
    if (point)
      this.mask.value.set(
        point.x * ratio,
        (box.height - point.y) * ratio,
        49 * ratio
      );
    this.surfaces.forEach((m) => (m.visible = !this.blueprint));
    this.wire.forEach((w) => (w.visible = this.blueprint || !!point));
    this.draw();
  }
  radiusAt(x: number, y: number) {
    const box = this.canvas.getBoundingClientRect();
    const rc = new T.Raycaster();
    rc.setFromCamera(
      new T.Vector2((x / box.width) * 2 - 1, 1 - (y / box.height) * 2),
      this.camera
    );
    const p = rc.ray.intersectPlane(
      new T.Plane(new T.Vector3(0, 1, 0), -3.25),
      new T.Vector3()
    );
    return p ? Math.hypot(p.x, p.z) : 0;
  }
  setCue(value: number, inspector: boolean) {
    this.cue = value;
    this.inspector = inspector;
    this.draw();
  }
  setTilt(x: number, y: number) {
    this.tiltX = x;
    this.tiltY = y;
  }
  setActive(on: boolean) {
    this.active = on;
    this.updateLoop();
  }
  private updateLoop() {
    cancelAnimationFrame(this.raf);
    this.previous = 0;
    if (this.active && !document.hidden)
      this.raf = requestAnimationFrame(this.loop);
  }
  private loop = (now: number) => {
    const dt = this.previous ? Math.min(0.08, (now - this.previous) / 1000) : 0;
    this.previous = now;
    this.clock +=
      dt *
      (this.turbo ? 3 : 1) *
      (this.inspector ? sampleCues(this.cue).timeScale : 1);
    if (now - this.lastDraw >= 33) {
      this.draw();
      this.lastDraw = now;
    }
    this.raf = requestAnimationFrame(this.loop);
  };
  get dpr() {
    return this.renderer.getPixelRatio();
  }
  private resize() {
    const w = this.canvas.clientWidth,
      h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setPixelRatio(
      Math.min(devicePixelRatio, w < 600 ? 1.5 : 1.75)
    );
    this.renderer.setSize(w, h, false);
    this.draw();
  }
  private draw() {
    const w = this.canvas.clientWidth,
      h = this.canvas.clientHeight;
    if (!w || !h) return;
    const shot = sampleCues(this.cue),
      aspect = w / h;
    const span = this.inspector
      ? Math.max(44, shot.frame)
      : Math.max(33, 52 / aspect);
    this.camera.top = span / 2;
    this.camera.bottom = -span / 2;
    this.camera.left = (-aspect * span) / 2;
    this.camera.right = (aspect * span) / 2;
    this.camera.updateProjectionMatrix();
    const polar = ((this.inspector ? shot.polar : 46) * Math.PI) / 180,
      az = ((this.inspector ? shot.azimuth : 0) * Math.PI) / 180;
    this.camera.position.set(
      95 * Math.sin(polar) * Math.sin(az),
      95 * Math.cos(polar),
      95 * Math.sin(polar) * Math.cos(az)
    );
    this.camera.lookAt(0, this.inspector ? 3 : 0, 0);
    this.root.rotation.y = -0.22;
    this.dial.rotation.y = -this.rotation;
    this.rotor.rotation.y = this.clock * 0.065;
    this.layers.forEach((layer, i) => {
      const e = this.inspector ? shot.explode : 0;
      layer.position.y =
        (i === 3 ? this.activity * 0.42 : 0) +
        (i - 2) * 7 * Math.max(0, Math.min(1, (e - (4 - i) * 0.08) / 0.68));
    });
    this.ringMaterial.specularIntensity = 1 + this.treble * 2;
    this.ringMaterial.emissiveIntensity =
      0.67 + this.treble * 2.7 + (this.turbo ? 0.45 : 0);
    this.scene.environmentRotation.y = -0.3 + this.tiltX * 0.13;
    this.scene.environmentRotation.x = this.tiltY * 0.07;
    this.renderer.render(this.scene, this.camera);
    this.renderCount++;
    const now = performance.now();
    if (now - this.windowStart > 700) {
      this.fps = Math.round(
        (this.renderCount * 1000) / (now - this.windowStart)
      );
      this.windowStart = now;
      this.renderCount = 0;
    }
  }
  dispose() {
    cancelAnimationFrame(this.raf);
    this.observer.disconnect();
    document.removeEventListener('visibilitychange', this.onVisibility);
    const materials = new Set<T.Material>([
      this.wireMaterial,
      ...[...this.finishMaterials.values()].flat(),
    ]);
    for (const mesh of this.surfaces) {
      mesh.geometry.dispose();
      materials.add(mesh.material as T.Material);
    }
    this.wire.forEach((w) => w.geometry.dispose());
    const textures = new Set<T.Texture>();
    materials.forEach((material) => {
      for (const value of Object.values(material)) {
        if (value instanceof T.Texture) textures.add(value);
      }
      material.dispose();
    });
    textures.forEach((t) => t.dispose());
    this.cleanupStudio();
    this.renderer.dispose();
  }
}
