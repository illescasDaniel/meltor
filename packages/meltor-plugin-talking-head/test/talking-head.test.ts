/** What can be checked without the models: the job that Python gets, and what is drawn again. A script stands in for Python and writes grey frames. */
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after, before, test } from "node:test";
import { type Clip, type ClipOutput, type Engine, exec, findEngine, isClip, must, type PlanContext, Run } from "@danielxir96/meltor";
import { talkingHead } from "../src/index.ts";
import { tools } from "../src/setup.ts";

let engine: Engine | undefined, dir = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)", kept = { ...process.env };
const ffmpeg = (...args: string[]) => must("media", engine!.ffmpeg, ["-v", "error", "-y", ...args]);
const HLG = ["-colorspace", "bt2020nc", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67"];

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "meltor-head-"));
  // Empty files of the right sizes stand in for the models.
  const home = join(dir, "home"), python = join(dir, "python");
  Object.assign(process.env, { MELTOR_HOME: home, MELTOR_TALKING_HEAD_PYTHON: python, MELTOR_ENGINE: engine?.dir ?? "", MELTOR_GPU_LOCK: "none" });
  delete process.env["HF_HUB_CACHE"]; delete process.env["HF_HOME"]; process.env["XDG_CACHE_HOME"] = join(dir, "none");
  for (const m of tools.models) for (const f of [...m.files, ...(m.made ? [m.made] : [])]) {
    const to = join(home, "talking-head/models", `${m.folder}-${m.revision.slice(0, 8)}`, f.name);
    await mkdir(join(to, ".."), { recursive: true });
    await writeFile(to, "");
    await truncate(to, f.size);
  }
  await writeFile(python, `#!${process.execPath}
const fs = require("node:fs"), job = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
fs.appendFileSync(${JSON.stringify(join(dir, "jobs.txt"))}, JSON.stringify(job) + "\\n");
console.log("a library says hello");
console.log(JSON.stringify({ log: "50 % drawn" }));
if (job.takes[0].path.endsWith("nobody.mp4")) { console.log(JSON.stringify({ error: "nobody.mp4: no face between 0.0 s and 1.0 s" })); process.exit(1); }
require("node:child_process").execFileSync(job.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=gray:s=" + job.width + "x" + job.height + ":r=" + job.fps.join("/"), "-frames:v", String(job.frames), "-c:v", "ffv1", "-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-f", "matroska", job.out]);
`);
  await chmod(python, 0o755);
  if (!engine) return;
  const picture = (size: string, d: number) => ["-f", "lavfi", "-i", `testsrc2=s=${size}:r=30:d=${d}`], codec = ["-c:v", "libsvtav1", "-preset", "12", "-pix_fmt", "yuv420p"];
  await ffmpeg(...picture("640x360", 2), ...codec, join(dir, "wide.mp4"));
  await ffmpeg(...picture("640x360", 2), ...codec, join(dir, "nobody.mp4"));
  await ffmpeg(...picture("640x360", 1), ...codec, "-pix_fmt", "yuv420p10le", ...HLG, join(dir, "hlg.mp4"));
  await ffmpeg(...picture("640x360", 1), ...codec, "-pix_fmt", "yuv420p10le", "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc", join(dir, "pq.mp4"));
  await ffmpeg("-display_rotation", "90", "-i", join(dir, "wide.mp4"), "-c", "copy", join(dir, "phone.mp4"));
  await ffmpeg("-f", "lavfi", "-i", "sine=d=3:r=48000", join(dir, "said.wav"));
});
after(async () => { process.env = kept; await rm(dir, { recursive: true, force: true }); });

const context = (color: "sdr" | "hlg" = "sdr"): PlanContext => ({
  dir, resolve: (p) => join(dir, p), video: { width: 1920, height: 1080, fps: [60, 1], color }, cache: join(dir, "cache"), engine: engine!,
  browser: () => { throw new Error("no browser is needed"); }, sound: (c) => c.estimate, log: () => {},
});
const output = async (clip: Clip, color?: "sdr" | "hlg"): Promise<ClipOutput> => (clip.output as (c: PlanContext) => Promise<ClipOutput>)(context(color));

test("mistakes are explained", () => {
  assert.ok(isClip(talkingHead({ takes: "a.mp4", sound: "b.wav" })));
  assert.throws(() => talkingHead({ takes: [], sound: "b.wav" }), /at least one recording/);
  assert.throws(() => talkingHead({ takes: "a.mp4" } as never), /needs sound/);
  assert.throws(() => talkingHead({ takes: "a.mp4", sound: "b.wav", width: 641 }), /width 641 is not an even/);
  assert.throws(() => talkingHead({ takes: "a.mp4", sound: "b.wav", zoom: 0.5 }), /zoom 0\.5/);
  assert.throws(() => talkingHead({ takes: { path: "a.mp4", duration: 0 }, sound: "b.wav" }), /a\.mp4: duration 0/);
});

test("size, length and colour", { skip }, async () => {
  const of = (o: Partial<Parameters<typeof talkingHead>[0]>) => talkingHead({ takes: "wide.mp4", sound: "said.wav", ...o });
  assert.deepEqual(await output(of({})), { width: 640, height: 360, frames: 180, color: "sdr" });
  assert.deepEqual(await output(of({ height: 1080 })), { width: 1920, height: 1080, frames: 180, color: "sdr" });
  assert.deepEqual(await output(of({ width: 720, height: 1280, sound: { path: "said.wav", from: 1.5 } })), { width: 720, height: 1280, frames: 90, color: "sdr" });
  assert.equal((await output(of({ before: 0.5, after: 1 }))).frames, 270);
  const phone = await output(of({ takes: "phone.mp4" }));
  assert.deepEqual([phone.width, phone.height], [360, 640]);
  assert.deepEqual([(await output(of({ takes: "hlg.mp4" }), "hlg")).color, (await output(of({ takes: "hlg.mp4" }))).color, (await output(of({ takes: ["hlg.mp4", "wide.mp4"] }), "hlg")).color], ["hlg", "sdr", "sdr"]);
  await assert.rejects(output(of({ takes: "pq.mp4" })), /pq\.mp4 is PQ/);
  await assert.rejects(output(of({ takes: "said.wav" })), /no moving picture/);
  await assert.rejects(output(of({ takes: "gone.mp4" })), /gone\.mp4 does not exist/);
  await assert.rejects(output(of({ sound: { path: "said.wav", from: 2, duration: 4 } })), /said\.wav is 3\.00 s long, so there is nothing at 6\.00 s/);
});

const jobs = async () => (await readFile(join(dir, "jobs.txt"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { frames: number; takes: unknown[]; sound: { path: string } });

test("a clip follows its sentence: the sentence is made first, and only the clip of a changed one is drawn again", { skip }, async () => {
  const run = async (first: string) => {
    const file = join(dir, `video-${Math.random()}.ts`), lines: string[] = [];
    await writeFile(file, `import { must, video } from ${JSON.stringify(import.meta.resolve("@danielxir96/meltor"))};
import { talkingHead } from ${JSON.stringify(join(import.meta.dirname, "../src/index.ts"))};
const length = (t) => t.split(" ").length / 2;
const maker = { async make(parts, ctx) { for (const { clip, out, done } of parts) { await must("beep", ctx.engine.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=d=" + length(clip.options) + ":r=48000", out]); await done(); } } };
const say = (text) => ({ kind: "sound", name: text.split(" ")[0], plugin: "test 1", file: "voice.txt", options: text, gpu: false, inputs: () => [], estimate: { duration: 9 }, maker });
export default video({ size: [640, 360], fps: 30 }, (v) => {
  for (const text of [${JSON.stringify(first)}, "three words here"]) { const line = say(text); v.track("me").add(talkingHead({ takes: [{ path: "wide.mp4", from: 0.5, duration: 1 }, "wide.mp4"], sound: line })); v.audio("voice").add(line); }
});`);
    return { r: new Run(file, { log: (l) => lines.push(l) }), lines };
  };
  const check = await run("hello");
  assert.deepEqual((await check.r.check()).render.toSorted(), ["hello", "hello", "three", "three"]);
  assert.deepEqual(await jobs(), []);
  await (await run("hello")).r.project();
  const [a, b, ...more] = (await jobs()).toSorted((x, y) => x.frames - y.frames); // clips may start in any order
  assert.deepEqual([a!.frames, b!.frames, more.length], [15, 45, 0]);
  assert.match(a!.sound.path, /\.meltor.*clips\/hello-\w+\.wav$|work.*hello-\w+\.wav$/);
  assert.deepEqual(a!.takes[0], { path: join(dir, "wide.mp4"), start: 0.5, duration: 1, width: 640, height: 360, matrix: "bt709", full: false, hlg: false });
  assert.deepEqual((await (await run("hello")).r.check()).render, []);
  await (await run("hello there")).r.project();
  assert.deepEqual((await jobs()).slice(2).map((j) => j.frames), [30]);
});

test("the script's own reason is what one reads, and nothing is left behind", { skip }, async () => {
  const clip = talkingHead({ takes: "nobody.mp4", sound: "said.wav" }), ctx = Object.assign(context(), { output: { ...await output(clip), fps: 60 } });
  await assert.rejects(clip.render(join(dir, "x.mp4"), ctx), { message: "nobody.mp4: no face between 0.0 s and 1.0 s" });
  assert.deepEqual(await readdir(join(dir, "cache")), []);
});

test("the setup shows the sizes and says whose face, before it asks", async () => {
  const r = await exec(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), "setup"], { env: { ...process.env, MELTOR_HOME: join(dir, "empty"), MELTOR_TALKING_HEAD_PYTHON: "" } }), out = r.stdout.toString();
  assert.equal(r.code, 1);
  assert.match(out, /TBDub Student.*: 12\.6 GB to download, 6\.6 GB on disk\n[^]*In all 18\.2 GB to download and 15\.0 GB on disk \(27\.\d GB for a while\)/);
  assert.match(out, /only your own face, or one you have permission for/);
  assert.match(r.stderr, /run it again with --yes|not enough space: 28\.6 GB/);
});

