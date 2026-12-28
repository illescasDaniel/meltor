/** The contact sheet, and --json. */
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Engine, findEngine } from "../src/engine.ts";
import { fakeGpu } from "./fake-gpu.ts";
import { Run } from "../src/run.ts";
import { exec, must } from "../src/process.ts";
import { canLabel, label, moments, sheets } from "../src/sheet.ts";
import type { Shown } from "../src/timeline.ts";

let engine: Engine | undefined, dir = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)", CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-sheet-")); });
after(() => rm(dir, { recursive: true, force: true }));
const on = (track: string, name: string, start: number, end: number, kind: Shown["kind"] = "video"): Shown => ({ track, name, start, end, kind });

test("one moment from every part between two cuts, and what is on screen there", () => {
  const all = moments([on("a", "media/cam.mov", 0, 300), on("b", "title", 60, 120), on("m", "music.wav", 10, 300, "audio"), on("a", "end.png", 301, 360)], 360, 30);
  assert.deepEqual(all, [{ frame: 30, names: ["media/cam.mov"] }, { frame: 90, names: ["media/cam.mov", "title"] }, { frame: 210, names: ["media/cam.mov"] }, { frame: 330, names: ["end.png"] }]);
  assert.deepEqual(all.map((m) => label(m, 30)), ["1 s: cam.mov", "3 s: title, cam.mov", "7 s: cam.mov", "11 s: end.png"]);
  assert.deepEqual(moments([on("a", "long.mp4", 0, 1500)], 1500, 30).map((m) => m.frame), [250, 750, 1250]);
  assert.deepEqual(moments([on("a", "x", 0, 1)], 1, 30).map((m) => m.frame), [0]);
  const many = moments(Array.from({ length: 200 }, (_, i) => on("a", "x", i * 30, i * 30 + 30)), 6000, 30);
  assert.deepEqual([many.length, many[0]!.frame], [48, 15]);
  assert.equal(label({ frame: 5, names: [] }, 30), "0.17 s: nothing");
});

test("sheets: 24 on each, and any name can be a label", { skip }, async () => {
  const pictures = [];
  for (let i = 0; i < 26; i++) {
    const file = join(dir, `p${i}.png`);
    if (i < 2) await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `color=${i ? "red" : "white"}:s=320x180`, "-frames:v", "1", file]);
    pictures.push({ file: join(dir, `p${i % 2}.png`), label: i ? `${i}: it's 100%{pts}:x=0,[a];\\ ${"long ".repeat(20)}` : "" });
  }
  const files = await sheets(engine!, pictures, dir, (n) => join(dir, `sheet${n}.png`)), size = async (f: string) => (await must("ffprobe", engine!.ffprobe, ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", f])).stdout.toString().trim();
  assert.deepEqual(await Promise.all(files.map(size)), ["1952,1836", "976,306"]);
  const at = async (x: number, y: number) => [...(await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", files[0]!, "-vf", `crop=1:1:${x}:${y}`, "-pix_fmt", "rgb24", "-f", "rawvideo", "-"])).stdout];
  assert.deepEqual([await at(200, 100), (await at(700, 100)).map((c) => c > 128), await at(200, 290)], [[255, 255, 255], [true, false, false], [32, 32, 32]]);
});

test("--json: only the result on stdout", { skip }, async () => {
  await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x64:r=30:d=2", "-f", "lavfi", "-i", "sine=d=2:r=48000", "-c:v", "libsvtav1", "-preset", "12", "-pix_fmt", "yuv420p", "-c:a", "libopus", join(dir, "a.mkv")]);
  await writeFile(join(dir, "v.ts"), `import { video } from ${JSON.stringify(new URL("../dist/index.js", import.meta.url).href)};
export default video({ size: [64, 64], fps: 30 }, (v) => { v.track("a").add("a.mkv").add("a.mkv", { start: 3, speed: 2 }); });`);
  const run = async (...args: string[]) => { const r = await exec(process.execPath, [CLI, ...args], { cwd: dir, env: { ...process.env, NO_COLOR: "1" } }); return { ...r, json: r.stdout.length ? JSON.parse(r.stdout.toString()) as Record<string, unknown> : undefined }; };
  const check = await run("v.ts", "--check", "--json");
  assert.deepEqual(check.json, { render: [], video: { width: 64, height: 64, fps: 30, color: "sdr" }, clips: [], warnings: [],
    timeline: { seconds: 4, frames: 120, exact: true, clips: [{ track: "a", kind: "video", name: "a.mkv", start: 0, end: 2 }, { track: "a", kind: "video", name: "a.mkv", start: 3, end: 4 }] } });
  assert.match(check.stderr, /no errors/);
  const sound = await run("sound", "v.ts", "--json");
  assert.ok(typeof sound.json?.["lufs"] === "number" && Array.isArray(sound.json["moments"]), sound.stdout.toString() + sound.stderr);
  const verify = await run("verify", "a.mkv", "--json");
  assert.deepEqual([verify.code, verify.json?.["ok"]], [1, false]);
  assert.ok((verify.json!["problems"] as string[]).length && (verify.json!["look"] as object), verify.stdout.toString());
  const wrong = await run("v.ts", "--stills", "1", "--json");
  assert.deepEqual([wrong.code, wrong.json], [1, { error: "--json goes with --check, meltor sound and meltor verify" }]);
  assert.match(wrong.stderr, /--json goes with/);
});

test("--sheet: from a video file to the picture, with nothing left behind", { skip }, async () => {
  const fake = await fakeGpu(engine!, join(dir, "gpu")), work = join(dir, "work"), old = process.env["MELTOR_GPU_LOCK"], log: string[] = [];
  await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x192:r=30:d=2", "-c:v", "libsvtav1", "-preset", "12", "-pix_fmt", "yuv420p", join(dir, "b.mkv")]);
  await writeFile(join(dir, "w.ts"), `import { video } from ${JSON.stringify(new URL("../dist/index.js", import.meta.url).href)};
export default video({ size: [320, 192], fps: 30 }, (v) => { v.track("a").add("b.mkv").add("b.mkv", { duration: 1 }); });`);
  process.env["MELTOR_GPU_LOCK"] = "none";
  try {
    const files = await new Run(join(dir, "w.ts"), { engine: fake.engine.dir, work, log: (l) => log.push(l) }).sheet();
    assert.deepEqual(files, [join(work, "stills/w-sheet.png")]);
    assert.deepEqual(await fake.calls(), ["30-30", "75-75"]);
    assert.equal((await must("ffprobe", engine!.ffprobe, ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", files[0]!])).stdout.toString().trim(), "976,324");
    assert.deepEqual((await readdir(work)).filter((f) => f.startsWith("sheet-")), []);
    assert.deepEqual(log.filter((l) => !l.startsWith("w.ts")), ["contact sheet: 2 pictures", `sheet: ${files[0]}`]);
  } finally { if (old === undefined) delete process.env["MELTOR_GPU_LOCK"]; else process.env["MELTOR_GPU_LOCK"] = old; }
});

test("without fonts there are no labels, but a sheet", { skip }, async () => {
  const conf = join(dir, "fonts.conf"), old = process.env["FONTCONFIG_FILE"], file = join(dir, "red.png");
  await writeFile(conf, "<fontconfig></fontconfig>");
  await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=red:s=320x192:d=0.04", "-frames:v", "1", file]);
  process.env["FONTCONFIG_FILE"] = conf;
  try {
    assert.equal(await canLabel(engine!), false);
    assert.deepEqual(await sheets(engine!, [{ file, label: "a" }], dir, () => join(dir, "plain.png"), false), [join(dir, "plain.png")]);
  } finally { if (old === undefined) delete process.env["FONTCONFIG_FILE"]; else process.env["FONTCONFIG_FILE"] = old; }
});
