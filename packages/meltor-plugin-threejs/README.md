# meltor-plugin-threejs

Plain [Three.js](https://threejs.org) scenes as clips in a [Meltor](https://www.npmjs.com/package/@danielxir96/meltor) video, without React or Remotion.

```bash
npm install meltor-plugin-threejs three
```

```ts
// scenes/cube.ts
import * as THREE from "three";
import type { Scene } from "meltor-plugin-threejs";

export const meta = { duration: 5 };   // optional: also width, height, alpha

const scene: Scene = ({ canvas, width, height }) => {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setSize(width, height, false);
  const world = new THREE.Scene(), camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 100);
  camera.position.z = 5;
  const cube = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshNormalMaterial());
  world.add(cube);
  return (t) => { cube.rotation.set(t, t / 2, 0); renderer.render(world, camera); };
};
export default scene;
```

```ts
import { threejs } from "meltor-plugin-threejs";
v.track("main").add(threejs("./scenes/cube.ts"), { start: 4 });
```

The default export builds the scene once (it may be `async`, to load models) and returns the function that draws second `t`. Meltor calls it for every frame, so the speed of the machine doesn't matter. `Date`, `performance.now()` and `requestAnimationFrame` follow the video's clock and `Math.random()` gives the same numbers in every render. A scene that hangs, such as in an endless loop, stops the render after 3 minutes without a frame or an answer (`--stall-seconds`).

The stage has `canvas`, `width`, `height`, `fps`, `duration`, `frames`, `props` and `asset(path)`, the URL of a file in `public`.

Options: `props`, `duration`, `width`, `height`, `alpha`, `name`, `publicDir`, `assets` and `alias`, the same as in [meltor-plugin-remotion](https://www.npmjs.com/package/meltor-plugin-remotion). For a transparent clip set `alpha: true` in `meta` and in the renderer.

MIT.
