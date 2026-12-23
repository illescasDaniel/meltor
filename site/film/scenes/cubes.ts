import * as THREE from "three";
import type { Scene } from "meltor-plugin-threejs";

export const meta = { duration: 4 };
const COLUMNS = 360, ROWS = 220, STEP = 0.1; // 79,200 cubes

/** Inside of the play button, 0 to 1 with a soft edge. */
function play(x: number, z: number): number {
  const k = (x + 2.6) / 5.4, half = 3 * (1 - k), d = Math.min(half - Math.abs(z), x + 2.6);
  return THREE.MathUtils.smoothstep(d, 0, 0.35);
}

/** The two code brackets at its sides. */
function bracket(x: number, z: number): number {
  const p = [Math.abs(x) - 6, Math.abs(z)] as const, k = THREE.MathUtils.clamp((p[1] * 2.8 - p[0] * 1.7) / (1.7 ** 2 + 2.8 ** 2), 0, 1);
  return THREE.MathUtils.smoothstep(0.42 - Math.hypot(p[0] + 1.7 * k, p[1] - 2.8 * k), 0, 0.1);
}

const scene: Scene = ({ canvas, width, height }) => {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setSize(width, height, false);
  renderer.shadowMap.enabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const world = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, width / height, 0.1, 100);
  world.background = new THREE.Color("#DDE8EA");
  world.fog = new THREE.Fog("#DDE8EA", 16, 30);
  world.add(new THREE.HemisphereLight("#FFFFFF", "#7FA6AC", 1.7));
  const sun = new THREE.DirectionalLight("#FFF1DC", 4.2);
  sun.position.set(-9, 9, -5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(8192, 8192);
  Object.assign(sun.shadow.camera, { left: -20, right: 20, top: 16, bottom: -16, near: 0.1, far: 50 });
  sun.shadow.bias = -0.0004;
  world.add(sun);

  const cubes = new THREE.InstancedMesh(new THREE.BoxGeometry(STEP * 0.86, 1, STEP * 0.86).translate(0, 0.5, 0), new THREE.MeshStandardMaterial({ roughness: 0.42 }), COLUMNS * ROWS);
  cubes.castShadow = cubes.receiveShadow = true;
  cubes.frustumCulled = false;
  world.add(cubes);
  const low = new THREE.Color("#0F9F92"), mid = new THREE.Color("#FF8A1F"), high = new THREE.Color("#FFC46B"), core = new THREE.Color("#FF7A12"), paper = new THREE.Color("#F4F8F8"), c = new THREE.Color(), m = new THREE.Matrix4();

  return (t) => {
    const form = THREE.MathUtils.smootherstep(t, 1.7, 2.6);
    for (let r = 0, i = 0; r < ROWS; r++) for (let q = 0; q < COLUMNS; q++, i++) {
      const x = (q - COLUMNS / 2) * STEP, z = (r - ROWS / 2) * STEP, d = Math.hypot(x, z);
      // A ring leaves the middle on every beat.
      const wave = 0.85 + 0.75 * Math.sin(d * 1.5 - t * Math.PI * 2) * Math.exp(-d * 0.09) + 0.28 * Math.sin(x * 0.7 + t) * Math.cos(z * 0.9 - t);
      const inside = play(x, z), side = bracket(x, z), logo = 0.14 + side * 0.9 + inside * (1.5 + 0.12 * Math.sin(d * 3 - t * Math.PI * 2)) + 0.05 * Math.sin(d * 2 - t * Math.PI * 2);
      const h = Math.max(0.04, THREE.MathUtils.lerp(wave, logo, form));
      cubes.setMatrixAt(i, m.makeScale(1, h, 1).setPosition(x, 0, z));
      c.copy(low).lerp(mid, THREE.MathUtils.smoothstep(h, 0.35, 1.05)).lerp(high, THREE.MathUtils.smoothstep(h, 1.1, 1.75));
      if (form > 0) c.lerp(inside > 0.4 ? core : side > 0.4 ? low : paper, form * 0.9);
      cubes.setColorAt(i, c);
    }
    cubes.instanceMatrix.needsUpdate = true;
    cubes.instanceColor!.needsUpdate = true;
    const e = THREE.MathUtils.smootherstep(t, 0.6, 3.1), a = -0.55 + 0.55 * e;
    camera.position.set(Math.sin(a) * 13, 3 + 13.5 * e, Math.cos(a) * (12 - 4 * e));
    camera.lookAt(0, 0.4, 0);
    renderer.render(world, camera);
  };
};
export default scene;
