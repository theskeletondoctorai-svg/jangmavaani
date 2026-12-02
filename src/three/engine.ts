import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

import { createTransceiverGeometries } from './geometry';
import { createTransceiverMaterials, type TransceiverMaterials } from './materials';
import { buildStudioEnvironment } from './studio';
import { easeOutCubic, sampleCues } from './cues';
import { synth } from '../audio/synth';

const FilmGrainShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uAmount: { value: 0.022 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uAmount;
    varying vec2 vUv;
    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }
    void main() {
      vec4 col = texture2D(tDiffuse, vUv);
      float n = (hash(vUv * 512.0 + fract(uTime) * 37.0) - 0.5) * uAmount;
      col.rgb = clamp(col.rgb + n, 0.0, 1.0);
      gl_FragColor = col;
    }
  `,
};

export interface ExplodedPartSpec {
  id: string;
  label: string;
  spec: string;
  side: 'left' | 'right';
  obj: THREE.Object3D;
  solidMeshes: THREE.Mesh[];
  wireLines: THREE.LineSegments[];
  base: THREE.Vector3;
  lift: THREE.Vector3;
  order: number;
  anchorLocal: THREE.Vector3;
}

export interface CalloutDomRefs {
  layer: HTMLElement;
  svg: SVGSVGElement;
}

export class JangamavaniThreeEngine {
  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private composer: EffectComposer | null = null;
  private renderTarget: THREE.WebGLRenderTarget | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private grainPass: ShaderPass | null = null;

  private root = new THREE.Group();
  private dialAssembly = new THREE.Group();
  private coreMesh: THREE.Mesh | null = null;
  private parts: ExplodedPartSpec[] = [];
  private materials: TransceiverMaterials | null = null;
  private studioCleanup: (() => void) | null = null;

  private rafId = 0;
  private lastTime = 0;
  private simTime = 0;
  private lastTickBeat = 0;

  private scrollTarget = 0;
  private scrollSmooth = 0;
  private pointerX = 0;
  private pointerY = 0;
  private pointerSmoothX = 0;
  private pointerSmoothY = 0;
  private holdPower = 0;
  private activeCall = false;
  private paused = false;
  private blueprint = false;
  private reducedMotion = false;

  // Adaptive quality monitor
  private resScale = 1.0;
  private bloomEnabled = true;
  private fpsSamples: number[] = [];
  private lastQualityCheck = 0;

  private calloutRefs: CalloutDomRefs | null = null;
  private calloutNodes = new Map<string, { card: HTMLElement; line: SVGPathElement; dot: SVGCircleElement }>();
  private revealEls: HTMLElement[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    this.camera = new THREE.PerspectiveCamera(34, window.innerWidth / window.innerHeight, 1, 800);
    this.scene.add(this.root);
  }

  async init(calloutRefs?: CalloutDomRefs): Promise<boolean> {
    this.calloutRefs = calloutRefs ?? null;
    this.revealEls = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'));

    try {
      const renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer = renderer;

      const isMobile = window.innerWidth < 800;
      const baseDpr = Math.min(window.devicePixelRatio || 1, isMobile ? 1.75 : 2);
      renderer.setPixelRatio(baseDpr);
      renderer.setSize(window.innerWidth, window.innerHeight, false);

      // PMREM Photo Studio (no direct scene lights -> glass has zero fake hot spots)
      const studio = buildStudioEnvironment(renderer);
      this.scene.environment = studio.envTexture;
      this.studioCleanup = studio.dispose;

      this.buildDeviceModel();
      this.setupPostProcessing(renderer);
      this.setupCalloutDom();
      this.bindEvents();

      // Pre-compile shaders behind initial loader curtain
      await renderer.compileAsync(this.scene, this.camera);

      this.updateScrollFromDom();
      this.scrollSmooth = this.scrollTarget;
      this.renderFrame(0.016, true);
      if (!this.reducedMotion) {
        this.startLoop();
      }
      return true;
    } catch {
      // Graceful fallback if WebGL is unavailable
      return false;
    }
  }

  private buildDeviceModel(): void {
    const geos = createTransceiverGeometries();
    const mats = createTransceiverMaterials();
    this.materials = mats;

    const addPart = (
      id: string,
      label: string,
      spec: string,
      side: 'left' | 'right',
      meshes: Array<{ mesh: THREE.Mesh; isGlass?: boolean }>,
      base: THREE.Vector3,
      lift: THREE.Vector3,
      order: number,
      anchorLocal: THREE.Vector3,
      parentGroup?: THREE.Group
    ) => {
      const group = parentGroup ?? new THREE.Group();
      group.position.copy(base);
      const solidMeshes: THREE.Mesh[] = [];
      const wireLines: THREE.LineSegments[] = [];

      for (const { mesh, isGlass } of meshes) {
        group.add(mesh);
        solidMeshes.push(mesh);
        const edges = new THREE.EdgesGeometry(mesh.geometry, 18);
        const line = new THREE.LineSegments(
          edges,
          isGlass ? mats.blueprintGlassLine : mats.blueprintLine
        );
        line.visible = false;
        group.add(line);
        wireLines.push(line);
      }

      this.root.add(group);
      this.parts.push({
        id,
        label,
        spec,
        side,
        obj: group,
        solidMeshes,
        wireLines,
        base,
        lift,
        order,
        anchorLocal,
      });
    };

    // 1. Machined Chassis Base
    const chassisMesh = new THREE.Mesh(geos.chassisGeo, mats.chassis);
    addPart(
      'chassis',
      '01 · Machined Chassis',
      'SDF + 0.05 mm bevel · 3.6 mm',
      'left',
      [{ mesh: chassisMesh }],
      new THREE.Vector3(0, -2.0, 0),
      new THREE.Vector3(0, -14, 0),
      0.2,
      new THREE.Vector3(-15, 0, 6)
    );

    // 2. Internal Copper/Steel Acoustic Core
    const coreMesh = new THREE.Mesh(geos.coreGeo, mats.core);
    this.coreMesh = coreMesh;
    addPart(
      'core',
      '02 · Acoustic Core',
      'Heat-tinted steel + Cu coil',
      'right',
      [{ mesh: coreMesh }],
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, -3.5, 0),
      0.42,
      new THREE.Vector3(8, 1.5, 0)
    );

    // 3. Acoustic Grille & Stepped Bezel
    const bezelMesh = new THREE.Mesh(geos.bezelGeo, mats.bezel);
    addPart(
      'bezel',
      '03 · Stepped Bezel',
      'CCW Lathe · welded seams',
      'left',
      [{ mesh: bezelMesh }],
      new THREE.Vector3(0, 0.8, 0),
      new THREE.Vector3(0, 6.5, 0),
      0.64,
      new THREE.Vector3(-14.5, 2.0, -4)
    );

    // 4. Knurled Frequency Dial + Index Pip
    const dialMesh = new THREE.Mesh(geos.dialGeo, mats.dial);
    const pipMesh = new THREE.Mesh(geos.pipGeo, mats.pip);
    pipMesh.position.set(0, 1.25, -12.0);
    addPart(
      'dial',
      '04 · Knurled Dial Ring',
      '28-tooth SDF · circular brush',
      'right',
      [{ mesh: dialMesh }, { mesh: pipMesh }],
      new THREE.Vector3(0, 2.2, 0),
      new THREE.Vector3(0, 14.5, 0),
      0.82,
      new THREE.Vector3(13.5, 1.0, 4),
      this.dialAssembly
    );

    // 5. Optical Glass Lens (Environment-only, leaves first / returns last)
    const lensMesh = new THREE.Mesh(geos.lensGeo, mats.glass);
    lensMesh.renderOrder = 2;
    addPart(
      'lens',
      '05 · Optical Glass Lens',
      'IOR 1.52 · env-only reflection',
      'left',
      [{ mesh: lensMesh, isGlass: true }],
      new THREE.Vector3(0, 3.6, 0),
      new THREE.Vector3(0, 23.5, 0),
      1.0,
      new THREE.Vector3(-6, 1.8, 5)
    );
  }

  private setupPostProcessing(renderer: THREE.WebGLRenderer): void {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const dpr = renderer.getPixelRatio();

    const rt = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(width * dpr)),
      Math.max(1, Math.floor(height * dpr)),
      {
        type: THREE.HalfFloatType,
        samples: this.reducedMotion ? 0 : 4,
      }
    );
    this.renderTarget = rt;

    const composer = new EffectComposer(renderer, rt);
    composer.setPixelRatio(dpr);
    composer.setSize(width, height);

    composer.addPass(new RenderPass(this.scene, this.camera));

    // High threshold bloom: catches polished 0.05 mm bevel glints only
    const bloom = new UnrealBloomPass(new THREE.Vector2(width, height), 0.36, 0.25, 0.9);
    this.bloomPass = bloom;
    composer.addPass(bloom);

    composer.addPass(new OutputPass());

    const grain = new ShaderPass(FilmGrainShader);
    grain.uniforms.uAmount.value = this.reducedMotion ? 0 : 0.02;
    this.grainPass = grain;
    composer.addPass(grain);

    this.composer = composer;
  }

  private setupCalloutDom(): void {
    if (!this.calloutRefs) return;
    const { layer, svg } = this.calloutRefs;
    layer.querySelectorAll('.callout-card').forEach((n) => n.remove());
    svg.replaceChildren();

    const ns = 'http://www.w3.org/2000/svg';
    for (const p of this.parts) {
      const card = document.createElement('div');
      card.className = `callout-card callout-${p.side}`;
      card.innerHTML = `<strong>${p.label}</strong><span>${p.spec}</span>`;
      layer.appendChild(card);

      const line = document.createElementNS(ns, 'path');
      line.setAttribute('class', 'callout-line');
      svg.appendChild(line);

      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('r', '3');
      dot.setAttribute('class', 'callout-dot');
      svg.appendChild(dot);

      this.calloutNodes.set(p.id, { card, line, dot });
    }
  }

  private bindEvents(): void {
    window.addEventListener('resize', this.onResize, { passive: true });
    window.addEventListener('scroll', this.onScroll, { passive: true });
    window.addEventListener('pointermove', this.onPointerMove, { passive: true });
  }

  private onScroll = () => {
    this.updateScrollFromDom();
  };

  private updateScrollFromDom(): void {
    const scroller = document.getElementById('showcaseTrack');
    if (!scroller) {
      this.scrollTarget = 0;
      return;
    }
    const maxScroll = Math.max(1, scroller.scrollHeight - window.innerHeight);
    const top = Math.max(0, -scroller.getBoundingClientRect().top);
    this.scrollTarget = Math.max(0, Math.min(1, top / maxScroll));
  }

  private onPointerMove = (e: PointerEvent) => {
    this.pointerX = (e.clientX / window.innerWidth) * 2 - 1;
    this.pointerY = (e.clientY / window.innerHeight) * 2 - 1;
  };

  setTilt(nx: number, ny: number): void {
    this.pointerX = nx;
    this.pointerY = ny;
  }

  setHoldPower(power: number): void {
    this.holdPower = Math.max(0, Math.min(1, power));
  }

  setActiveCall(active: boolean): void {
    this.activeCall = active;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    } else if (!this.reducedMotion && !this.rafId) {
      this.lastTime = 0;
      this.startLoop();
    }
  }

  setBlueprint(enabled: boolean): void {
    this.blueprint = enabled;
    for (const p of this.parts) {
      p.solidMeshes.forEach((m) => {
        m.visible = !enabled;
      });
      p.wireLines.forEach((l) => {
        l.visible = enabled;
      });
    }
    if (this.reducedMotion || this.paused) {
      this.renderFrame(0.016, true);
    }
  }

  isBlueprint(): boolean {
    return this.blueprint;
  }

  setPalette(themeId: string): void {
    if (!this.materials) return;
    const map: Record<string, { chassis: string; dial: string; bevel: string; pip: string; core: string; line: string }> = {
      noir: { chassis: '#182422', dial: '#a8a296', bevel: '#e4b86b', pip: '#e4b86b', core: '#d48d55', line: '#e4b86b' },
      obsidian: { chassis: '#21252f', dial: '#a7adb8', bevel: '#f0b45a', pip: '#f0b45a', core: '#d9935b', line: '#f0b45a' },
      ocean: { chassis: '#16273f', dial: '#9fb4cb', bevel: '#6cc4ff', pip: '#6cc4ff', core: '#59a6d8', line: '#6cc4ff' },
      berry: { chassis: '#2e1f36', dial: '#c4b1c7', bevel: '#f2a7cc', pip: '#f2a7cc', core: '#d47ca6', line: '#f2a7cc' },
      forest: { chassis: '#182b22', dial: '#a4b7ab', bevel: '#9ad995', pip: '#9ad995', core: '#82ba7e', line: '#9ad995' },
      paper: { chassis: '#3e352b', dial: '#c8bcab', bevel: '#b97b35', pip: '#8a561b', core: '#c57b42', line: '#8a561b' },
      blueprint: { chassis: '#14263b', dial: '#8db4d4', bevel: '#6ec8ff', pip: '#6ec8ff', core: '#5aa8e0', line: '#6ec8ff' },
    };
    this.materials.setPalette(map[themeId] ?? map.noir);
    if (this.reducedMotion || this.paused) {
      this.renderFrame(0.016, true);
    }
  }

  private onResize = () => {
    if (!this.renderer || !this.composer) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const isMobile = w < 800;
    const dpr = Math.min(window.devicePixelRatio || 1, isMobile ? 1.75 : 2) * this.resScale;

    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);
  };

  private startLoop(): void {
    const tick = (now: number) => {
      if (this.paused) return;
      const dt = this.lastTime ? Math.min(0.05, (now - this.lastTime) / 1000) : 0.016;
      this.lastTime = now;

      this.monitorFps(now, dt);
      this.renderFrame(dt, false);
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private monitorFps(now: number, dt: number): void {
    if (dt <= 0) return;
    this.fpsSamples.push(1 / dt);
    if (this.fpsSamples.length > 35) this.fpsSamples.shift();
    if (now - this.lastQualityCheck < 1800 || this.fpsSamples.length < 20) return;
    this.lastQualityCheck = now;

    const avg = this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length;
    if (avg < 40) {
      if (this.resScale > 0.72) {
        this.resScale = Math.max(0.68, this.resScale - 0.16);
        this.onResize();
      } else if (this.bloomEnabled && this.bloomPass) {
        this.bloomEnabled = false;
        this.bloomPass.enabled = false;
      }
    }
  }

  private renderFrame(dt: number, immediate: boolean): void {
    if (!this.renderer || !this.composer) return;

    const lerpRate = immediate ? 1 : Math.min(1, dt * 7.5);
    this.scrollSmooth += (this.scrollTarget - this.scrollSmooth) * lerpRate;
    this.pointerSmoothX += (this.pointerX - this.pointerSmoothX) * lerpRate;
    this.pointerSmoothY += (this.pointerY - this.pointerSmoothY) * lerpRate;

    const shot = sampleCues(this.scrollSmooth);
    const effectiveScale = shot.timeScale * (1 + this.holdPower * 2.8 + (this.activeCall ? 0.5 : 0));

    // Single simulation clock
    this.simTime += dt * effectiveScale;
    const beat = Math.floor(this.simTime * 2.0);
    if (!immediate && beat !== this.lastTickBeat) {
      this.lastTickBeat = beat;
      if (this.holdPower > 0.05) {
        synth.tick(0.9 + this.holdPower * 0.4);
      }
    }

    // Mechanical motion driven from single clock
    this.dialAssembly.rotation.y = this.simTime * 0.35 + this.holdPower * 1.4;
    if (this.coreMesh) {
      this.coreMesh.rotation.y = -this.simTime * 0.55;
      const pulse = 1 + Math.sin(this.simTime * 3.0) * (0.012 + this.holdPower * 0.035);
      this.coreMesh.scale.set(pulse, 1, pulse);
    }

    // Staggered explode loop: outer parts leave first, return last
    const e = shot.explode;
    for (const p of this.parts) {
      const delay = (1 - p.order) * 0.42;
      const t = easeOutCubic((e - delay) / 0.58);
      p.obj.position.copy(p.base).addScaledVector(p.lift, t);
    }

    // Rotate PMREM studio environment smoothly with cursor / tilt
    this.scene.environmentRotation.set(
      this.pointerSmoothY * 0.45,
      -this.pointerSmoothX * 0.8,
      0
    );

    // Frame by physical millimetres so mobile portrait and desktop widescreen compose cleanly
    const aspect = this.camera.aspect;
    const vFovRad = THREE.MathUtils.degToRad(this.camera.fov);
    const tanHalfV = Math.tan(vFovRad * 0.5);
    const tanHalfH = tanHalfV * aspect;
    const limitingTan = Math.min(tanHalfV, tanHalfH);
    const dist = (shot.frame * 0.5) / limitingTan;

    const polarRad = THREE.MathUtils.degToRad(shot.polar);
    const azRad = THREE.MathUtils.degToRad(shot.azimuth) + this.pointerSmoothX * 0.14;

    const camX = dist * Math.sin(polarRad) * Math.sin(azRad);
    const camY = dist * Math.cos(polarRad) + this.pointerSmoothY * 3.5;
    const camZ = dist * Math.sin(polarRad) * Math.cos(azRad);

    this.camera.position.set(camX, camY, camZ);
    const isDesktop = window.innerWidth >= 900;
    const targetShiftX = isDesktop ? shot.offsetX * shot.frame * 0.5 : 0;
    const targetShiftY = shot.offsetY * shot.frame * 0.5;
    this.camera.lookAt(-targetShiftX, targetShiftY, 0);

    // Update scroll-driven reveals (never IntersectionObserver)
    this.updateScrollReveals(this.scrollSmooth, shot.activeCueId);

    // Update 3D projected callout labels when exploded
    this.updateCallouts(e);

    if (this.grainPass) {
      this.grainPass.uniforms.uTime.value = this.simTime;
    }

    this.composer.render();
  }

  private updateScrollReveals(progress: number, activeCueId: string): void {
    for (const el of this.revealEls) {
      const start = Number(el.dataset.revealStart ?? 0);
      const end = Number(el.dataset.revealEnd ?? 1);
      const visible = progress >= start && progress <= end;
      el.classList.toggle('is-active', visible);
      const local = Math.max(0, Math.min(1, (progress - start) / Math.max(0.01, end - start)));
      el.style.setProperty('--beat-progress', local.toFixed(3));
    }

    document.querySelectorAll<HTMLElement>('[data-beat-dot]').forEach((dot) => {
      dot.classList.toggle('is-active', dot.dataset.beatDot === activeCueId);
    });
  }

  private updateCallouts(explodeProgress: number): void {
    if (!this.calloutRefs) return;
    const { layer } = this.calloutRefs;
    const visible = explodeProgress > 0.45 && !this.paused;
    layer.classList.toggle('is-visible', visible);
    if (!visible) return;

    const w = window.innerWidth;
    const h = window.innerHeight;
    const isCompact = w < 720;
    const leftX = isCompact ? 14 : Math.max(24, w * 0.05);
    const rightX = isCompact ? w - 14 : Math.min(w - 24, w * 0.95);

    const leftParts = this.parts.filter((p) => p.side === 'left');
    const rightParts = this.parts.filter((p) => p.side === 'right');

    const proj = new THREE.Vector3();
    const layoutColumn = (list: ExplodedPartSpec[], side: 'left' | 'right') => {
      const topStart = isCompact ? h * 0.16 : h * 0.24;
      const stepY = isCompact ? 62 : 84;
      list.forEach((p, idx) => {
        const node = this.calloutNodes.get(p.id);
        if (!node) return;

        proj.copy(p.anchorLocal).applyMatrix4(p.obj.matrixWorld).project(this.camera);
        const sx = (proj.x * 0.5 + 0.5) * w;
        const sy = (-proj.y * 0.5 + 0.5) * h;

        const cardY = topStart + idx * stepY;
        const cardX = side === 'left' ? leftX : rightX;
        node.card.style.top = `${Math.round(cardY)}px`;
        if (side === 'left') {
          node.card.style.left = `${Math.round(cardX)}px`;
          node.card.style.right = 'auto';
        } else {
          node.card.style.right = `${Math.round(w - cardX)}px`;
          node.card.style.left = 'auto';
        }

        const anchorCardX = side === 'left' ? cardX + (isCompact ? 115 : 195) : cardX - (isCompact ? 115 : 195);
        const anchorCardY = cardY + 20;
        const midX = (anchorCardX + sx) * 0.5;
        node.line.setAttribute(
          'd',
          `M ${anchorCardX} ${anchorCardY} L ${midX} ${anchorCardY} L ${sx} ${sy}`
        );
        node.dot.setAttribute('cx', String(sx));
        node.dot.setAttribute('cy', String(sy));
      });
    };

    layoutColumn(leftParts, 'left');
    layoutColumn(rightParts, 'right');
  }

  dispose(): void {
    this.setPaused(true);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('scroll', this.onScroll);
    window.removeEventListener('pointermove', this.onPointerMove);

    for (const p of this.parts) {
      p.solidMeshes.forEach((m) => m.geometry.dispose());
      p.wireLines.forEach((l) => l.geometry.dispose());
    }
    this.materials?.dispose();
    this.studioCleanup?.();
    this.renderTarget?.dispose();
    this.composer?.dispose();
    this.renderer?.dispose();
  }
}
