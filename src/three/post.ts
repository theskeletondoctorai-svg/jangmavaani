import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

const FilmGrainShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uAmount: { value: 0.02 },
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

export interface PostPipeline {
  composer: EffectComposer;
  bloomPass: UnrealBloomPass;
  grainPass: ShaderPass;
  resize(width: number, height: number, dpr: number): void;
  dispose(): void;
}

/**
 * Lazy-loaded MSAA HDR -> high-threshold Bloom (glints only) -> ACES -> subtle film grain pipeline.
 */
export function createPostPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  reducedMotion: boolean
): PostPipeline {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const dpr = renderer.getPixelRatio();

  const rt = new THREE.WebGLRenderTarget(
    Math.max(1, Math.floor(width * dpr)),
    Math.max(1, Math.floor(height * dpr)),
    {
      type: THREE.HalfFloatType,
      samples: reducedMotion ? 0 : 4,
    }
  );

  const composer = new EffectComposer(renderer, rt);
  composer.setPixelRatio(dpr);
  composer.setSize(width, height);
  composer.addPass(new RenderPass(scene, camera));

  const bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.34, 0.24, 0.9);
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());

  const grainPass = new ShaderPass(FilmGrainShader);
  grainPass.uniforms.uAmount.value = reducedMotion ? 0 : 0.018;
  composer.addPass(grainPass);

  return {
    composer,
    bloomPass,
    grainPass,
    resize(w: number, h: number, nextDpr: number) {
      composer.setPixelRatio(nextDpr);
      composer.setSize(w, h);
    },
    dispose() {
      rt.dispose();
      composer.dispose();
    },
  };
}
