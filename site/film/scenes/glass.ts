// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 Daniel Illescas Romero. It uses the API of Blender, which asks for this licence: docs/legal.md

import type { Scene, SceneMeta } from "meltor-plugin-blender";

export const meta: SceneMeta = { duration: 4, engine: "cycles", samples: 48 };

/** A colour of the film as Blender wants it: linear, 0 to 1. */
const linear = (hex: string): number[] => [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2);
const COLORS = ["#19C3B1", "#FF8A1F", "#FFC46B", "#F4F8F8", "#14202A", "#19C3B1", "#FFC46B"];
const BALLS = 230;

/** Meltor's play button in glass, and balls that rain on it: Blender's physics and its path tracer, Cycles. */
const scene: Scene = ({ bpy, frames }) => {
  const { scene } = bpy.context;
  scene.view_settings.view_transform = "Khronos PBR Neutral"; // keeps the film's colours
  scene.render.use_motion_blur = true;
  scene.render.motion_blur_shutter = 0.4;
  [scene.cycles.max_bounces, scene.cycles.transmission_bounces, scene.cycles.caustics_refractive] = [10, 10, false];
  scene.cycles.denoising_input_passes = "RGB"; // the other ones are grainy where glass mirrors a lamp

  const material = (name: string, values: Record<string, unknown>) => {
    const m = bpy.data.materials.new(name), { inputs } = m.node_tree.nodes["Principled BSDF"]!;
    for (const [k, v] of Object.entries(values)) inputs[k]!.default_value = v;
    return m;
  };
  /** Makes the active object part of the simulation. */
  const solid = (type: "ACTIVE" | "PASSIVE", shape: string, bounce: number) => {
    bpy.ops.rigidbody.object_add({ type });
    const body = bpy.context.object.rigid_body;
    [body.collision_shape, body.restitution, body.friction, body.collision_margin, body.use_margin] = [shape, bounce, 0.5, 0.002, true];
    return body;
  };
  bpy.ops.rigidbody.world_add();
  scene.gravity = [0, 0, -6.5]; // small balls seen from near

  // The room: a floor that bends up into the wall behind.
  const room = bpy.data.meshes.new("room"), bend = Array.from({ length: 33 }, (_, i) => (i / 32) * (Math.PI / 2));
  const profile = [[-30, 0], ...bend.map((a) => [6 + 5 * Math.sin(a), 5 - 5 * Math.cos(a)]), [11, 30]] as [number, number][];
  room.from_pydata(profile.flatMap(([y, z]) => [[-40, y, z], [40, y, z]]), [], profile.slice(1).map((_, i) => [2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2]));
  const wall = bpy.data.objects.new("room", room);
  scene.collection.objects.link(wall);
  room.materials.append(material("wall", { "Base Color": [...linear("#E5484D"), 1], "Roughness": 0.55 }));
  bpy.context.view_layer.objects.active = wall;
  wall.select_set(true);
  bpy.ops.object.shade_smooth();
  wall.select_set(false);
  solid("PASSIVE", "MESH", 0.5);

  // The button: the outline of a triangle with round corners, drawn as rings that shrink towards the front and the back.
  const corner = (i: number) => (i * 2 * Math.PI) / 3, outline = [0, 1, 2].flatMap((i) => Array.from({ length: 80 }, (_, k) => {
    const arc = corner(i) + (Math.min(k, 40) / 40 - 0.5) * (2 * Math.PI / 3), along = Math.max(0, k - 40) / 40;
    const [x, y] = [0, 1].map((n) => { const f = n ? Math.sin : Math.cos; return 1.25 * (f(corner(i)) * (1 - along) + f(corner(i + 1)) * along) + 0.45 * f(arc); });
    return [x!, y!] as const;
  }));
  const around = outline.length, rings = 95, points = Array.from({ length: rings }, (_, r) => {
    const a = ((r + 1) / (rings + 1)) * Math.PI, size = Math.sin(a) ** 0.55, z = 0.58 * Math.cos(a);
    return outline.map(([x, y]) => [x * size, y * size, z]);
  }).flat();
  const faces = Array.from({ length: (rings - 1) * around }, (_, i) => { const next = i % around === around - 1 ? i + 1 - around : i + 1; return [i, i + around, next + around, next]; });
  const glass = bpy.data.meshes.new("button"), button = bpy.data.objects.new("button", glass);
  glass.from_pydata(points, [], [...faces, Array.from({ length: around }, (_, i) => i), Array.from({ length: around }, (_, i) => rings * around - 1 - i)]);
  button.location = [0, 0, 1.95];
  scene.collection.objects.link(button);
  bpy.context.view_layer.objects.active = button;
  button.select_set(true);
  bpy.ops.object.shade_smooth();
  button.data.materials.append(material("glass", { "Base Color": [1, 0.93, 0.82, 1], "Roughness": 0.04, "IOR": 1.45, "Transmission Weight": 1 }));
  solid("PASSIVE", "CONVEX_HULL", 0.55).kinematic = true;
  for (const [frame, z] of [[0, -0.5], [frames, 0.35]] as const) {
    button.rotation_euler = [Math.PI / 2, 0, z];
    button.keyframe_insert("rotation_euler", { frame });
  }

  // The balls, one mesh per colour. They hang in the air around and above the button until the shot starts.
  const meshes = COLORS.map((c, i) => {
    bpy.ops.mesh.primitive_uv_sphere_add({ segments: 64, ring_count: 32, radius: 1 });
    const o = bpy.context.object, { data } = o;
    bpy.ops.object.shade_smooth();
    data.materials.append(material(`ball ${i}`, { "Base Color": [...linear(c), 1], "Roughness": 0.18, "Coat Weight": 0.5, "Coat Roughness": 0.03 }));
    bpy.data.objects.remove(o);
    return data;
  });
  const placed: number[][] = [];
  for (let i = 0; placed.length < BALLS; i++) {
    const r = 0.12 + 0.2 * Math.random() ** 2, a = Math.random() * 2 * Math.PI, d = 2.6 * Math.sqrt(Math.random());
    const [x, y, z] = [d * Math.cos(a) * 1.4, d * Math.sin(a) * 0.9, 0.5 + (placed.length / BALLS) * 18 + Math.random()];
    if ((z < 4 && Math.abs(y) < 0.75 + r && x > -1.4 - r && x < 2 + r) || placed.some(([u, v, w, q]) => Math.hypot(x - u!, y - v!, z - w!) < r + q! + 0.02)) continue;
    const o = bpy.data.objects.new(`ball ${i}`, meshes[placed.length % meshes.length]);
    placed.push([x, y, z, r]);
    [o.scale, o.location] = [[r, r, r], [x, y, z]];
    scene.collection.objects.link(o);
    bpy.context.view_layer.objects.active = o;
    const body = solid("ACTIVE", "SPHERE", 0.55);
    [body.mass, body.linear_damping, body.angular_damping] = [r ** 3 * 50, 0.05, 0.3];
  }
  const { rigidbody_world: world } = scene;
  [world.substeps_per_frame, world.solver_iterations] = [10, 20];
  [world.point_cache.frame_start, world.point_cache.frame_end] = [0, frames];
  bpy.ops.ptcache.bake_all({ bake: true }); // now every frame can be drawn by itself

  // A large soft window above, a narrow one at the side, a little light from everywhere.
  const lamp = (name: string, size: [number, number], energy: number, color: number[], location: number[], rotation: number[]) => {
    const light = bpy.data.lights.new(name, "AREA"), o = bpy.data.objects.new(name, light);
    [light.shape, light.size, light.size_y, light.energy, light.color] = ["RECTANGLE", ...size, energy, color];
    [o.location, o.rotation_euler] = [location, rotation];
    scene.collection.objects.link(o);
  };
  lamp("window", [6, 6], 1300, [1, 0.94, 0.86], [-5, -3, 8.5], [0.35, -0.5, 0]);
  lamp("edge", [1.2, 6], 350, [0.8, 0.95, 1], [6.5, 0.5, 3.5], [0, 1.45, 0]);
  const air = bpy.data.worlds.new("air"), sky = air.node_tree.nodes["Background"]!.inputs;
  sky["Color"]!.default_value = [1, 0.62, 0.55, 1];
  sky["Strength"]!.default_value = 0.6;
  scene.world = air;

  const camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"));
  scene.collection.objects.link(camera);
  scene.camera = camera;
  [camera.data.lens, camera.data.dof.use_dof, camera.data.dof.focus_object, camera.data.dof.aperture_fstop] = [50, true, button, 0.6];
  for (const [frame, y, z] of [[0, -11.5, 2.2], [frames, -9.6, 2.6]] as const) {
    camera.location = [0, y, z];
    camera.rotation_euler = [Math.atan2(-y, z - 1.75), 0, 0];
    camera.keyframe_insert("location", { frame });
    camera.keyframe_insert("rotation_euler", { frame });
  }
};
export default scene;
