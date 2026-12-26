import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

// Flow Wave harmonized with Obsidian Cyan (#05070A / #38BDF8 / #00F0A0)
const BG_COLOR = '#05070A';
const FLAME_COLOR = '#38BDF8';
const FLAME_COLOR_2 = '#00F0A0';
const FLAME_AMT = 0.12;
const ATMO_COLOR = '#7DD3FC';
const ATMO_COUNT_DESKTOP = 260;
const ATMO_COUNT_MOBILE = 120;
const ATMO_SIZE = 22;
const ATMO_SPEED = 0.85;
const COLOR_LOW = '#09111B';
const COLOR_HIGH = '#38BDF8';
const COLOR_MINT = '#00F0A0';
const OPACITY = 0.24;
const POINT_SIZE = 5.2;
const BRIGHTNESS = 0.42;
const WAVE_HEIGHT = 3;
const FLOW = 1;
const TILT = 0;
const SCALE = 0.275;
const SCROLL_RISE = 1.0;
const CAM_START_Y = 7;
const CAM_START_Z = 16;
const CAM_END_Y = 0.8;
const CAM_END_Z = -2;
const LOOK_START_Z = 2;
const LOOK_END_Z = -16;
const PARALLAX = 1.2;
const POINTER_RADIUS = 7.0;
const POINTER_STRENGTH = 0.9;

const SNOISE = `
vec4 permute(vec4 x){return mod(((x*34.0)+1.0)*x, 289.0);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159 - 0.85373472095314 * r;}
float snoise(vec3 v){
  const vec2 C = vec2(1.0/6.0, 1.0/3.0); const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy)); vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz); vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy); vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + 1.0 * C.xxx; vec3 x2 = x0 - i2 + 2.0 * C.xxx; vec3 x3 = x0 - 1.0 + 3.0 * C.xxx;
  i = mod(i, 289.0);
  vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 1.0/7.0; vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z); vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy; vec4 y = y_ * ns.x + ns.yyyy; vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy); vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0)*2.0 + 1.0; vec4 s1 = floor(b1)*2.0 + 1.0; vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy; vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww;
  vec3 p0 = vec3(a0.xy,h.x); vec3 p1 = vec3(a0.zw,h.y); vec3 p2 = vec3(a1.xy,h.z); vec3 p3 = vec3(a1.zw,h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2, p2), dot(p3,p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.5 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0); m = m * m;
  return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}
`;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function hexToVec3(hex: string): THREE.Vector3 {
  const n = parseInt(hex.slice(1), 16);
  return new THREE.Vector3(
    ((n >> 16) & 255) / 255,
    ((n >> 8) & 255) / 255,
    (n & 255) / 255
  );
}

const FinalCompositeShader = {
  uniforms: {
    tDiffuse: { value: null },
    iTime: { value: 0 },
    uBg: { value: hexToVec3(BG_COLOR) },
    uFlameA: { value: hexToVec3(FLAME_COLOR) },
    uFlameB: { value: hexToVec3(FLAME_COLOR_2) },
    uFlameAmt: { value: FLAME_AMT },
    uPulse: { value: 0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform float iTime;
    uniform sampler2D tDiffuse;
    uniform vec3 uBg;
    uniform vec3 uFlameA;
    uniform vec3 uFlameB;
    uniform float uFlameAmt;
    uniform float uPulse;
    varying vec2 vUv;

    vec3 warp3d(vec3 pos, float t) {
      float curv = 0.8, a = 1.9, b = 0.7;
      pos *= 2.0;
      pos.x += curv * sin(t + a * pos.y) + t * b; pos.y += curv * cos(t + a * pos.x);
      pos.y += curv * sin(t + a * pos.z) + t * b; pos.z += curv * cos(t + a * pos.y);
      pos.z += curv * sin(t + a * pos.x) + t * b; pos.x += curv * cos(t + a * pos.z);
      return 0.5 + 0.5 * cos(pos.xyz + vec3(1.0, 2.0, 4.0));
    }

    void main() {
      vec2 uv = 2.0 * vUv - 1.0;
      vec3 w = pow(warp3d(vec3(uv.x, sin(uv.y), uv.y), iTime * 1.5), vec3(1.5));
      vec3 flame = 1.5 * uFlameA * w.x;
      flame *= w.y;
      flame += uFlameB * w.z;
      flame *= smoothstep(0.25, 1.0, abs(uv.y));
      float md = smoothstep(-0.7, 1.0, -uv.y * uv.x);
      flame *= md * md;
      vec3 bg = uBg * (1.0 - 0.4 * length(uv));
      vec3 sceneCol = texture2D(tDiffuse, vUv).rgb;
      float flameGain = uFlameAmt * (1.0 + uPulse * 0.45);
      gl_FragColor = vec4(bg + flame * flameGain + sceneCol, 1.0);
    }
  `,
};

export interface FlowWaveController {
  setPaused(paused: boolean): void;
  setEnabled(on: boolean): void;
  isEnabled(): boolean;
  setOverclock(on: boolean): void;
  setAudioPulse(bass: number, high: number): void;
  dispose(): void;
}

export function createFlowWave(canvas: HTMLCanvasElement): FlowWaveController | null {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const devMem = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
  const lowPower = reduced || (typeof devMem === 'number' && devMem <= 2);

  let enabled = true;
  try {
    enabled = localStorage.getItem('jv.flowWave') !== 'off';
  } catch {}
  if (lowPower) return null;

  const isMobile = window.innerWidth < 768;
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: isMobile ? 'default' : 'high-performance',
    });
  } catch {
    canvas.hidden = true;
    return null;
  }

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  scene.fog = new THREE.Fog(0x000000, 0, 15);

  const camera = new THREE.PerspectiveCamera(
    45,
    window.innerWidth / Math.max(1, window.innerHeight),
    0.1,
    400
  );
  camera.position.set(0, CAM_START_Y, CAM_START_Z);
  scene.add(camera);

  // Main Flow Wave particle sheet (reshaped from sphere)
  const segX = isMobile ? 112 : 200;
  const segY = isMobile ? 280 : 600;
  const waveGeo = new THREE.SphereGeometry(4.2, segX, segY);
  const waveUniforms = {
    uTime: { value: 0 },
    uStream: { value: 0 },
    uAppear: { value: 0 },
    uColLow: { value: hexToVec3(COLOR_LOW) },
    uColHigh: { value: hexToVec3(COLOR_HIGH) },
    uColMint: { value: hexToVec3(COLOR_MINT) },
    uOpacity: { value: OPACITY },
    uSize: { value: POINT_SIZE },
    uBrightness: { value: BRIGHTNESS },
    uWaveHeight: { value: WAVE_HEIGHT },
    uFlow: { value: FLOW },
    uScale: { value: SCALE },
    uCursor: { value: new THREE.Vector3() },
    uRepelRadius: { value: POINTER_RADIUS },
    uRepelStrength: { value: POINTER_STRENGTH },
    uActivity: { value: 0 },
  };

  const waveMat = new THREE.ShaderMaterial({
    uniforms: waveUniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: `
      uniform float uTime; uniform float uStream; uniform float uSize; uniform float uWaveHeight; uniform float uFlow; uniform float uScale;
      uniform vec3 uColLow; uniform vec3 uColHigh; uniform vec3 uColMint;
      uniform vec3 uCursor; uniform float uRepelRadius; uniform float uRepelStrength; uniform float uActivity;
      varying float vFade; varying vec3 vColor;
      ${SNOISE}
      void main() {
        vec3 wp = vec3(position.x * 13.0, 0.0, position.z * 25.0);
        wp.x += position.y * 6.0;
        float zc = wp.z + uStream;
        float wn = snoise(vec3(wp.x * 0.08, zc * 0.08, uTime * 0.15 * uFlow)) * 2.0;
        wn += snoise(vec3(wp.x * 0.16, zc * 0.16, uTime * 0.3 * uFlow)) * 0.8;
        wp.y += wn * uWaveHeight;

        vec3 finalPos = wp * uScale;
        vec4 modelPosition = modelMatrix * vec4(finalPos, 1.0);
        vec3 toP = modelPosition.xyz - uCursor;
        float cd = length(toP);
        float fall = smoothstep(uRepelRadius, 0.0, cd);
        modelPosition.xyz += normalize(toP + vec3(0.0001)) * fall * uRepelStrength * uActivity;
        vec4 mvPosition = viewMatrix * modelPosition;

        float colMix = smoothstep(-3.0, 3.0, position.y + position.x * 0.5);
        vec3 baseTone = mix(uColLow, uColHigh, clamp(colMix, 0.0, 1.0));
        float crest = smoothstep(0.45, 1.9, wn);
        vColor = mix(baseTone, uColMint, clamp(crest * 0.72, 0.0, 1.0));
        vFade = 1.0;

        gl_PointSize = uSize * (10.0 / max(0.5, -mvPosition.z));
        gl_PointSize = max(gl_PointSize, 1.5);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform float uOpacity; uniform float uBrightness; uniform float uAppear;
      varying float vFade; varying vec3 vColor;
      void main() {
        vec2 xy = gl_PointCoord - 0.5;
        float ll = length(xy);
        if (ll > 0.5) discard;
        float a = smoothstep(0.5, 0.1, ll);
        gl_FragColor = vec4(vColor * uBrightness, vFade * a * uOpacity * uAppear);
      }
    `,
  });

  const wavePoints = new THREE.Points(waveGeo, waveMat);
  wavePoints.frustumCulled = false;
  const waveGroup = new THREE.Group();
  waveGroup.add(wavePoints);
  scene.add(waveGroup);

  // Camera-attached drifting ambient motes
  const moteCount = isMobile ? ATMO_COUNT_MOBILE : ATMO_COUNT_DESKTOP;
  const moteGeo = new THREE.BufferGeometry();
  const motePos = new Float32Array(moteCount * 3);
  const moteSizes = new Float32Array(moteCount);
  const moteSeeds = new Float32Array(moteCount);
  for (let i = 0; i < moteCount; i++) {
    motePos[i * 3] = 2 * Math.random() - 1;
    motePos[i * 3 + 1] = 2 * Math.random() - 1;
    motePos[i * 3 + 2] = 2 * Math.random() - 1;
    moteSizes[i] = ATMO_SIZE * (0.4 + Math.random());
    moteSeeds[i] = Math.random();
  }
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
  moteGeo.setAttribute('size', new THREE.BufferAttribute(moteSizes, 1));
  moteGeo.setAttribute('seed', new THREE.BufferAttribute(moteSeeds, 1));

  const atmoMat = new THREE.ShaderMaterial({
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: hexToVec3(ATMO_COLOR) },
      uRes: {
        value: new THREE.Vector2(
          window.innerWidth * Math.min(window.devicePixelRatio || 1, 1.75),
          window.innerHeight * Math.min(window.devicePixelRatio || 1, 1.75)
        ),
      },
    },
    vertexShader: `
      attribute float size; attribute float seed; uniform float uTime; uniform vec2 uRes;
      varying float vA;
      vec3 warp(vec3 p, float t){ float c=0.9,a=1.9,b=0.02,s=0.05; p*=2.;
        p.x+=c*sin(s*t+a*p.y)+t*b; p.y+=c*cos(s*t+a*p.x); p.y+=c*sin(s*t+a*p.z)+t*b;
        p.z+=c*cos(s*t+a*p.y); p.z+=c*sin(s*t+a*p.x)+t*b; p.x+=c*cos(s*t+a*p.z);
        return cos(p+vec3(1,2,4)); }
      void main(){
        vec3 v = position*4.0 + warp(position, uTime)*1.2;
        vec4 mv = modelViewMatrix * vec4(v, 1.0);
        float r = length(v); float farF = 1.0 - smoothstep(5.0, 6.5, r); float nearF = smoothstep(0.0, 0.5, -mv.z);
        vA = farF * nearF;
        gl_PointSize = size * uRes.y / 900.0 / max(0.5, -mv.z); gl_PointSize = max(gl_PointSize, 1.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor; varying float vA;
      void main(){ vec2 p = gl_PointCoord - 0.5; float l = length(p); if (l > 0.5) discard;
        float tex = smoothstep(0.5, 0.0, l); gl_FragColor = vec4(uColor * tex, tex * vA * 0.6); }
    `,
  });

  const atmoPoints = new THREE.Points(moteGeo, atmoMat);
  atmoPoints.frustumCulled = false;
  scene.add(atmoPoints);

  // Single-pass HDR bloom + corner-flame composite (mobile-friendly vs triple composer passes)
  const composer = new EffectComposer(renderer);
  const renderPass = new RenderPass(scene, camera);
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    0.42,
    0.55,
    0.06
  );
  const finalPass = new ShaderPass(FinalCompositeShader);
  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(finalPass);

  let scrollTarget = 0;
  let scrollSmooth = 0;
  let scrollCurrent = 0;
  const mouseTarget = { x: 0, y: 0 };
  const mouse = { x: 0, y: 0 };
  const pointer = {
    world: new THREE.Vector3(),
    activity: 0,
    active: false,
    lastMove: performance.now(),
  };

  const _ndc = new THREE.Vector3();
  const _dir = new THREE.Vector3();
  const _tgt = new THREE.Vector3();

  function updatePointerWorld(): void {
    _tgt.set(0, 0, 0);
    if (pointer.active) {
      _ndc.set(mouse.x, mouse.y, 0.5).unproject(camera);
      _dir.copy(_ndc).sub(camera.position).normalize();
      const dn = _dir.z;
      if (Math.abs(dn) > 1e-4) {
        const tt = -camera.position.z / dn;
        if (tt > 0 && Number.isFinite(tt)) {
          _tgt.copy(camera.position).addScaledVector(_dir, tt);
        }
      }
    }
    pointer.world.lerp(_tgt, 0.12);
    const idle = (performance.now() - pointer.lastMove) / 1000;
    pointer.activity += ((pointer.active && idle < 3 ? 1 : 0) - pointer.activity) * 0.06;
  }

  const updateScroll = () => {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    scrollTarget = max > 0 ? clamp(window.scrollY / max, 0, 1) : 0;
  };

  const onPointerMove = (e: PointerEvent) => {
    mouseTarget.x = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
    mouseTarget.y = -((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1);
    pointer.active = true;
    pointer.lastMove = performance.now();
  };
  const onPointerLeave = () => {
    pointer.active = false;
  };

  const resize = () => {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const mobileNow = w < 768;
    const dpr = Math.min(window.devicePixelRatio || 1, mobileNow ? 1.5 : 1.75);
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    composer.setPixelRatio(dpr);
    composer.setSize(w, h);
    bloomPass.resolution.set(w, h);
    atmoMat.uniforms.uRes.value.set(w * dpr, h * dpr);
    updateScroll();
  };

  window.addEventListener('scroll', updateScroll, { passive: true });
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerleave', onPointerLeave, { passive: true });
  window.addEventListener('resize', resize, { passive: true });
  resize();

  const appearStart = performance.now();
  let t0 = performance.now() / 1000;
  let stream = 0;
  let audioPulse = 0;
  let audioTarget = 0;
  let overclock = document.documentElement.dataset.overclock === 'on';
  let paused = false;
  let disposed = false;
  let rafId = 0;

  const drawFrame = () => {
    const nowMs = performance.now();
    const t = nowMs / 1000;
    const dt = Math.min(0.05, Math.max(0.001, t - t0));
    t0 = t;

    scrollSmooth = lerp(scrollSmooth, scrollTarget, 0.1);
    scrollCurrent = lerp(scrollCurrent, scrollSmooth, 0.06);
    mouse.x = lerp(mouse.x, mouseTarget.x, 0.06);
    mouse.y = lerp(mouse.y, mouseTarget.y, 0.06);
    audioPulse = lerp(audioPulse, audioTarget, 0.12);
    audioTarget *= 0.88;

    const flowScale = overclock ? 1.65 : 1.0;
    stream += dt * (FLOW * flowScale * 2.0) * 4.0;
    waveUniforms.uTime.value = t;
    waveUniforms.uStream.value = stream;
    waveUniforms.uWaveHeight.value =
      WAVE_HEIGHT * (1 + scrollCurrent * SCROLL_RISE + audioPulse * 0.22);
    waveUniforms.uBrightness.value =
      BRIGHTNESS * (overclock ? 1.28 : 1.0) * (1 + audioPulse * 0.32);

    const ea = Math.min(scrollCurrent / 0.35, 1.0);
    const e = ea * ea * (3 - 2 * ea);
    const camY = lerp(CAM_START_Y, CAM_END_Y, e);
    const camZ = lerp(CAM_START_Z, CAM_END_Z, e);
    camera.position.set(mouse.x * PARALLAX, camY + mouse.y * PARALLAX * 0.3, camZ);
    camera.lookAt(mouse.x * PARALLAX * 0.5, lerp(0.0, 0.6, e), lerp(LOOK_START_Z, LOOK_END_Z, e));
    waveGroup.rotation.x = -TILT;
    waveGroup.rotation.y = 0;

    updatePointerWorld();
    waveUniforms.uCursor.value.copy(pointer.world);
    waveUniforms.uActivity.value = pointer.activity;

    const elapsed = (nowMs - appearStart) / 1000;
    waveUniforms.uAppear.value = Math.max(0, Math.min(1, (elapsed - 0.2) / 1.4));

    atmoMat.uniforms.uTime.value = t * ATMO_SPEED * 8.0;
    atmoPoints.position.copy(camera.position);

    finalPass.uniforms.iTime.value = t;
    finalPass.uniforms.uPulse.value = clamp(audioPulse + (overclock ? 0.35 : 0), 0, 1);
    bloomPass.strength = 0.42 + (overclock ? 0.18 : 0) + audioPulse * 0.16;

    composer.render();
  };

  // Bound full-screen bloom cost on high-refresh displays and software WebGL.
  let lastFrame = -Infinity;
  const loop = (now: number) => {
    if (disposed || paused || !enabled || document.hidden) {
      rafId = 0;
      return;
    }
    if (now - lastFrame >= 32) {
      lastFrame = now;
      drawFrame();
    }
    rafId = window.requestAnimationFrame(loop);
  };

  const syncVisibilityAndRun = () => {
    const shouldRun = enabled && !paused && !disposed && !document.hidden;
    canvas.hidden = !enabled;
    canvas.classList.toggle('is-ready', enabled);
    if (shouldRun && !rafId) {
      t0 = performance.now() / 1000;
      rafId = window.requestAnimationFrame(loop);
    } else if (!shouldRun && rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const onVisibilityChange = () => syncVisibilityAndRun();
  const onContextLost = (e: Event) => {
    e.preventDefault();
    paused = true;
    syncVisibilityAndRun();
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  canvas.addEventListener('webglcontextlost', onContextLost);
  syncVisibilityAndRun();

  return {
    setPaused(nextPaused: boolean) {
      paused = nextPaused;
      syncVisibilityAndRun();
    },
    setEnabled(on: boolean) {
      enabled = on;
      try {
        localStorage.setItem('jv.flowWave', on ? 'on' : 'off');
      } catch {}
      syncVisibilityAndRun();
    },
    isEnabled: () => enabled,
    setOverclock(on: boolean) {
      overclock = on;
    },
    setAudioPulse(bass: number, high: number) {
      audioTarget = Math.max(audioTarget, clamp(bass * 0.7 + high * 0.4, 0, 1));
    },
    dispose() {
      disposed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', updateScroll);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      waveGeo.dispose();
      waveMat.dispose();
      moteGeo.dispose();
      atmoMat.dispose();
      composer.dispose();
      renderer.dispose();
    },
  };
}
