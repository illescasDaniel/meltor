/** The plugin on its own, with small scenes. Most tests need Manim (MELTOR_MANIM or PATH); none needs LaTeX or a graphics card. */
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { type Clip, type Engine, exec, findEngine, must, type RenderContext, type VideoFormat, which } from "@danielxir96/meltor";
import { manim } from "../src/index.ts";

let dir = "", engine: Engine | undefined;
try { engine = findEngine(); } catch { /* the tests below are skipped */ }
const own = process.env["MELTOR_MANIM"] || which("manim");
const skip = !engine ? "the engine is not installed (meltor setup)" : !own ? "Manim is not installed" : false;
let files = 0;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "meltor-test-"));
  await mkdir(join(dir, "tmp"));
  process.env["TMPDIR"] = join(dir, "tmp"); // to see what is left there, whatever else runs on this computer
  if (own) process.env["MELTOR_MANIM"] = own;
});
after(() => rm(dir, { recursive: true, force: true }));

const VIDEO: VideoFormat = { width: 64, height: 36, fps: [30, 1], color: "sdr" };
const context = (video = VIDEO, log: string[] = []): Omit<RenderContext, "output"> => ({
  dir, resolve: (p) => join(dir, p), video, frames: undefined, cache: join(dir, ".cache"),
  browser: () => { throw new Error("no browser is needed"); }, engine: engine!, log: (l) => log.push(l),
});
async function output(clip: Clip, video = VIDEO): Promise<RenderContext> {
  const ctx = context(video), o = typeof clip.output === "function" ? await clip.output(ctx) : clip.output;
  return Object.assign(ctx, { output: { ...o, fps: o.fps ?? ctx.video.fps } });
}
const file = async (name: string, code: string): Promise<string> => { await writeFile(join(dir, name), code); return name; };
const scene = (body: string, more = "") => `from manim import *\nimport meltor\n${more}\nclass Test(Scene):\n    def construct(self):\n${body.split("\n").map((l) => `        ${l}\n`).join("")}`;
/** Every frame as RGBA. */
async function pictures(video: string, { width, height } = VIDEO): Promise<Buffer[]> {
  const { stdout } = await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", video, "-vf", "format=rgba", "-f", "rawvideo", "-"]), size = width * height * 4;
  return Array.from({ length: stdout.length / size }, (_, i) => stdout.subarray(i * size, (i + 1) * size));
}
const pixel = (p: Buffer, x: number, y: number, width = 64): number[] => [...p.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
const film = async (clip: Clip, name: string): Promise<Buffer[]> => { const out = join(dir, name); await clip.render(out, await output(clip)); return pictures(out); };
const still = async (clip: Clip, second = 0): Promise<Buffer> => { const out = join(dir, `still-${++files}.png`); await clip.still!(second, out, await output(clip)); return (await pictures(out))[0]!; };
const inputs = async (clip: Clip): Promise<string[]> => (await clip.inputs(context())).filter((f) => f.startsWith(dir)).map((f) => f.slice(dir.length + 1)).sort();
/** Manim's pictures are 8 units high: 4.5 pixels per unit here, with the middle at 32, 18. */
const SQUARE = "s = Square(4, color=RED, fill_opacity=1, stroke_width=0)\n";

test("wrong options, and a Manim that is missing or broken", async () => {
  assert.throws(() => manim("scene.ts"), /takes the path of a \.py file/);
  assert.throws(() => manim("scene.py", { processes: 0 }), /whole number above 0/);
  await assert.rejects(output(manim("gone.py")), /gone\.py does not exist/);
  const clip = manim(await file("any.py", "")), { MELTOR_MANIM, PATH } = process.env;
  try {
    process.env["MELTOR_MANIM"] = join(dir, "nothing");
    await assert.rejects(output(clip), /MELTOR_MANIM: .*nothing does not exist/);
    delete process.env["MELTOR_MANIM"];
    process.env["PATH"] = join(dir, "tmp");
    await assert.rejects(output(clip), /Manim was not found.*uv tool install manim/);
    process.env["PATH"] = PATH;
    await mkdir(join(dir, ".venv/bin"), { recursive: true }); // the project's own comes first
    await writeFile(join(dir, ".venv/bin/manim"), "#!/bin/sh\necho 'No module named manim' >&2\nexit 3\n");
    await chmod(join(dir, ".venv/bin/manim"), 0o755);
    await assert.rejects(output(clip), /\.venv\/bin\/manim failed \(exit code 3\):\n {2}No module named manim/);
  } finally {
    await rm(join(dir, ".venv"), { recursive: true, force: true });
    process.env["PATH"] = PATH;
    if (MELTOR_MANIM === undefined) delete process.env["MELTOR_MANIM"]; else process.env["MELTOR_MANIM"] = MELTOR_MANIM;
  }
});

/** Each in a folder of its own. */
const wrong = async (code: string, options = {}): Promise<unknown> => {
  const folder = `wrong-${++files}`;
  await mkdir(join(dir, folder));
  return film(manim(await file(`${folder}/wrong.py`, code), { alpha: true, ...options }), `${folder}.mov`);
};

// Manim takes two seconds to start, so these run next to each other.
describe("scenes", { concurrency: 4 }, () => {
  test("a transparent scene: exact length, exact colours, and the same pictures from any number of processes", { skip }, async () => {
    const path = await file("move.py", scene(`${SQUARE}s.set_fill("#336699", 0.5)\nself.add(s)\nself.play(s.animate(rate_func=linear).shift(RIGHT * 3), run_time=0.5)\nself.wait(0.5)`));
    const ctx = await output(manim(path, { alpha: true }));
    assert.deepEqual(ctx.output, { width: 64, height: 36, frames: 30, color: "sdr", alpha: true, fps: [30, 1] });
    const all = await film(manim(path, { alpha: true, processes: 1 }), "one.mov");
    assert.equal(all.length, 30);
    assert.deepEqual(pixel(all[0]!, 2, 2), [0, 0, 0, 0]);
    // Not darkened by its alpha: Cairo's 8 bits, multiplied by a half and rounded down, are off by two at most.
    const [r, g, b, a] = pixel(all[0]!, 32, 18) as [number, number, number, number];
    assert.ok(Math.abs(r - 0x33) <= 2 && Math.abs(g - 0x66) <= 2 && Math.abs(b - 0x99) <= 2 && Math.abs(a - 128) <= 1, String([r, g, b, a]));
    assert.equal(pixel(all[0]!, 45, 18)[3], 0);
    assert.ok(pixel(all[29]!, 50, 18)[3]! > 100);
    const three = await film(manim(path, { alpha: true, processes: 3 }), "three.mov");
    assert.ok(three.length === 30 && three.every((p, i) => p.equals(all[i]!)));
    assert.ok((await still(manim(path, { alpha: true }), 0.3)).equals(all[9]!));
    assert.ok((await still(manim(path, { alpha: true }), 99)).equals(all[29]!));
  });

  test("an opaque scene is a lossless file that Meltor converts", { skip }, async () => {
    const clip = manim(await file("solid.py", scene('self.camera.background_color = "#19C3B1"\nself.wait(0.2)')));
    for (const color of ["sdr", "hlg"] as const) {
      const ctx = await output(clip, { ...VIDEO, color }), out = join(dir, `solid-${color}.mp4`);
      assert.equal(ctx.output.color, "sdr");
      await clip.render(out, ctx);
      const { stdout } = await must("ffprobe", engine!.ffprobe, ["-v", "error", "-count_packets", "-show_entries", "stream=codec_name,pix_fmt,color_space,nb_read_packets", "-of", "json", out]);
      const { color_space = "unknown", ...stream } = JSON.parse(stdout.toString()).streams[0];
      assert.deepEqual([stream, color_space], [{ codec_name: "ffv1", pix_fmt: "yuv444p10le", nb_read_packets: "6" }, color === "hlg" ? "bt709" : "unknown"]);
      const matrix = color === "hlg" ? "bt709" : "smpte170m", raw = await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", out, "-frames:v", "1", "-vf", `scale=in_color_matrix=${matrix}:in_range=tv,format=rgba`, "-f", "rawvideo", "-"]);
      assert.ok([0x19, 0xc3, 0xb1].every((x, i) => Math.abs(raw.stdout[i]! - x) <= 1), `${color}: ${[...raw.stdout.subarray(0, 3)]}`);
    }
  });

  test("props, prints, sound, and only one scene drawn of several", { skip }, async () => {
    await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=d=0.1", join(dir, "beep.wav")]);
    const path = await file("props.py", scene(`print("hello", meltor.props["color"], meltor.width, meltor.height, meltor.fps)\n${SQUARE}s.set_color(meltor.props["color"])\nself.add(s)\nself.wait(0.2)\nself.add_sound("beep.wav")\nself.wait(0.1)`)
      + "\nclass Other(Test):\n    pass\n");
    await assert.rejects(output(manim(path)), /props\.py has 2 scenes \(Test, Other\): choose one with manim\("props\.py", \{ scene: "Test" \}\)/);
    await assert.rejects(output(manim(path, { scene: "Tset" })), /props\.py has no scene "Tset"; it has Test, Other/);
    const log: string[] = [];
    const clip = manim(path, { scene: "Other", props: { color: "#00FF00" } });
    assert.equal(clip.name, "Other");
    await clip.inputs(context(VIDEO, log));
    assert.deepEqual(log, ["[scene] hello #00FF00 64 36 30.0", "warning: the clip has no sound. Put beep.wav on an audio track, 0.20 s after the clip's start"]);
    assert.deepEqual(pixel(await still(clip), 32, 18), [0, 255, 0, 255]);
  });

  test("the files a scene uses are found, and a change of one asks Manim again", { skip }, async () => {
    await mkdir(join(dir, "parts/lib"), { recursive: true });
    await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "color=blue:s=8x8", "-frames:v", "1", join(dir, "parts/blue.png")]);
    await file("parts/logo.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#ff0000"/></svg>');
    await file("parts/lib/__init__.py", "");
    await file("parts/lib/sizes.py", "TIME = 0.2\n");
    await file("parts/data.json", "[1, 2]");
    await file("parts/unused.py", "");
    await file("parts/manim.cfg", "[CLI]\nbackground_color = #00FF00\npixel_width = 100\n");
    const path = await file("parts/scene.py", scene(`json.load(open("data.json"))\nself.add(ImageMobject("blue.png").scale_to_fit_height(2).shift(LEFT * 3), SVGMobject("logo.svg", height=2).shift(RIGHT * 3))\nself.wait(TIME)`, "import json\nfrom lib.sizes import TIME\n")), clip = manim(path);
    assert.deepEqual(await inputs(clip), ["parts/blue.png", "parts/data.json", "parts/lib/__init__.py", "parts/lib/sizes.py", "parts/logo.svg", "parts/manim.cfg", "parts/scene.py"]);
    assert.ok((await clip.inputs(context())).some((f) => f.endsWith("METADATA"))); // Manim's version
    const p = await still(clip);
    assert.deepEqual([pixel(p, 2, 2), pixel(p, 18, 18), pixel(p, 45, 18)].map((c) => c.slice(0, 3).map((x) => Math.round(x / 255))), [[0, 1, 0], [0, 0, 1], [1, 0, 0]]);
    assert.equal((await output(clip)).output.frames, 6);
    await file("parts/lib/sizes.py", "TIME = 0.4 # longer\n");
    assert.equal((await output(clip)).output.frames, 12);
    assert.deepEqual((await readdir(join(dir, "parts"))).sort(), ["blue.png", "data.json", "lib", "logo.svg", "manim.cfg", "scene.py", "unused.py"]); // Manim left nothing
  });

  test("images with soft edges over nothing", { skip }, async () => {
    const path = await file("soft.py", scene("a = np.zeros((8, 8, 4), dtype=np.uint8)\na[:] = (200, 100, 50, 128)\nself.add(ImageMobject(a).scale_to_fit_height(4))\nself.wait(0.1)"));
    const p = pixel(await still(manim(path, { alpha: true })), 32, 18);
    assert.ok([200, 100, 50, 128].every((x, i) => Math.abs(x - p[i]!) <= 2), String(p));
  });

  test("waits keep the scene in time, also at 59.94 fps and after wait_until", { skip }, async () => {
    const at = { ...VIDEO, fps: [60000, 1001] as [number, number] };
    // Manim alone gives 17 frames for each of these waits, and 510 for all: 0.13 s too few.
    assert.equal((await output(manim(await file("waits.py", scene("for _ in range(30): self.wait(0.3)"))), at)).output.frames, Math.round((9 * 60000) / 1001));
    const until = scene("s = Square()\nt = ValueTracker(0)\ns.add_updater(lambda m, dt: t.increment_value(dt))\nself.add(s)\nself.wait_until(lambda: t.get_value() > 0.45, max_time=20)\ns.clear_updaters()\nself.wait(0.5)");
    const { frames } = (await output(manim(await file("until.py", until)))).output;
    assert.ok(frames! >= 29 && frames! <= 32, String(frames));
  });

  test("random numbers are the same in every process", { skip }, async () => {
    const path = await file("random_.py", scene("g = np.random.default_rng()\nfor _ in range(6):\n    s = Square(5, fill_opacity=1, stroke_width=0, color=rgb_to_color([random.random(), np.random.random(), g.random()]))\n    self.add(s)\n    self.wait(0.1)", "import random"));
    const [one, two] = [await film(manim(path, { alpha: true, processes: 1 }), "r1.mov"), await film(manim(path, { alpha: true, processes: 4 }), "r2.mov")];
    assert.ok(one.length === 18 && one.every((p, i) => p.equals(two[i]!)));
    assert.notDeepEqual(pixel(one[0]!, 32, 18), pixel(one[17]!, 32, 18));
  });

  test("a vertical video is 8 units high too, unless the scene says otherwise", { skip }, async () => {
    const tall = { ...VIDEO, width: 36, height: 64 };
    const top = async (more: string): Promise<number> => {
      const clip = manim(await file("tall.py", scene(`${SQUARE}self.add(s.scale_to_fit_height(2).to_edge(UP, buff=0))\nself.wait(0.1)`, more))), out = join(dir, "tall.png");
      await clip.still!(0, out, await output(clip, tall));
      const p = (await pictures(out, tall))[0]!;
      assert.ok(pixel(p, 18, 0, 36)[0]! > 200);
      return Array.from({ length: 64 }, (_, y) => pixel(p, 18, y, 36)[0]!).filter((r) => r > 128).length;
    };
    assert.equal(await top(""), 16);
    assert.equal(await top("config.frame_height, config.frame_width = 16, 9"), 8);
  });

  test("errors name the line of the scene", { skip }, async () => {
    await Promise.all([
      assert.rejects(wrong(scene("self.wait(0.1)\nself.nope()")), /AttributeError: 'Test' object has no attribute 'nope' \(wrong\.py line 7\)/),
      assert.rejects(wrong("from manim import *\nclass Test(Scene:\n"), /SyntaxError: .*\(wrong\.py line 2\)/),
      assert.rejects(wrong("import nothing_like_this\n"), /No module named 'nothing_like_this' \(wrong\.py line 1\)/),
    ]);
    await Promise.all([
      assert.rejects(wrong("from manim import *\n"), /wrong\.py has no scene/),
      assert.rejects(wrong(scene("self.add(Square())")), /Test has no length/),
      assert.rejects(wrong(scene("import os\nself.wait(1 if 'info' in open(os.environ['MELTOR_MANIM_CONFIG']).read() else 2)")), /not the same every time/),
    ]);
  });
});

test("a process that fails while it draws stops the others, and nothing is left", { skip }, async () => {
  await assert.rejects(wrong(scene("import os, json\nself.wait(1)\nif json.load(open(os.environ['MELTOR_MANIM_CONFIG']))['worker'] == 1: raise ValueError('late')\nself.wait(1)"), { processes: 3 }), /ValueError: late \(wrong\.py line 8\)/);
  assert.deepEqual(await readdir(join(dir, "tmp")), []);
  assert.equal((await exec("pgrep", ["-f", `${dir}/tmp/`])).stdout.toString(), "");
});

test("LaTeX that is missing", { skip }, async () => {
  const { PATH } = process.env;
  try {
    process.env["PATH"] = join(dir, "tmp");
    await assert.rejects(wrong(scene('self.add(MathTex("x"))\nself.wait(0.1)')), /latex was not found\. MathTex and Tex need LaTeX.*wrong\.py line 6/);
  } finally { process.env["PATH"] = PATH; }
});
