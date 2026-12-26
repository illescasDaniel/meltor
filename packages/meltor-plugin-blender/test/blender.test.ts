/** The plugin on its own, with small scenes that Cycles draws on the processor: no graphics card. Most need Blender. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { type Clip, type Engine, exec, findEngine, must, type RenderContext, which } from "@danielxir96/meltor";
import { blender } from "../src/index.ts";

let dir = "", engine: Engine | undefined;
try { engine = findEngine(); } catch { /* the tests below are skipped */ }
const own = process.env["MELTOR_BLENDER"] || which("blender");
const skip = !engine ? "the engine is not installed (meltor setup)" : !own ? "Blender is not installed" : false;
const log: string[] = [];

/** A red square on nothing, seen from above; `more` is the rest of the scene. */
const SCENE = (more = "") => `
export const meta = { duration: 0.2, alpha: true, engine: "cycles", samples: 1 };
export default ({ bpy, python, module, asset, props, frames, fps, width }) => {
  const { scene } = bpy.context;
  scene.cycles.device = "CPU";
  scene.cycles.use_denoising = false;
  scene.view_settings.view_transform = "Standard";
  const camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"));
  camera.data.type = "ORTHO";
  camera.data.ortho_scale = 16;
  camera.location = [0, 0, 5];
  scene.collection.objects.link(camera);
  scene.camera = camera;
  bpy.ops.mesh.primitive_plane_add({ size: 4 });
  const square = bpy.context.object, m = bpy.data.materials.new("light");
  square.data.materials.append(m);
  m.node_tree.nodes.clear();
  const emission = m.node_tree.nodes.new("ShaderNodeEmission"), out = m.node_tree.nodes.new("ShaderNodeOutputMaterial");
  emission.inputs.Color.default_value = [1, 0, 0, 1];
  m.node_tree.links.new(emission.outputs[0], out.inputs[0]);
${more}
};`;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "meltor-test-"));
  await mkdir(join(dir, "tmp"));
  process.env["TMPDIR"] = join(dir, "tmp"); // to see what is left there, whatever else runs on this computer
});
after(() => rm(dir, { recursive: true, force: true }));

const context = (): Omit<RenderContext, "output"> => ({
  dir, resolve: (p) => join(dir, p), video: { width: 64, height: 36, fps: [30, 1], color: "sdr" }, frames: undefined, cache: join(dir, ".cache"),
  browser: () => { throw new Error("no browser is needed"); }, sound: (c) => c.estimate, engine: engine!, log: (l) => log.push(l),
});
async function output(clip: Clip): Promise<RenderContext> {
  const ctx = context(), o = typeof clip.output === "function" ? await clip.output(ctx) : clip.output;
  return Object.assign(ctx, { output: { ...o, fps: o.fps ?? ctx.video.fps } });
}
const file = async (name: string, code: string): Promise<string> => { await writeFile(join(dir, name), code); return name; };
/** The middle row of every frame, as RGBA. */
async function rows(video: string): Promise<number[][]> {
  const { stdout } = await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", video, "-vf", "format=rgba", "-f", "rawvideo", "-"]), line = 64 * 4, size = 36 * line;
  return Array.from({ length: stdout.length / size }, (_, f) => [...stdout.subarray(f * size + 18 * line, f * size + 19 * line)]);
}
/** The first and last visible pixel of a row are about these: 4 pixels per unit, the middle at 32. */
function spans(row: number[], first: number, last: number): void {
  const seen = Array.from({ length: 64 }, (_, x) => x).filter((x) => row[x * 4 + 3]! > 128);
  assert.ok(Math.abs(seen[0]! - first) <= 1 && Math.abs(seen.at(-1)! - last) <= 1, `${seen[0]}-${seen.at(-1)} is not ${first}-${last}`);
}
const film = async (clip: Clip, name: string): Promise<number[][]> => { const out = join(dir, name); await clip.render(out, await output(clip)); return rows(out); };
const still = async (clip: Clip, second = 0): Promise<number[]> => { const out = join(dir, "still.png"); await clip.still!(second, out, await output(clip)); return (await rows(out))[0]!; };

test("wrong paths and options are refused", () => {
  assert.throws(() => blender("scene.tsx"), /\.ts, \.js, \.py or \.blend/);
  assert.throws(() => blender("a.blend", { props: { a: 1 } }), /can't read props/);
});

test("the scene's meta, and the options, which win", { skip: engine ? false : skip }, async () => {
  const meta = async (code: string, options = {}) => (await output(blender(await file("meta.ts", code), options))).output;
  assert.deepEqual(await meta("export const meta: object = { duration: 2, width: 100, samples: 4 }; export default () => {};", { width: 80 }), { width: 80, height: 36, color: "sdr", frames: 60, fps: [30, 1] });
  await assert.rejects(meta("export const meta = { durration: 2 };"), /unknown fields: durration/);
  await assert.rejects(meta("export const meta = { duration: 1, engine: 'workbench' };"), /"eevee" or "cycles"/);
  await assert.rejects(meta("export const meta = { duration: nope };"), /nope is not defined/);
  await assert.rejects(meta("export default () => {};"), /has no length/);
  await assert.rejects(output(blender("gone.ts")), /does not exist/);
});

test("a TypeScript scene: keyframes, a function of time, transparency", { skip }, async () => {
  const clip = blender(await file("move.ts", SCENE(`
  square.location = [-4, 0, 0];
  square.keyframe_insert("location", { frame: 0 });
  square.location = [4, 0, 0];
  square.keyframe_insert("location", { frame: frames - 1 });
  return (t, frame) => { if (Math.abs(t - frame / fps) > 1e-9) throw new Error("time"); square.scale.x = frame < 3 ? 1 : 0.5; };`)));
  const all = await film(clip, "move.mov");
  assert.equal(all.length, 6);
  spans(all[0]!, 8, 23);
  spans(all[5]!, 44, 51); // half as wide
  const [r, g, b, a] = all[0]!.slice(16 * 4) as [number, number, number, number];
  assert.ok(r > 245 && g < 12 && b < 12 && a > 250, `red: ${[r, g, b, a]}`);
  assert.equal(all[0]![3], 0); // transparent
  spans(await still(clip, 5 / 30), 44, 51);
  assert.deepEqual(await readdir(join(dir, "tmp")), []);
});

test("Cycles keeps the scene between frames, and what changes is drawn", { skip }, async () => {
  const frames = await film(blender(await file("changes.ts", SCENE(`
  if (!scene.render.use_persistent_data) throw new Error("not kept");
  return (t, frame) => {
    if (scene.cycles.tile_size !== 4096) throw new Error("tiles of " + scene.cycles.tile_size);
    if (frame === 1) emission.inputs.Color.default_value = [0, 0, 1, 1];
    if (frame === 2) python("for v in m.vertices: v.co.x *= 2\\nm.update()", { m: square.data });
    square.hide_render = frame === 3;
    if (frame === 4) { bpy.ops.mesh.primitive_plane_add({ size: 2, location: [6, 0, 0] }); bpy.context.object.data.materials.append(m); }
    if (frame === 5) bpy.data.objects.remove(square);
  };`))), "changes.mov");
  const middle = (f: number) => frames[f]!.slice(32 * 4, 32 * 4 + 4) as [number, number, number, number];
  assert.ok(middle(0)[0] > 245 && middle(0)[2] < 12, "red");
  assert.ok(middle(1)[2] > 245 && middle(1)[0] < 12, "blue");
  spans(frames[1]!, 24, 39);
  spans(frames[2]!, 16, 47);
  assert.equal(middle(3)[3], 0);
  spans(frames[4]!, 16, 59);
  spans(frames[5]!, 52, 59);
  const own = SCENE("  scene.render.use_persistent_data = false; scene.cycles.tile_size = 512; return () => { if (scene.render.use_persistent_data || scene.cycles.tile_size !== 512) throw new Error('changed'); };");
  await still(blender(await file("own.ts", own)));
});

test("what a scene can do with Blender's objects", { skip }, async () => {
  await mkdir(join(dir, "public"));
  await writeFile(join(dir, "public/data.txt"), "hello");
  await file("check.ts", "export default (ok: unknown, what: string): void => { if (!ok) throw new Error(`check: ${what}`); };");
  const clip = blender(await file("bridge.ts", `import check from "./check.ts";${SCENE(`
  check(square.location.x === 0 && square.location[2] === 0 && [...square.location].length === 3, "vector");
  square.location.x = 2.5; check([...square.location].join() === "2.5,0,0", "iterate");
  check(bpy.data.objects["Plane"].name === "Plane" && bpy.data.objects.length === 2 && bpy.data.objects[1].name, "collections");
  check(bpy.data.objects.get("nobody") === null, "get");
  check(bpy.ops.object.select_all({ action: "SELECT" }).has("FINISHED") && bpy.context.selected_objects.length === 2, "operators");
  const mesh = bpy.data.meshes.new("ñandú \\u{1F600}");
  check(mesh.name === "ñandú \\u{1F600}", "text");
  mesh.vertices.add(2); mesh.vertices.foreach_set("co", new Float32Array([1, 2, 3, 4, 5, 6]));
  check([...mesh.vertices[1].co].join() === "4,5,6", "typed arrays");
  mesh.clear_geometry(); mesh.from_pydata([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [], [[0, 1, 2]]);
  check(mesh.polygons.length === 1, "lists of lists");
  check(python("result = [o.name, n * 2, {'a': (1, 2)}]", { o: square, n: 21 })[1] === 42, "python");
  check(python("result = float('inf')") === Infinity && python("result = str(x)", { x: -Infinity }) === "-inf", "infinity");
  check(module("mathutils").Vector([3, 4, 0]).length === 5, "modules");
  python("o['speed'] = 1", { o: square }); square["speed"] = 7; check(square.get("speed") === 7, "custom properties");
  check(asset("data.txt").endsWith("public/data.txt") && props.size === 3 && width === 64, "stage");
  check(python("result = v", { v: Array.from({ length: 50000 }, (_, i) => i) }).at(-1) === 49999, "long messages");
  check(String(square).includes("Plane"), "as text");
  const fails = (work, what) => { let e; try { work(); } catch (x) { e = x; } check(e && what.test(e.message), what + ": " + e?.message); };
  fails(() => { square.loction = [1, 2, 3]; }, /has no "loction"/);
  fails(() => square.loction, /no attribute 'loction'/);
  fails(() => bpy.data.objects["nobody"], /KeyError/);
  fails(() => { square.rotation_mode = "SIDEWAYS"; }, /SIDEWAYS/);
  fails(() => python("a = 1\\nb = c"), /NameError.*<python> line 2/);
  fails(() => square.select_set(() => {}), /can't call a JavaScript function/);
  console.log("all good", Math.random());`)}`), { props: { size: 3 } });
  log.length = 0;
  await still(clip);
  await still(clip);
  const said = log.filter((l) => l.startsWith("[scene] all good"));
  assert.equal(said.length, 2);
  assert.equal(said[0], said[1]); // the same random numbers
  assert.deepEqual((await clip.inputs(await output(clip))).map((f) => f.replace(`${dir}/`, "")).sort(), ["bridge.ts", "check.ts", "public/data.txt", own!].sort());
  await rm(join(dir, "public"), { recursive: true });
});

test("errors name the line of the scene, and nothing is left running", { skip }, async () => {
  const scene = async (code: string) => still(blender(await file("wrong.ts", code)));
  await assert.rejects(scene(SCENE("  square.nope.x = 1;")), (e: Error) => { assert.match(e.message, /no attribute 'nope'/); assert.match(e.message, /wrong\.ts:21:/); return true; });
  await assert.rejects(scene(SCENE("return () => { throw new Error('at a frame'); };")), /at a frame/);
  await assert.rejects(scene(SCENE("scene.camera = null;")), /camera/);
  await assert.rejects(scene(SCENE("python('import os; os._exit(3)');")), /Blender failed \(exit code 3\)/);
  await assert.rejects(scene("export const meta = { duration: 1 };"), /no default export/);
  await assert.rejects(still(blender(await file("wrong.py", "import bpy\nbpy.nope\n"), { duration: 1 })), /AttributeError.*wrong\.py line 2/);
  await assert.rejects(still(blender("wrong.py")), /has no length/);
  assert.equal((await exec("pgrep", ["-f", `${dir}/tmp/`])).stdout.toString(), "");
});

test("a Python script, and a .blend file at its own rate with its textures", { skip }, async () => {
  await file("helper.py", "SIZE = 4\n");
  const texture = join(dir, "texture.png"), quick = { engine: "cycles", samples: 1, alpha: true } as const;
  const py = blender(await file("square.py", `
import bpy, meltor, os, shutil
HERE = ${JSON.stringify(dir)}
from helper import SIZE
s = bpy.context.scene
s.cycles.device = "CPU"
s.camera = bpy.data.objects.new("c", bpy.data.cameras.new("c"))
s.camera.data.type, s.camera.data.ortho_scale, s.camera.location = "ORTHO", 16, (0, 0, 5)
s.collection.objects.link(s.camera)
bpy.ops.mesh.primitive_plane_add(size=SIZE)
o = bpy.context.object
image = bpy.data.images.new("i", 8, 8)
image.filepath_raw, image.file_format, image.use_fake_user = ${JSON.stringify(texture)}, "PNG", True
image.save()
for name in "shots/a_9.png", "shots/a_10.png", "shots/b_1.png", "tiles/t.1001.png", "tiles/t.1002.png":
    os.makedirs(os.path.dirname(os.path.join(HERE, name)), exist_ok=True)
    shutil.copy(image.filepath_raw, os.path.join(HERE, name))
shots, tiles = (bpy.data.images.load(os.path.join(HERE, n)) for n in ("shots/a_9.png", "tiles/t.1001.png"))
shots.source, tiles.source, tiles.filepath = "SEQUENCE", "TILED", os.path.join(HERE, "tiles/t.<UDIM>.png")
shots.use_fake_user = tiles.use_fake_user = True
for frame, x in (10, -4), (15, 4):
    o.location.x = x
    o.keyframe_insert("location", frame=frame)
s.frame_start, s.frame_end, s.render.fps = 10, 15, 24
bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(join(dir, "square.blend"))})
o.animation_data_clear()
o.location.x = meltor.props["x"]
`), { ...quick, duration: 0.1, props: { x: 4 }, inputs: ["helper.py"] });
  const drawn = await film(py, "py.mov");
  assert.equal(drawn.length, 3);
  spans(drawn[2]!, 40, 55);
  assert.ok(!existsSync(join(dir, "__pycache__")));

  const clip = blender("square.blend", quick), ctx = await output(clip);
  assert.deepEqual([ctx.output.fps, ctx.output.frames], [[24, 1], 6]);
  // Every image of a sequence and every tile of a texture, but not their neighbours.
  const more = ["shots/a_10.png", "shots/a_9.png"].map((f) => join(dir, f)), tiles = ["tiles/t.1001.png", "tiles/t.1002.png"].map((f) => join(dir, f));
  assert.deepEqual(await clip.inputs(ctx), [join(dir, "square.blend"), ...more, texture, ...tiles, own]);
  const blend = await film(clip, "blend.mov");
  assert.equal(blend.length, 6);
  spans(blend[0]!, 8, 23);
  spans(blend[5]!, 40, 55);

  log.length = 0;
  await rm(texture);
  assert.deepEqual(await clip.inputs(ctx), [join(dir, "square.blend"), ...more, ...tiles, own]);
  assert.match(log.join("\n"), /texture\.png.*was not found/);
});
