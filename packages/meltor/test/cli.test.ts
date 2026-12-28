/** The `meltor` command: what it refuses before it renders anything, what it never replaces, and what it says. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, openSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Engine, findEngine } from "../src/engine.ts";
import { exec, must } from "../src/process.ts";
import { Run, type RunOptions } from "../src/run.ts";
import { finish } from "../src/verify.ts";
import { fakeGpu } from "./fake-gpu.ts";

let engine: Engine | undefined, dir = "", gpu: Awaited<ReturnType<typeof fakeGpu>>;
try { engine = findEngine(); } catch { /* the tests are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)", CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url)), lock = process.env["MELTOR_GPU_LOCK"];
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "meltor-cli-"));
  process.env["MELTOR_GPU_LOCK"] = "none";
  if (!engine) return;
  gpu = await fakeGpu(engine, join(dir, "gpu"));
  await must("ffmpeg", engine.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x192:r=30:d=1", "-f", "lavfi", "-i", "sine=d=1:r=48000", "-c:v", "libsvtav1", "-preset", "12", "-pix_fmt", "yuv420p", "-c:a", "libopus", join(dir, "cam.mp4")]);
});
after(async () => { if (lock === undefined) delete process.env["MELTOR_GPU_LOCK"]; else process.env["MELTOR_GPU_LOCK"] = lock; await rm(dir, { recursive: true, force: true }); });

const HEAD = `import { video, filters } from ${JSON.stringify(new URL("../dist/index.js", import.meta.url).href)};\n`;
const file = async (name: string, body = 'v.track("a").add("cam.mp4");', settings = "") => { await writeFile(join(dir, name), `${HEAD}export default video({ size: [320, 192], fps: 30${settings} }, (v) => { ${body} });\n`); return join(dir, name); };
const cli = async (...args: string[]) => { const r = await exec(process.execPath, [CLI, ...args, "--engine", gpu.engine.dir], { cwd: dir, env: { ...process.env, NO_COLOR: "1" } }); return { ...r, out: r.stdout.toString() }; };
const fails = async (why: RegExp, ...args: string[]) => {
  const { code, stderr } = await cli(...args);
  assert.match(stderr, why);
  assert.doesNotMatch(stderr, /^ {4}at /m);
  assert.deepEqual([code, await gpu.calls()], [1, []], "nothing was rendered");
};
const quiet = { log: () => {} };

test("a file the video is made from is never replaced, also by a link or with --overwrite", { skip }, async () => {
  await file("cam.ts");
  await symlink("cam.mp4", join(dir, "link.mp4"));
  await writeFile(join(dir, "table.mp4"), "LUT_3D_SIZE 2\n" + "0 0 0\n".repeat(8));
  await file("table.ts", 'v.track("a").add("cam.mp4", { filters: [filters.lut("table.mp4")] });');
  await mkdir(join(dir, ".meltor/stills"), { recursive: true });
  await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", join(dir, "cam.mp4"), "-frames:v", "1", join(dir, ".meltor/stills/still-0.png")]);
  await file("still.ts", 'v.track("a").add(".meltor/stills/still-0.png", { duration: 1 });');
  await new Run(join(dir, "cam.ts"), quiet).project(join(dir, "cam.mlt"));
  const names = ["cam.mp4", "table.mp4", ".meltor/stills/still-0.png"], all = () => Promise.all(names.map((f) => readFile(join(dir, f), "base64"))), old = await all();
  for (const args of [["cam.ts"], ["cam.ts", "--out", "link.mp4"], ["cam.ts", "--mlt", "cam.mp4"], ["cam.mlt"], ["cam.mlt", "--out", "link.mp4"], ["table.ts"], ["still.ts", "--stills", "0"]]) await fails(/this video is made from/, ...args, "--overwrite");
  assert.deepEqual(await all(), old);
});

test("--mlt keeps files that are there, and never takes the name of a script", { skip }, async () => {
  const source = await file("p.ts"), text = await readFile(source, "utf8");
  await writeFile(join(dir, "mine.mlt"), "mine");
  await fails(/mine\.mlt exists\. Use --overwrite/, "p.ts", "--mlt", "mine.mlt");
  for (const more of [[], ["--overwrite"]]) await fails(/p\.ts is not a name for a project/, "p.ts", "--mlt", "p.ts", ...more);
  await fails(/--mlt writes only the project.*Leave out --out/, "p.ts", "--mlt", "new.mlt", "--out", "new.mp4");
  assert.deepEqual([await readFile(join(dir, "mine.mlt"), "utf8"), await readFile(source, "utf8"), existsSync(join(dir, "new.mlt"))], ["mine", text, false]);
  assert.equal((await cli("p.ts", "--mlt", "mine.mlt", "--overwrite")).code, 0);
  assert.match(await readFile(join(dir, "mine.mlt"), "utf8"), /<mlt /);
});

test("an output that can't be written stops before the render, and one that fails leaves nothing", { skip }, async () => {
  await file("o.ts");
  await mkdir(join(dir, "folder.mp4"));
  await fails(/the folder .*no\/such does not exist/, "o.ts", "--out", "no/such/o.mp4");
  await fails(/folder\.mp4 is a folder/, "o.ts", "--out", "folder.mp4", "--overwrite");
  await assert.rejects(finish(engine!, join(dir, "x.mp4"), async (part) => { await writeFile(part, "half"); throw new Error("no"); }, () => {}), /no/);
  assert.deepEqual((await readdir(dir)).filter((f) => f.includes(".part")), []);
});

test("a file that appears while the render runs stays", { skip }, async () => {
  const input = await file("late.ts"), lines: string[] = [], go = (o: RunOptions) => new Run(input, { engine: gpu.engine.dir, look: false, log: (l) => { lines.push(l); if (l.startsWith("rendering")) writeFileSync(join(dir, "late.mp4"), "precious"); }, ...o }).render();
  assert.equal(await go({}), join(dir, "late-2.mp4"));
  assert.match(lines.join("\n"), /warning: .*late\.mp4 was made by something else.*late-2\.mp4\n.*done: .*late-2\.mp4/s);
  assert.equal(await readFile(join(dir, "late.mp4"), "utf8"), "precious");
  assert.equal(await go({ overwrite: true }), join(dir, "late.mp4"));
  assert.notEqual(await readFile(join(dir, "late.mp4"), "utf8"), "precious");
});

test("two renders in one work folder take turns, also without the GPU lock", { skip }, async () => {
  const input = await file("two.ts", 'v.track("a").add("cam.mp4", { duration: 10, hold: true });'), events: string[] = [];
  const go = (name: string) => new Run(input, { engine: gpu.engine.dir, look: false, out: join(dir, `${name}.mp4`), render: { jobs: 2, reuse: false, retries: 0 }, log: (l) => { if (/^(two\.ts|done)/.test(l)) events.push(name); } }).render();
  await Promise.all([go("one"), go("two")]);
  assert.ok([["one", "one", "two", "two"], ["two", "two", "one", "one"]].some((e) => String(e) === String(events)), events.join());
  await gpu.calls();
});

test("Ctrl+C ends with the exit code of the signal", { skip }, async () => {
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
    const input = await file("stop.ts");
    await writeFile(input, `${await readFile(input, "utf8")}process.kill(process.pid, "${signal}"); await new Promise((done) => setTimeout(done, 200));\n`);
    const r = await cli("stop.ts");
    assert.deepEqual([r.code, await gpu.calls()], [code, []]);
    assert.match(r.stderr, /stopping .*error: stopped/s);
  }
});

test("--json: what the video file prints goes to stderr", { skip }, async () => {
  await file("talk.ts", 'console.log("hello"); process.stdout.write("raw\\n"); v.track("a").add("cam.mp4");');
  for (const args of [["talk.ts", "--check"], ["sound", "talk.ts"]]) {
    const { code, out, stderr } = await cli(...args, "--json");
    assert.deepEqual([code, typeof JSON.parse(out)], [0, "object"]);
    assert.match(stderr, /hello\nraw\n/);
  }
});

test("mistakes in a video file: what is wrong and where, without a stack trace", { skip }, async () => {
  await file("boom.ts", 'throw new Error("boom-x");');
  await file("undef.ts", "const q = undefined; q.x();");
  await writeFile(join(dir, "syntax.ts"), "const a = 1;\nconst b = = 2;\n");
  await writeFile(join(dir, "gone.ts"), 'import "./nope.ts";\n');
  await writeFile(join(dir, "name.ts"), HEAD.replace("filters", "nope"));
  await writeFile(join(dir, "nobuild.ts"), `${HEAD}export default video({ fps: 30 });\n`);
  await file("fine.ts");
  await mkdir(join(dir, "folder.ts"));
  await writeFile(join(dir, "text"), "");
  for (const [why, ...args] of [
    [/^error: \S+\/boom\.ts:2: boom-x$/m, "boom.ts"], [/undef\.ts:2: TypeError: Cannot read/, "undef.ts"], [/syntax\.ts:\d: SyntaxError: /, "syntax.ts"], [/gone\.ts: .*nope\.ts/, "gone.ts"], [/name\.ts:1: SyntaxError: .*'nope'/, "name.ts"],
    [/video\(\) needs a function/, "nobuild.ts"], [/folder\.ts is a folder/, "folder.ts"], [/cam\.mp4 is not a video as code/, "cam.mp4"], [/text: a file is where a folder should be/, "fine.ts", "--work", "text"],
  ] as const) await fails(why, ...args, "--check");
});

test("a render goes on when nobody reads its messages any more, or the disk they go to is full", { skip }, async () => {
  await file("pipe.ts");
  const go = (name: string, stdout: "pipe" | number, ...more: string[]) => new Promise<{ code: number | null; err: string }>((done) => {
    const p = spawn(process.execPath, [CLI, "pipe.ts", "--no-look", "--engine", gpu.engine.dir, ...(name ? ["--out", name] : []), ...more], { cwd: dir, stdio: ["ignore", stdout, "pipe"] });
    let err = "";
    p.stderr!.on("data", (d) => { err += d; });
    p.stdout?.once("data", () => p.stdout!.destroy());
    p.on("close", (code) => done({ code, err }));
  });
  assert.deepEqual(await go("pipe1.mp4", "pipe"), { code: 0, err: "" });
  const full = openSync("/dev/full", "w"), r = await go("pipe2.mp4", full);
  assert.deepEqual([r.code, r.err], [0, "warning: the disk is full, so what Meltor prints is lost\n"]);
  assert.ok(existsSync(join(dir, "pipe1.mp4")) && existsSync(join(dir, "pipe2.mp4")));
  assert.equal((await go("", full, "--check", "--json")).code, 1, "the result itself is lost");
  await gpu.calls();
});

test("--stills: all moments are looked at first, and each is made once", { skip }, async () => {
  await file("s.ts");
  for (const [why, times] of [[/--stills: no moments/, ""], [/--stills 99: the video ends at 1 s/, "0.5,99"], [/--stills -1: expected seconds from 0 on/, "-1,0.5"]] as const) await fails(why, "s.ts", "--stills", times);
  await fails(/--stills has its own moments/, "s.ts", "--stills", "0.5", "--range", "0,1");
  await fails(/--sheet shows the whole video/, "s.ts", "--sheet", "--range", "0,1");
  await fails(/--mlt writes the project of the whole video/, "s.ts", "--mlt", "s.mlt", "--range", "0,1");
  assert.ok(!existsSync(join(dir, ".meltor/stills/s-0.5.png")));
  assert.equal((await cli("s.ts", "--stills", "0.5,0.50,0")).out.match(/s-0\.5\.png/g)?.length, 1);
  assert.deepEqual(await gpu.calls(), ["0-0", "15-15"]);
});

test("--stills of a plugin's clip: any name, and mistakes of the plugin say which clip", { skip }, async () => {
  const go = async (still: string) => {
    await file("p.ts", `const png = (size) => async (_, out, ctx) => { ctx.log("may hang for " + ctx.stallSeconds); await must("png", ctx.engine.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=" + size, "-frames:v", "1", out]); };
      v.track("a").add({ name: "a/b", plugin: "p 1", file: "p.ts", gpu: false, inputs: () => [], output: { width: 320, height: 192, frames: 30, color: "sdr", alpha: true }, render: async () => {}, still: ${still} });`);
    await writeFile(join(dir, "p.ts"), (await readFile(join(dir, "p.ts"), "utf8")).replace("{ video, filters }", "{ video, must }"));
  };
  for (const [still, why] of [['async () => { throw new Error("boom"); }', /^error: clip "a\/b" \(p\.ts\): boom$/m], ["async () => {}", /clip "a\/b" \(p\.ts\): still\(\) wrote no picture/], ['png("160x96")', /clip "a\/b" \(p\.ts\): still\(\) wrote 160x96 instead of 320x192/], ["async () => {}", /still\(\) wrote no picture/]] as const) {
    await go(still);
    await fails(why, "p.ts", "--stills", "0.5");
  }
  await go('png("320x192")');
  const { code, out, stderr } = await cli("p.ts", "--stills", "0.5");
  assert.deepEqual([code, stderr, await gpu.calls()], [0, "", ["15-15"]]);
  assert.match(out, /a\/b: may hang for 180\n/, "the default of --stall-seconds");
});

test("a plugin that waits for nothing is an error, also with both locks", { skip, timeout: 60_000 }, async () => {
  for (const gpuClip of [false, true]) {
    await file("never.ts", `v.track("a").add({ name: "n", plugin: "p 1", file: "p.ts", gpu: ${gpuClip}, inputs: () => [], output: { width: 320, height: 192, frames: 30, color: "sdr" }, render: () => new Promise(() => {}) });`);
    const { code, stderr } = await exec(process.execPath, [CLI, "never.ts", "--engine", gpu.engine.dir], { cwd: dir, env: { ...process.env, MELTOR_GPU_LOCK: join(dir, "gpu.lock") } });
    assert.deepEqual([code, stderr], [1, 'error: clip "n" (p.ts) was not rendered: the plugin never finished, because it waits for a promise that nothing settles\n']);
  }
  await file("nofile.ts", 'v.track("a").add({ name: "n", plugin: "p 1", gpu: false, inputs: () => [], output: { width: 320, height: 192, frames: 30, color: "sdr" }, render: async () => {} });');
  await fails(/^error: clip "n": its plugin has to set `file`/m, "nofile.ts");
});

test("--range: mistakes in seconds, before clips are made, and a warning when the video ends first", { skip }, async () => {
  const input = await file("r.ts");
  await new Run(input, quiet).project(join(dir, "r.mlt"));
  for (const name of ["r.ts", "r.mlt"]) for (const more of [[], ["--check"]]) {
    await fails(/--range 5,6: the video ends at 1 s/, name, "--range", "5,6", ...more);
    await fails(/--range 0\.5,0\.51: that is less than one frame/, name, "--range", "0.5,0.51", ...more);
    await fails(/--range -1,1: expected two moments in seconds/, name, "--range", "-1,1", ...more);
  }
  const { code, out } = await cli("r.ts", "--range", "0.9,5", "--no-look");
  assert.deepEqual([code, out.match(/warning: --range 0\.9,5: the video ends at 1 s, so the range ends there too/g)?.length, await gpu.calls()], [0, 1, ["27-29"]]);
  assert.match((await cli("r.ts", "--range", "0.9,5", "--check")).out, /ends there too\n.*range: 3 frames, 0\.1 s/s);
});

test("--clean keeps what the video and other projects in the work folder use", { skip }, async () => {
  const svg = (text: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32"><rect x="4" y="4" width="${text}" height="9" fill="white"/></svg>`, work = join(dir, "clean");
  await writeFile(join(dir, "a.svg"), svg("10"));
  await writeFile(join(dir, "b.svg"), svg("20"));
  const [a, b] = await Promise.all(["a", "b"].map((n) => file(`${n}.ts`, `v.track("a").add("${n}.svg", { duration: 1 });`, ', color: "hlg"'))) as [string, string];
  for (const f of [a, b]) await new Run(f, { ...quiet, work }).project();
  assert.deepEqual(await new Run(a, { ...quiet, work }).clean(), []);
  await writeFile(join(dir, "a.svg"), svg("30"));
  await new Run(a, { ...quiet, work }).project();
  assert.deepEqual((await new Run(a, { ...quiet, work }).clean(true)).map((u) => u.name), ["a.svg.png"]); // the older one
  assert.deepEqual((await readdir(join(work, "clips"))).filter((f) => f.endsWith(".mov")).map((f) => f.slice(0, 5)).sort(), ["a.svg", "b.svg"]);
});
