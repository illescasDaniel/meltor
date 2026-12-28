/** The final render without a graphics card: settings, the copies melt gets, the split into pieces and the watchdog. */
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Clip } from "../src/clip.ts";
import { Clips } from "../src/clips.ts";
import { Engine } from "../src/engine.ts";
import * as filters from "../src/filters.ts";
import { encodeArgs } from "../src/hdr10.ts";
import { bytes, defaultMemoryMax, jobsThatFit, roomForScene, scenesThatFit, lowMemory } from "../src/melt.ts";
import { Project } from "../src/project.ts";
import { LogWatch, type Piece, pictureArgs, planPieces, planRender, planSpan, readProject, render, renderCopy, runPieces, toFrames, YOUTUBE } from "../src/render.ts";
import { Timeline } from "../src/timeline.ts";
import { video } from "../src/video.ts";
import { type Element, elements, parseXml, properties, walk } from "../src/xml.ts";

test("settings: defaults, the YouTube preset and what can't work", () => {
  const hlg = planRender({}, "a.mp4", true), pq = planRender(YOUTUBE, "a.mkv", true);
  assert.deepEqual([hlg.pq, hlg.vcodec, hlg.cq, hlg.lut, hlg.lufs, hlg.retries, hlg.stallSeconds], [false, "av1_nvenc", 18, undefined, -14, 2, 180]);
  assert.deepEqual([pq.pq, pq.vcodec, pq.cq, pq.lut, pq.metadata, pq.hlg], [true, "av1_nvenc", 24, "default", "auto", { vcodec: "av1_nvenc", cq: 14 }]);
  const hevc = planRender({ transfer: "pq", vcodec: "hevc_nvenc", hdrMetadata: "1000,400,120" }, "a.mp4", true);
  assert.deepEqual([hevc.cq, hevc.hlg.vcodec, hevc.metadata], [16, "hevc_nvenc", { peak: 1000, maxCll: 400, maxFall: 120 }]);
  for (const [settings, out, isHlg, why] of [
    [YOUTUBE, "a.mp4", true, /only \.mkv has/], [YOUTUBE, "a.mkv", false, /this one is SDR/], [{ transfer: "pq", vcodec: "libsvtav1" }, "a.mkv", true, /av1_nvenc or hevc_nvenc/],
    [{ sdrLut: "default" }, "a.mkv", true, /needs --transfer pq/], [{ hdrMetadata: "none" }, "a.mkv", true, /needs --transfer pq/], [{ vcodec: "libsvtav1" }, "a.mkv", true, /av1_nvenc or hevc_nvenc/],
    [{}, "a.webm", true, /\.mp4 or \.mkv/], [{ memoryMax: "lots" }, "a.mp4", true, /memory cap/], [{ transfer: "pq", hdrMetadata: "1000,400,900" }, "a.mkv", true, /MaxCLL/], [{ retries: -1 }, "a.mp4", true, /retries/],
  ] as const) assert.throws(() => planRender(settings, out, isHlg), why);
});

test("numbers out of their range stop before anything is rendered", () => {
  for (const [settings, why] of [
    [{ cq: 999 }, /--cq 999: expected 0 to 63/], [{ cq: 60, vcodec: "hevc_nvenc" }, /--cq 60: expected 0 to 51/], [{ hlgCq: -1 }, /--hlg-cq/], [{ cq: NaN }, /--cq/], [{ jobs: 0 }, /--jobs 0: expected a whole number from 1/], [{ jobs: 1.5 }, /--jobs/],
    [{ decoderThreads: -1 }, /--decoder-threads/], [{ retries: 1.5 }, /--retries/], [{ stallSeconds: -1 }, /--stall-seconds/], [{ memoryMax: "1" }, /--memory-max 1: expected 1G or more/], [{ memoryMax: "900M" }, /--memory-max/],
    [{ lufs: 14 }, /--lufs 14: expected -70 to 0, or off\. Did you mean -14\?/], [{ lufs: -140 }, /--lufs/], [{ abitrate: "banana" }, /--abitrate banana: expected 6k to 512k/], [{ abitrate: "0" }, /--abitrate/], [{ abitrate: "320" }, /--abitrate/], [{ abitrate: "600k" }, /--abitrate/],
  ] as const) assert.throws(() => planRender(settings, "a.mp4", true), why);
  for (const s of [{ cq: 0 }, { cq: 63 }, { jobs: 5 }, { decoderThreads: 0 }, { stallSeconds: 0 }, { retries: 0 }, { memoryMax: "1G" }, { memoryMax: "infinity" }, { lufs: 0 }, { lufs: null }, { abitrate: "6k" }, { abitrate: "128000" }, { abitrate: "0.5M" }]) planRender(s, "a.mp4", true);
});

test("memory: caps and how many renderers fit", async () => {
  assert.deepEqual(["20G", "512M", "1000", "infinity", "x"].map(bytes), [20 * 2 ** 30, 512 * 2 ** 20, 1000, undefined, undefined]);
  assert.deepEqual([0.5, 5, 13, 22, 32, 64].map((g) => defaultMemoryMax(g * 2 ** 30)), ["1G", "3G", "9G", "15G", "20G", "20G"]);
  const available = Number(/^MemAvailable:\s+(\d+)/m.exec(await readFile("/proc/meminfo", "utf8"))![1]) / 2 ** 20;
  assert.ok(Math.abs(bytes(defaultMemoryMax())! / 2 ** 30 - Math.max(1, Math.min(20, Math.floor(available * 0.7)))) <= 1, "from the memory that is available, not the total");
  assert.deepEqual(["1G", "3G", "9G"].map((m) => jobsThatFit(20000, m)), [1, 1, 2]);
  assert.match(lowMemory("3G")!, /memory cap 3G.*4 GB.*--memory-max/);
  assert.deepEqual(["9G", "20G", "infinity"].map(lowMemory), [undefined, undefined, undefined]);
  assert.deepEqual([6473, 20000, 4500, 3000, 1500].map((free) => jobsThatFit(free, "20G")), [3, 3, 2, 1, 1]);
  assert.deepEqual(["14G", "8G", "infinity"].map((m) => jobsThatFit(20000, m)), [3, 2, 3]);
  assert.deepEqual([[6500, "12G"], [6500, "11G"], [4000, "20G"], [20000, "infinity"], [500, "1G"]].map(([free, cap]) => scenesThatFit(free as number, cap as string)), [2, 1, 1, 2, 1]);
  assert.deepEqual([5, 8, 9].map((g) => roomForScene(g * 2 ** 30)), [false, false, true]);
});

test("pieces follow each other, are multiples of the key frame distance, and the last ones are short", () => {
  assert.deepEqual(planPieces(53917, 1, 1800), [[0, 53916]]);
  assert.deepEqual(planPieces(100, 3, 1800), [[0, 99]]);
  for (const n of [1500, 53917, 240, 121]) {
    const p = planPieces(n, 3, 1800);
    assert.equal(p[0]![0], 0);
    assert.equal(p.at(-1)![1], n - 1);
    for (let i = 1; i < p.length; i++) assert.equal(p[i]![0], p[i - 1]![1] + 1);
    for (const [a, b] of p.slice(0, -1)) assert.equal((b - a + 1) % 120, 0);
  }
  assert.deepEqual(planPieces(53917, 3, 1800)[0], [0, 1799]);
  assert.ok(planPieces(1500, 3, 1800).length >= 3);
  // Of a part, they start where those of the whole do, and are never very short.
  assert.deepEqual(planSpan(0, 1499, 3, 1800), planPieces(1500, 3, 1800));
  for (const [from, to] of [[30, 1000], [119, 1000], [90, 1000], [90, 200], [130, 140], [0, 120], [5, 1201]] as const) {
    const p = planSpan(from, to, 3, 1800);
    assert.deepEqual([p[0]![0], p.at(-1)![1]], [from, to]);
    for (let i = 1; i < p.length; i++) assert.deepEqual([p[i]![0], p[i]![0] % 120], [p[i - 1]![1] + 1, 0]);
    if (to - from >= 60) assert.ok(p.every(([a, b]) => b - a + 1 >= 60), String(p));
  }
});

test("times of a project from Shotcut become frames", async (t) => {
  assert.deepEqual(["12", "00:00:01.500", "00:00:01,500", "01:01:00.040", "00:00:01:15", "2:03", "00:00:00.020"].map((x) => toFrames(x, 25)), [12, 38, 38, 91501, 40, 53, 0]);
  assert.deepEqual([toFrames("00:00:10.010", 60000 / 1001), toFrames("00:00:01;02", 30000 / 1001), toFrames("a:b", 25)], [600, undefined, undefined]);
  const dir = await mkdtemp(join(tmpdir(), "meltor-times-")), mlt = join(dir, "x.mlt"), p = new Project({ width: 1920, height: 1080, fps: [60, 1], hlg: false });
  t.after(() => rm(dir, { recursive: true, force: true }));
  p.add(p.track("v", "video"), { path: "a.mp4", start: 30, frames: 100 });
  await writeFile(mlt, p.toXml());
  const { root, info } = await readProject(mlt), clock = (n: string) => `00:00:${(Number(n) / 60).toFixed(3).padStart(6, "0")}`;
  await writeFile(mlt, p.toXml().replace(/ (in|out|length)="(\d+)"/g, (_, k, n) => ` ${k}="${clock(n)}"`).replace(/(name="length">)(\d+)/g, (_, k, n) => k + clock(n)));
  assert.match(await readFile(mlt, "utf8"), /<blank length="00:00:00.500"/);
  assert.deepEqual(await readProject(mlt), { root, info });
});

test("the copies melt renders: clips are closed, and the picture's has no sound", () => {
  const p = new Project({ width: 1920, height: 1080, fps: [60, 1], hlg: true });
  p.add(p.track("v", "video"), { path: "/a.mp4", start: 0, frames: 100 });
  p.add(p.track("m", "audio"), { path: "/c.wav", start: 10, frames: 50 });
  const root = parseXml(p.toXml()), before = JSON.stringify(root), lists = (e: Element) => elements(e, "playlist");
  const sound = renderCopy(root, "/folder", false), picture = renderCopy(root, "/folder", true);
  assert.equal(JSON.stringify(root), before);
  for (const c of [sound, picture]) for (const l of lists(c)) assert.equal(properties(l)["autoclose"], "1");
  assert.equal(elements(lists(sound).find((l) => l.attrs["id"] === "pl-m")!, "entry").length, 1);
  assert.deepEqual(elements(lists(picture).find((l) => l.attrs["id"] === "pl-m")!).filter((e) => e.tag !== "property").map((e) => [e.tag, e.attrs]), [["blank", { length: "60" }]]);
  for (const e of walk(picture)) if (e.tag === "producer" && properties(e)["mlt_service"]?.startsWith("avformat")) assert.equal(properties(e)["audio_index"], "-1");
  assert.equal(elements(elements(picture, "tractor")[0]!, "track").length, elements(elements(root, "tractor")[0]!, "track").length);
  assert.equal(picture.attrs["root"], "/folder");
});

// ---- held clips, with a melt that only fails: the project it was started with is what counts

/** What melt is given for the picture, by an engine that says it is this version of melty. */
async function meltGets(t: TestContext, project: Project, version: string): Promise<{ copy: Element; log: string }> {
  const dir = await mkdtemp(join(tmpdir(), "meltor-held-")), lines: string[] = [];
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "bin"));
  await writeFile(join(dir, "bin/melt"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await writeFile(join(dir, "VERSION"), `melty ${version}\nbuilt today\n`);
  await writeFile(join(dir, "x.mlt"), project.toXml());
  await assert.rejects(render(new Engine(dir), join(dir, "x.mlt"), join(dir, "x.mp4"), { jobs: 1, retries: 0 }, join(dir, "work"), (l) => lines.push(l)), /the picture failed 1 time/);
  return { copy: parseXml(await readFile(join(dir, "work/x.picture.mlt"), "utf8")), log: lines.join("\n") };
}
/** The producer's position at a frame of the timeline, which is where MLT reads the keyframes: it stops at the producer's end. */
function positionAt(root: Element, track: string, frame: number): number {
  let at = 0;
  for (const e of elements(elements(root, "playlist").find((l) => l.attrs["id"] === `pl-${track}`)!)) {
    if (e.tag === "blank") at += Number(e.attrs["length"]);
    if (e.tag !== "entry") continue;
    const p = elements(root, "producer").find((x) => x.attrs["id"] === e.attrs["producer"])!;
    return Math.min(Number(e.attrs["in"]) + frame - at, Number(p.attrs["out"]));
  }
  throw new Error(`nothing on track ${track}`);
}
const move = filters.rect([[0, [0, 0, 1920, 1080]], [0.5, [100, 100, 640, 360]]]);

test("a still of a clip that is not rendered has its keyframes at that second", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "meltor-still-")), engine = new Engine(dir), asked: number[] = [];
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "scene.txt"), "one");
  const clip: Clip = { name: "scene", plugin: "test 1", file: "scene.txt", gpu: false, inputs: () => ["scene.txt"], output: { width: 1920, height: 1080, frames: 240, color: "sdr" }, render: () => Promise.reject(new Error("not for a still")) };
  const v = await video({ size: "1080p", fps: 60 }, (b) => {
    b.track("whole").add(clip, { start: 1, duration: 5, hold: true, filters: [move, filters.opacity([[0, 1], [4, 0.5]])], fade: 0.5 });
    b.track("part").add(clip, { start: 2, from: 1.5, duration: 2, filters: [move], fade: 0.5 });
  }).load();
  const timeline = new Timeline(v, dir, engine, new Clips({ engine, dir, work: join(dir, "work"), video: v.format, log: () => {} }));
  await timeline.open();
  const frame = 210, still = { frame, picture: async (_: unknown, __: unknown, at: number) => { asked.push(at); return "/still.mp4"; } };
  const { copy } = await meltGets(t, await timeline.build({ lock: async () => ({ release: async () => {} }), dry: true, still }), "v0.2.1");
  assert.deepEqual(asked, [150, 180]); // the pictures: 2.5 s into the clip, and 1.5 s after its `from`
  assert.deepEqual([positionAt(copy, "whole", frame), positionAt(copy, "part", frame)], [150, 90]); // the keyframes: from the clip's first frame
  for (const p of elements(copy, "producer").slice(1)) for (const f of elements(p, "filter")) assert.equal(properties(f)["in"], "0");
});

test("keyframes go on while a clip is held after its source's end, with an engine that can do it", async (t) => {
  const p = new Project({ width: 1920, height: 1080, fps: [60, 1], hlg: false });
  p.add(p.track("moves", "video"), { path: "/a.mp4", start: 10, from: 20, frames: 200, sourceFrames: 100, filters: [move] });
  p.add(p.track("rests", "video"), { path: "/b.mp4", start: 0, frames: 200, sourceFrames: 100 });
  const now = await meltGets(t, p, "v0.2.1"), old = await meltGets(t, p, "v0.2.0");
  assert.deepEqual([positionAt(now.copy, "moves", 200), positionAt(now.copy, "rests", 199)], [210, 99]);
  assert.doesNotMatch(now.log, /warning/);
  assert.equal(positionAt(old.copy, "moves", 200), 99); // it would be white
  assert.match(old.log, /warning: this engine is older than melty v0\.2\.1/);
  assert.equal(positionAt(parseXml(p.toXml()), "moves", 200), 99); // the project is for Shotcut too
});

// ---- the watchdog, with fake-melt.ts in place of melt

async function watch(t: TestContext, modes: Record<number, string[]>, { jobs = 2, stallSeconds = 1, retries = 2 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "meltor-watch-")), started: ChildProcess[] = [], starts = [0, 0, 0], lines: string[] = [];
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pieces = [0, 1, 2].map((i): Piece => ({ label: `piece ${i}`, span: [i * 10, i * 10 + 9], frames: 10, out: join(dir, `${i}.mp4`), log: join(dir, `${i}.log`) }));
  const run = (p: Piece, log: number) => {
    const i = pieces.indexOf(p), c = spawn(process.execPath, [join(import.meta.dirname, "fake-melt.ts"), modes[i]?.[starts[i]!++] ?? "ok", p.out, String(p.frames)], { stdio: ["ignore", log, log] });
    started.push(c);
    return c;
  };
  const count = async (f: string) => (existsSync(f) ? Number(await readFile(f, "utf8")) : -1);
  const error = await runPieces(pieces, jobs, run, count, { stallSeconds, retries, retryDelay: 0, poll: 50, grace: 1000 }, (l) => lines.push(l)).then(() => undefined, (e: Error) => e);
  for (const p of started) assert.ok(p.exitCode !== null || p.signalCode !== null, "a melt was left running");
  return { dir, error: error?.message, text: lines.join("\n"), starts: [0, 1, 2].map((i) => started.filter((p) => p.spawnargs.includes(pieces[i]!.out)).length), files: await readdir(dir), done: await Promise.all(pieces.map((p) => count(p.out))) };
}

test("watchdog: good pieces run once", async (t) => {
  const r = await watch(t, {});
  assert.deepEqual([r.error, r.starts, r.done], [undefined, [1, 1, 1], [10, 10, 10]]);
  assert.ok(!r.files.some((f) => f.includes("attempt")));
});

test("watchdog: an encoder error is seen in the log, although melt goes on", async (t) => {
  const r = await watch(t, { 1: ["encoder"] }, { stallSeconds: 0 });
  assert.deepEqual([r.error, r.starts, r.done], [undefined, [1, 2, 1], [10, 10, 10]]);
  assert.match(r.text, /piece 1: encoder error: .*EncodePicture failed!: unsupported device \(2\).*try 2 of 3/);
  assert.match(await readFile(join(r.dir, "1.attempt1.log"), "utf8"), /EncodePicture failed/);
});

test("watchdog: a melt that hangs is run again, also one that ignores SIGTERM", async (t) => {
  const r = await watch(t, { 0: ["hang"], 1: ["deaf"], 2: ["hang", "hang"] }, { jobs: 3 });
  assert.deepEqual([r.error, r.starts, r.done], [undefined, [2, 2, 3], [10, 10, 10]]);
  assert.match(r.text, /no progress for \d+ s \(last frame 3/);
});

test("watchdog: a crash and a file cut short are run again", async (t) => {
  const r = await watch(t, { 0: ["crash"], 1: ["short"] });
  assert.deepEqual([r.error, r.starts, r.done], [undefined, [2, 2, 1], [10, 10, 10]]);
  assert.match(r.text, /melt ended with 1, 0 of 10 frames/);
  assert.match(r.text, /melt ended with 0, 9 of 10 frames/);
});

test("watchdog: one that was killed for its memory runs again with fewer at a time", async (t) => {
  const r = await watch(t, { 0: ["killed"], 1: ["killed"] }, { jobs: 3, retries: 0 });
  assert.deepEqual([r.error, r.starts, r.done], [undefined, [2, 2, 1], [10, 10, 10]]);
  assert.match(r.text, /probably out of memory; going on with 1 at a time/);
  assert.match((await watch(t, { 0: ["killed", "killed", "killed"], 1: ["killed", "killed"], 2: ["killed"] }, { jobs: 2, retries: 0 })).error!, /failed 1 time, last: melt ended with SIGKILL.*out of memory\?/);
});

test("watchdog: after the last try it fails and names the logs", async (t) => {
  const r = await watch(t, { 1: ["encoder", "encoder", "encoder"], 2: ["hang"] }, { jobs: 3, stallSeconds: 30 });
  assert.match(r.error!, /piece 1 failed 3 times, last: encoder error.*1\.log \(earlier: .*1\.attempt1\.log, .*1\.attempt2\.log\)/);
  assert.match((await watch(t, { 0: ["hang"] }, { retries: 0 })).error!, /piece 0 failed 1 time,/);
});

test("the log is read as it grows, also lines split between two reads", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "meltor-log-")), file = join(dir, "x.log"), w = new LogWatch(file);
  t.after(() => rm(dir, { recursive: true, force: true }));
  await w.poll();
  assert.deepEqual([w.frame, w.error], [-1, undefined]);
  writeFileSync(file, "Current Frame:          1, percentage: 0\rCurrent Frame:         12, percentage: 1\r[av1_nvenc @ 0x1] Encode");
  await w.poll();
  assert.deepEqual([w.frame, w.error], [12, undefined]);
  await appendFile(file, "Picture failed!: x\nCurrent Frame:  13, percentage: 1\r");
  await w.poll();
  assert.deepEqual([w.frame, w.error], [13, "[av1_nvenc @ 0x1] EncodePicture failed!: x"]);
});

test("the final render asks for a maximum bitrate: NVENC's own, its level's, is far below what -cq asks for", () => {
  const melt = pictureArgs("p.mlt", "o.mp4", { vcodec: "av1_nvenc", cq: 18 }, true);
  assert.ok(["0.vmaxrate=800M", "0.vbufsize=800M"].every((a) => melt.includes(a)), melt.join(" "));
  assert.match(encodeArgs("av1_nvenc", 24, 120, "p6").join(" "), /-maxrate 800M -bufsize 800M/);
});
