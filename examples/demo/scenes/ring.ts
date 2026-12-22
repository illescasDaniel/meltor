import * as THREE from "three";
import type { Scene } from "meltor-plugin-threejs";

export const meta = { duration: 4 };

const scene: Scene = ({ canvas, width, height, duration }) => {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setSize(width, height, false);
  renderer.shadowMap.enabled = true;
  const world = new THREE.Scene(), camera = new THREE.PerspectiveCamera(35, width / height, 0.1, 100);
  world.background = new THREE.Color("#EDF2F4");
  world.add(new THREE.HemisphereLight("#FFFFFF", "#B8C7CC", 1.6));
  const sun = new THREE.DirectionalLight("#FFF8EE", 2.2);
  sun.position.set(5, 9, 6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  world.add(sun);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshStandardMaterial({ color: "#EDF2F4", roughness: 1 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  world.add(floor);
  const colors = ["#19C3B1", "#FF8A1F", "#6EA8FE", "#E5484D"], boxes = Array.from({ length: 24 }, (_, i) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial({ color: colors[i % 4]!, roughness: 0.35 }));
    b.castShadow = true;
    world.add(b);
    return b;
  });
  return (t) => {
    boxes.forEach((b, i) => {
      const a = (i / boxes.length) * Math.PI * 2 + t * 0.6;
      b.position.set(Math.cos(a) * 2.6, 0.9 + 0.6 * Math.sin(a * 3 + t * 3), Math.sin(a) * 2.6);
      b.rotation.set(a + t, a, t);
    });
    const c = (t / duration) * 0.8;
    camera.position.set(Math.sin(c) * 9, 4.5, Math.cos(c) * 9);
    camera.lookAt(0, 0.8, 0);
    renderer.render(world, camera);
  };
};
export default scene;
