import * as THREE from 'three';

import { createTransceiverGeometries } from './geometry';
import { createTransceiverMaterials, type TransceiverMaterials } from './materials';
import { buildStudioEnvironment } from './studio';
import { easeOutCubic, sampleCues } from './cues';
import type { PostPipeline } from './post';
import { synth } from '../audio/synth';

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

export class JangamavaaniThreeEngine {
  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private post: PostPipeline | null = null;

  private root = new THREE.Group();
  private dialAssembly = new THREE.Group();
  private coreMesh: THREE.Mesh | null = null;
  private haloMesh: THREE.Mesh | null = null;
  private haloMat: THREE.MeshBasicMaterial | null = null;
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
  private lowPower = false;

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
    const devMem = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
    this.lowPower = this.reducedMotion || (typeof devMem === 'number' && devMem <= 2);
    this.camera = new THREE.PerspectiveCamera(34, window.innerWidth / Math.max(1, window.innerHeight), 1, 800);
    this.scene.add(this.root);
  }

  async init(
    calloutRefs?: CalloutDomRefs,
    onProgress?: (pct: number, stage: string) => void
  ): Promise<boolean> {
    this.calloutRefs = calloutRefs ?? null;
    this.revealEls = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'));

    try {
      onProgress?.(15, 'Initializing WebGL studio');
      const renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        alpha: true,
        powerPreference: this.lowPower ? 'low-power' : 'high-performance',
      });
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer = renderer;

      const isMobile = window.innerWidth < 800;
      const baseDpr = this.lowPower
        ? 1
        : Math.min(window.devicePixelRatio || 1, isMobile ? 1.75 : 2);
      renderer.setPixelRatio(baseDpr);
      renderer.setSize(window.innerWidth, window.innerHeight, false);

      // PMREM Photo Studio (no direct scene lights -> glass has zero fake hot spots)
      onProgress?.(38, 'Baking PMREM environment');
      const studio = buildStudioEnvironment(renderer);
      this.scene.environment = studio.envTexture;
      this.studioCleanup = studio.dispose;

      onProgress?.(62, 'Machining transceiver geometry');
      this.buildDeviceModel();
      this.setupCalloutDom();
      this.bindEvents();

      // Code-split post-processing so low-power / reduced-motion devices skip the extra passes
      onProgress?.(80, 'Configuring ACES HDR pipeline');
      if (!this.lowPower) {
        const { createPostPipeline } = await import('./post');
        this.post = createPostPipeline(renderer, this.scene, this.camera, this.reducedMotion);
      }

      // Pre-compile shaders behind initial loader curtain
      onProgress?.(92, 'Precompiling studio shaders');
      await renderer.compileAsync(this.scene, this.camera);

      this.updateScrollFromDom();
      this.scrollSmooth = this.scrollTarget;
      this.renderFrame(0.016, true);
      if (!this.reducedMotion && !document.hidden) {
        this.startLoop();
      }
      onProgress?.(100, 'Studio ready');
      return true;
    } catch {
      onProgress?.(100, 'Studio ready');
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

    // 6. Subtle Acoustic Resonance Halo (responds to Hold-to-Power-Up & single clock)
    const haloGeo = new THREE.TorusGeometry(16.6, 0.12, 12, 84);
    haloGeo.rotateX(Math.PI / 2);
    const haloMat = new THREE.MeshBasicMaterial({
      color: '#38BDF8',
      transparent: true,
      opacity: 0.24,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const haloMesh = new THREE.Mesh(haloGeo, haloMat);
    haloMesh.position.set(0, -1.6, 0);
    this.root.add(haloMesh);
    this.haloMesh = haloMesh;
    this.haloMat = haloMat;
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
      const strong = document.createElement('strong');
      strong.textContent = p.label;
      const spec = document.createElement('span');
      spec.textContent = p.spec;
      card.append(strong, spec);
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
    document.addEventListener('visibilitychange', this.onVisibilityChange);

    // Clickable beat pills smoothly scroll to that 3D camera beat
    const beatOffsets: Record<string, number> = {
      hero: 0,
      closeup: 0.25,
      apart: 0.52,
      around: 0.77,
      rebuild: 1.0,
    };
    document.querySelectorAll<HTMLElement>('[data-beat-dot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const scroller = document.getElementById('showcaseTrack');
        if (!scroller) return;
        const pct = beatOffsets[btn.dataset.beatDot ?? 'hero'] ?? 0;
        const trackTop = scroller.getBoundingClientRect().top + window.scrollY;
        const maxScroll = Math.max(1, scroller.scrollHeight - window.innerHeight);
        synth.tap();
        window.scrollTo({
          top: Math.round(trackTop + maxScroll * pct),
          behavior: this.reducedMotion ? 'auto' : 'smooth',
        });
      });
    });
  }

  private onVisibilityChange = () => {
    if (document.hidden) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    } else if (!this.paused && !this.reducedMotion && !this.rafId) {
      this.lastTime = 0;
      this.startLoop();
    }
  };

  private onScroll = () => {
    this.updateScrollFromDom();
    if (this.reducedMotion && !this.paused) {
      this.scrollSmooth = this.scrollTarget;
      this.renderFrame(0.016, true);
    }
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
    } else if (!this.reducedMotion && !document.hidden && !this.rafId) {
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
      'obsidian-cyan': { chassis: '#141B26', dial: '#A8B3C2', bevel: '#38BDF8', pip: '#38BDF8', core: '#00F0A0', line: '#38BDF8' },
      'oled-stealth': { chassis: '#12151C', dial: '#CBD5E1', bevel: '#E2E8F0', pip: '#E2E8F0', core: '#38BDF8', line: '#E2E8F0' },
      'midnight-cobalt': { chassis: '#131D33', dial: '#A8BDD8', bevel: '#3B82F6', pip: '#3B82F6', core: '#38BDF8', line: '#60A5FA' },
      'void-emerald': { chassis: '#11221B', dial: '#A7C4B7', bevel: '#00F0A0', pip: '#00F0A0', core: '#2DD4BF', line: '#00F0A0' },
      'abyssal-indigo': { chassis: '#18182E', dial: '#B4B9DC', bevel: '#818CF8', pip: '#818CF8', core: '#38BDF8', line: '#818CF8' },
      'crt-phosphor': { chassis: '#07120B', dial: '#86EFAC', bevel: '#22C55E', pip: '#22C55E', core: '#4ADE80', line: '#22C55E' },
      obsidian: { chassis: '#141B26', dial: '#A8B3C2', bevel: '#38BDF8', pip: '#38BDF8', core: '#00F0A0', line: '#38BDF8' },
    };
    const chosen = map[themeId] ?? map['obsidian-cyan'];
    this.materials.setPalette(chosen);
    if (this.haloMat) {
      this.haloMat.color.set(chosen.pip);
    }
    if (this.reducedMotion || this.paused) {
      this.renderFrame(0.016, true);
    }
  }

  private onResize = () => {
    if (!this.renderer) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const isMobile = w < 800;
    const dpr = this.lowPower
      ? 1
      : Math.min(window.devicePixelRatio || 1, isMobile ? 1.75 : 2) * this.resScale;

    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.post?.resize(w, h, dpr);
  };

  private startLoop(): void {
    const tick = (now: number) => {
      if (this.paused || document.hidden) return;
      const dt = this.lastTime ? Math.min(0.05, (now - this.lastTime) / 1000) : 0.016;
      this.lastTime = now;

      this.monitorFps(now, dt);
      this.renderFrame(dt, false);
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private monitorFps(now: number, dt: number): void {
    if (dt <= 0 || this.lowPower) return;
    this.fpsSamples.push(1 / dt);
    if (this.fpsSamples.length > 35) this.fpsSamples.shift();
    if (now - this.lastQualityCheck < 1800 || this.fpsSamples.length < 20) return;
    this.lastQualityCheck = now;

    const avg = this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length;
    if (avg < 40) {
      if (this.resScale > 0.72) {
        this.resScale = Math.max(0.68, this.resScale - 0.16);
        this.onResize();
      } else if (this.bloomEnabled && this.post) {
        this.bloomEnabled = false;
        this.post.bloomPass.enabled = false;
      }
    }
  }

  private renderFrame(dt: number, immediate: boolean): void {
    if (!this.renderer) return;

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

    // Mechanical motion & subtle studio suspension float driven from single clock
    const floatAmp = this.reducedMotion ? 0 : (1 - shot.explode * 0.7) * 0.42;
    this.root.position.y = Math.sin(this.simTime * 1.15) * floatAmp;
    this.dialAssembly.rotation.y = this.simTime * 0.35 + this.holdPower * 1.6;
    if (this.coreMesh) {
      this.coreMesh.rotation.y = -this.simTime * 0.55;
      const pulse = 1 + Math.sin(this.simTime * 3.0) * (0.012 + this.holdPower * 0.035);
      this.coreMesh.scale.set(pulse, 1, pulse);
    }
    if (this.haloMesh && this.haloMat) {
      const hScale = 1 + this.holdPower * 0.22 + Math.sin(this.simTime * 2.2) * 0.025;
      this.haloMesh.scale.set(hScale, 1, hScale);
      this.haloMesh.visible = !this.blueprint;
      this.haloMat.opacity = 0.16 + this.holdPower * 0.46;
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

    // Drive text reveals directly from scroll progress (never IntersectionObserver)
    this.updateScrollReveals(this.scrollSmooth, shot.activeCueId);
    this.updateCallouts(e);

    if (this.post) {
      this.post.grainPass.uniforms.uTime.value = this.simTime;
      this.post.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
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
    const leftX = isCompact ? 12 : Math.max(24, w * 0.05);
    const rightX = isCompact ? w - 12 : Math.min(w - 24, w * 0.95);

    const leftParts = this.parts.filter((p) => p.side === 'left');
    const rightParts = this.parts.filter((p) => p.side === 'right');

    const proj = new THREE.Vector3();
    const layoutColumn = (list: ExplodedPartSpec[], side: 'left' | 'right') => {
      const projected = list
        .map((p) => {
          proj.copy(p.anchorLocal).applyMatrix4(p.obj.matrixWorld).project(this.camera);
          return {
            part: p,
            sx: (proj.x * 0.5 + 0.5) * w,
            sy: (-proj.y * 0.5 + 0.5) * h,
          };
        })
        // Top-most 3D part maps to top-most card so leader lines never cross
        .sort((a, b) => a.sy - b.sy);

      const topStart = isCompact ? h * 0.22 : h * 0.28;
      const stepY = isCompact ? 68 : 88;
      projected.forEach(({ part: p, sx, sy }, idx) => {
        const node = this.calloutNodes.get(p.id);
        if (!node) return;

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

        const anchorCardX = side === 'left' ? cardX + (isCompact ? 136 : 196) : cardX - (isCompact ? 136 : 196);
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
    document.removeEventListener('visibilitychange', this.onVisibilityChange);

    for (const p of this.parts) {
      p.solidMeshes.forEach((m) => m.geometry.dispose());
      p.wireLines.forEach((l) => l.geometry.dispose());
    }
    this.materials?.dispose();
    this.haloMesh?.geometry.dispose();
    this.haloMat?.dispose();
    this.studioCleanup?.();
    this.post?.dispose();
    this.renderer?.dispose();
  }
}
