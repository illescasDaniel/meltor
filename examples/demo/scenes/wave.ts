// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 Daniel Illescas Romero. It uses the API of Blender, which asks for this licence: docs/legal.md

import type { Scene, SceneMeta } from "meltor-plugin-blender";

export const meta: SceneMeta = { duration: 4 };

/** Rounded blocks in a wave, with soft shadows: drawn by Blender's EEVEE. */
const scene: Scene = ({ bpy, frames }) => {
  const { scene } = bpy.context, side = 9, colors = [[0.01, 0.55, 0.44], [1, 0.25, 0.014], [0.155, 0.39, 0.99], [0.78, 0.06, 0.07]];
  scene.view_settings.view_transform = "Standard"; // the colours as they are written here

  const materials = colors.map((c, i) => {
    const m = bpy.data.materials.new(`color ${i}`), { inputs } = m.node_tree.nodes["Principled BSDF"]!;
    inputs["Base Color"]!.default_value = [...c, 1];
    inputs["Roughness"]!.default_value = 0.25;
    return m;
  });
  const blocks = Array.from({ length: side * side }, (_, i) => {
    const x = (i % side) - (side - 1) / 2, y = Math.floor(i / side) - (side - 1) / 2;
    bpy.ops.mesh.primitive_cube_add({ size: 0.86, location: [x, y, 0] });
    const o = bpy.context.object, bevel = o.modifiers.new("round", "BEVEL");
    [bevel.width, bevel.segments] = [0.12, 5];
    bpy.ops.object.shade_smooth();
    o.data.materials.append(materials[(i * 7 + Math.floor(i / side)) % 4]);
    return { place: o.location, far: Math.hypot(x, y) };
  });

  bpy.ops.mesh.primitive_plane_add({ size: 200, location: [0, 0, -1.6] });
  const floor = bpy.data.materials.new("floor");
  floor.node_tree.nodes["Principled BSDF"]!.inputs["Base Color"]!.default_value = [0.75, 0.82, 0.85, 1];
  bpy.context.object.data.materials.append(floor);

  const world = bpy.data.worlds.new("sky"), sky = world.node_tree.nodes["Background"]!.inputs;
  sky["Color"]!.default_value = [0.8, 0.88, 0.95, 1];
  sky["Strength"]!.default_value = 0.55;
  scene.world = world;
  const sun = bpy.data.lights.new("sun", "SUN"), light = bpy.data.objects.new("sun", sun);
  [sun.energy, sun.angle] = [3, 0.15];
  light.rotation_euler = [0.7, 0.15, 0.6];
  scene.collection.objects.link(light);

  // The camera goes round on keyframes, the blocks move by the function below.
  const middle = bpy.data.objects.new("middle", null), camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"));
  scene.collection.objects.link(middle);
  scene.collection.objects.link(camera);
  scene.camera = camera;
  camera.parent = middle;
  camera.location = [0, -17, 10.5];
  [camera.data.lens, camera.data.shift_y] = [36, -0.054]; // the nearest corner needs more room than the farthest
  camera.constraints.new("TRACK_TO").target = middle;
  for (const [frame, angle] of [[0, 0.3], [frames - 1, 1.1]] as const) {
    middle.rotation_euler = [0, 0, angle];
    middle.keyframe_insert("rotation_euler", { frame });
  }
  return (t) => { for (const { place, far } of blocks) place.z = 0.7 * Math.sin(far * 0.9 - t * Math.PI); };
};
export default scene;
