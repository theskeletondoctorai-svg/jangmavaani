import * as THREE from 'three';

export type BrushPattern = 'circular' | 'radial' | 'striped';

/**
 * Generates procedural tangent-space brushed anisotropy direction textures at boot (zero external assets).
 */
export function createBrushedDirectionTexture(
  pattern: BrushPattern,
  size = 256
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const half = size * 0.5;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - half;
      const dy = y - half;
      const angle = Math.atan2(dy, dx);
      const grain = (Math.sin(x * 0.45 + y * 0.17) + Math.cos(Math.hypot(dx, dy) * 0.9)) * 0.5;

      let dirX = 1;
      let dirY = 0;
      if (pattern === 'circular') {
        dirX = -Math.sin(angle);
        dirY = Math.cos(angle);
      } else if (pattern === 'radial') {
        dirX = Math.cos(angle);
        dirY = Math.sin(angle);
      } else {
        dirX = 0.96;
        dirY = 0.28;
      }

      const idx = (y * size + x) * 4;
      data[idx] = Math.round((dirX * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((dirY * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round(Math.max(0.55, Math.min(1, 0.8 + grain * 0.18)) * 255);
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

export interface TransceiverMaterials {
  chassis: [THREE.MeshPhysicalMaterial, THREE.MeshPhysicalMaterial];
  dial: [THREE.MeshPhysicalMaterial, THREE.MeshPhysicalMaterial];
  bezel: THREE.MeshPhysicalMaterial;
  core: THREE.MeshPhysicalMaterial;
  pip: [THREE.MeshPhysicalMaterial, THREE.MeshPhysicalMaterial];
  glass: THREE.MeshPhysicalMaterial;
  blueprintLine: THREE.LineBasicMaterial;
  blueprintGlassLine: THREE.LineBasicMaterial;
  setPalette(palette: { chassis: string; dial: string; bevel: string; pip: string; core: string; line: string }): void;
  dispose(): void;
}

export function createTransceiverMaterials(): TransceiverMaterials {
  const stripedMap = createBrushedDirectionTexture('striped');
  const circularMap = createBrushedDirectionTexture('circular');
  const radialMap = createBrushedDirectionTexture('radial');

  // Dual materials per extruded part: [satinFace, polishedBevelEdge]
  const chassisSatin = new THREE.MeshPhysicalMaterial({
    color: '#232730',
    metalness: 1,
    roughness: 0.32,
    anisotropy: 0.8,
    anisotropyMap: stripedMap,
    envMapIntensity: 1.25,
  });

  const chassisPolished = new THREE.MeshPhysicalMaterial({
    color: '#9fa6b2',
    metalness: 1,
    roughness: 0.08,
    clearcoat: 0.5,
    clearcoatRoughness: 0.1,
    envMapIntensity: 1.65,
  });

  const dialSatin = new THREE.MeshPhysicalMaterial({
    color: '#a8a296',
    metalness: 1,
    roughness: 0.28,
    anisotropy: 0.8,
    anisotropyMap: circularMap,
    envMapIntensity: 1.35,
  });

  const dialPolished = new THREE.MeshPhysicalMaterial({
    color: '#e6c37d',
    metalness: 1,
    roughness: 0.07,
    clearcoat: 0.65,
    envMapIntensity: 1.75,
  });

  const bezel = new THREE.MeshPhysicalMaterial({
    color: '#59606d',
    metalness: 1,
    roughness: 0.24,
    anisotropy: 0.8,
    anisotropyMap: circularMap,
    clearcoat: 0.25,
    envMapIntensity: 1.4,
  });

  // Heat-tinted iridescent steel + copper core
  const core = new THREE.MeshPhysicalMaterial({
    color: '#d48d55',
    metalness: 1,
    roughness: 0.24,
    anisotropy: 0.8,
    anisotropyMap: radialMap,
    iridescence: 0.85,
    iridescenceIOR: 1.35,
    iridescenceThicknessRange: [140, 480],
    envMapIntensity: 1.45,
  });

  const pipSatin = new THREE.MeshPhysicalMaterial({
    color: '#f2c879',
    metalness: 1,
    roughness: 0.18,
    emissive: '#3b2606',
    emissiveIntensity: 0.4,
  });

  const pipPolished = new THREE.MeshPhysicalMaterial({
    color: '#fff1cc',
    metalness: 1,
    roughness: 0.05,
    emissive: '#f2c879',
    emissiveIntensity: 0.55,
  });

  // Environment-only optical glass (blended additively, zero direct lights in scene -> no fake hot spots)
  const glass = new THREE.MeshPhysicalMaterial({
    color: '#d8e8ff',
    metalness: 0.02,
    roughness: 0.04,
    ior: 1.52,
    reflectivity: 1.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    transparent: true,
    opacity: 0.34,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    envMapIntensity: 1.85,
  });

  const blueprintLine = new THREE.LineBasicMaterial({
    color: '#6ec8ff',
    transparent: true,
    opacity: 0.72,
  });

  const blueprintGlassLine = new THREE.LineBasicMaterial({
    color: '#f2c879',
    transparent: true,
    opacity: 0.88,
  });

  return {
    chassis: [chassisSatin, chassisPolished],
    dial: [dialSatin, dialPolished],
    bezel,
    core,
    pip: [pipSatin, pipPolished],
    glass,
    blueprintLine,
    blueprintGlassLine,
    setPalette(p) {
      chassisSatin.color.set(p.chassis);
      dialSatin.color.set(p.dial);
      dialPolished.color.set(p.bevel);
      pipSatin.color.set(p.pip);
      pipPolished.color.set(p.pip);
      pipPolished.emissive.set(p.pip);
      core.color.set(p.core);
      blueprintLine.color.set(p.line);
    },
    dispose() {
      stripedMap.dispose();
      circularMap.dispose();
      radialMap.dispose();
      [
        chassisSatin,
        chassisPolished,
        dialSatin,
        dialPolished,
        bezel,
        core,
        pipSatin,
        pipPolished,
        glass,
        blueprintLine,
        blueprintGlassLine,
      ].forEach((m) => m.dispose());
    },
  };
}
