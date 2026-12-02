import * as THREE from 'three';

/**
 * Bakes an offscreen dark photo studio (one off-axis key softbox + two tall vertical strip edge lights)
 * into scene.environment via PMREMGenerator.
 */
export function buildStudioEnvironment(renderer: THREE.WebGLRenderer): {
  envTexture: THREE.Texture;
  dispose(): void;
} {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const studio = new THREE.Scene();
  studio.background = new THREE.Color('#050608');

  const panelGeos: THREE.BufferGeometry[] = [];
  const panelMats: THREE.Material[] = [];

  const addPanel = (
    w: number,
    h: number,
    intensity: number,
    pos: [number, number, number],
    colorHex = '#ffffff'
  ) => {
    const geo = new THREE.PlaneGeometry(w, h);
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(colorHex).multiplyScalar(intensity),
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.lookAt(0, 0, 0);
    studio.add(mesh);
    panelGeos.push(geo);
    panelMats.push(mat);
  };

  // Off-axis key softbox (warm-neutral studio highlight)
  addPanel(22, 14, 3.4, [-22, 20, 20], '#fff5e6');
  // Tall vertical strip edge light (cool rim right)
  addPanel(2.4, 34, 7.0, [30, 4, 12], '#dcebff');
  // Secondary vertical strip light (warm brass rim back-left)
  addPanel(2.0, 30, 5.2, [-26, -3, -22], '#ffdba6');
  // Subtle overhead fill card
  addPanel(16, 10, 1.3, [4, 28, -6], '#9fb8e8');

  const rt = pmrem.fromScene(studio, 0.035);
  panelGeos.forEach((g) => g.dispose());
  panelMats.forEach((m) => m.dispose());
  pmrem.dispose();

  return {
    envTexture: rt.texture,
    dispose() {
      rt.dispose();
    },
  };
}
