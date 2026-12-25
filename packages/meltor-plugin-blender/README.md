# meltor-plugin-blender

[Blender](https://www.blender.org) scenes as clips in a [Meltor](https://www.npmjs.com/package/@danielxir96/meltor) video: written in TypeScript or Python, or made by hand in a `.blend` file.

```bash
npm install meltor-plugin-blender
```

Blender itself must be [installed](https://www.blender.org/download/) and on `PATH`, or its path in `MELTOR_BLENDER`. Made and tested with Blender 5.3.

```ts
// scenes/monkey.ts
import type { Scene, SceneMeta } from "meltor-plugin-blender";

export const meta: SceneMeta = { duration: 5 };   // optional: also width, height, alpha, engine, samples

const scene: Scene = ({ bpy }) => {
  const { scene } = bpy.context;
  bpy.ops.mesh.primitive_monkey_add({ size: 2 });
  const monkey = bpy.context.object;
  monkey.modifiers.new("smooth", "SUBSURF").render_levels = 3;
  bpy.ops.object.shade_smooth();

  const camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"));
  camera.location = [0, -6, 0];
  camera.rotation_euler = [Math.PI / 2, 0, 0];
  const light = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"));
  light.data.energy = 4;
  light.rotation_euler = [0.8, 0.3, 0];
  for (const o of [camera, light]) scene.collection.objects.link(o);
  scene.camera = camera;

  return (t) => { monkey.rotation_euler.z = Math.sin(t); };
};
export default scene;
```

```ts
import { blender } from "meltor-plugin-blender";
v.track("main").add(blender("./scenes/monkey.ts"), { start: 4 })
  .add(blender("./scenes/logo.blend", { engine: "cycles", samples: 128 }));
```

## In TypeScript

The default export gets an empty scene and builds it, once. Then animate it with keyframes (`keyframe_insert`), or return a function that moves things to second `t`, or both. Frames count from 0: second `t` is frame `t * fps`.

`bpy` is [Blender's Python API](https://docs.blender.org/api/current/), with types. Every line runs in Blender before the next one starts, so there is no `await`. What differs from Python:

| Python | TypeScript |
|---|---|
| `f(a, b, size=2)` | `f(a, b, { size: 2 })` |
| `{'SELECTED'}` | `new Set(["SELECTED"])` |
| `len(objects)`, `for o in objects` | `objects.length`, `for (const o of objects)` |
| `a == b` | compare `a.name === b.name`: two reads give two JavaScript objects |
| `o["my_prop"] = 1` | `python("o['my_prop'] = 1", { o })`; once it exists, also `o["my_prop"]` |
| `v1 + v2`, handlers, drivers with code | `python(...)` |

A call takes about 0.1 ms. For a mesh with many points use `foreach_set` with a `Float32Array`, not a loop.

The function also gets `width`, `height`, `fps`, `duration`, `frames`, `props`, `asset(path)` (the path of a file in `public`), `python(code, variables)`, which gives back what the code puts in `result`, and `module(name)` for others such as `bmesh`. `Math.random()` gives the same numbers in every render. A scene can import packages and JSON, but not Node's own modules such as `node:fs`.

Blender's default look (AgX) softens colours. For exact ones, such as a logo's: `scene.view_settings.view_transform = "Standard"`.

## In Python

A `.py` file also starts from an empty scene. `import meltor` gives it `width`, `height`, `fps`, `duration`, `frames`, `props` and `asset(path)`. Its length is the `duration` of the options or of the timeline. List the modules it imports in `inputs`.

## .blend files

The length, frame rate, engine and look are the file's; the size is the video's. When the file, a linked library or a texture changes, the clip renders again: every image of a sequence and every tile of a UDIM texture counts. List simulation caches in `inputs`. Python scripts inside the file don't run.

## Options

| Option | |
|---|---|
| `duration`, `width`, `height` | default: the timeline's length (a `.blend`: its own) and the video's size |
| `alpha` | transparent background |
| `engine`, `samples` | `"eevee"` (fast) or `"cycles"` (path tracing), and samples per pixel; default: EEVEE and Blender's samples (a `.blend`: its own) |
| `props` | values for the scene |
| `inputs` | more files and folders that decide the picture |
| `name`, `publicDir`, `assets`, `alias` | the same as in [meltor-plugin-remotion](https://www.npmjs.com/package/meltor-plugin-remotion) |

They win over the scene's `meta`.

Clear glass that mirrors a lamp can look grainy with Cycles, whatever the number of samples: `scene.cycles.denoising_input_passes = "RGB"` helps.

Blender starts with factory settings, so your add-ons and preferences don't count. Cycles uses the graphics card, unless the scene sets `scene.cycles.device = "CPU"`. Bake physics before you use `--stills`: a still jumps to its frame without the ones before.

Expect about half a second per 1080p frame with EEVEE on an RTX 4070 laptop, more with Cycles, so look at `--stills` first.

With Cycles nearly all the time goes into the samples: half of them take about half the time, and so does a 4K scene drawn at 2560x1440 (`width`, `height`). In a glass scene with 48 samples neither could be told apart from the full one in a still; look at the moving picture before you decide. Below 64 samples Blender's own way to save some, adaptive sampling, does nothing unless you also set `scene.cycles.adaptive_min_samples`, for example to 12.

Between frames Cycles keeps what stays the same (`scene.render.use_persistent_data`; a `.blend` file decides that itself).

## Licence

MIT, except the script that runs inside Blender (`python/`), which is GPL-2.0-or-later because it uses Blender's API. Blender itself is GPL and not included: the plugin starts the one you installed. The videos are yours. If you share a scene that uses `bpy`, Blender asks you to put it under the GPL. [More, in plain words](https://github.com/illescasDaniel/meltor/blob/main/docs/legal.md#blender).
