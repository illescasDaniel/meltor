/** Colour tables: what is accepted, and which filter draws them. */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Clips } from "../src/clips.ts";
import { type Engine, findEngine } from "../src/engine.ts";
import { lut, saturation } from "../src/filters.ts";
import { checkLut, hasGpuLut, lutsToGpu } from "../src/lut.ts";
import { pictureId } from "../src/picture.ts";
import { pqInOnePass } from "../src/pq.ts";
import { must } from "../src/process.ts";
import { Project } from "../src/project.ts";
import { pictureArgs, renderCopy } from "../src/render.ts";
import { Timeline } from "../src/timeline.ts";
import { validate } from "../src/validate.ts";
import { type AddOptions, video } from "../src/video.ts";
import { elements, formatXml, parseXml, properties } from "../src/xml.ts";
import { canDraw, fakeGpu } from "./fake-gpu.ts";

let engine: Engine | undefined, dir = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)", table = (head: string, rows = 8, last = "") => `${head}\n${"0.5 0.25 0\n".repeat(rows)}${last}`;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "meltor-lut-"));
  await writeFile(join(dir, "look.cube"), table('TITLE "a look"\n# comment\nLUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1.0 1.0 1.0\n'));
  if (engine) await must("ffmpeg", engine.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=red:s=64x64:r=30:d=1", "-c:v", "libsvtav1", "-preset", "12", join(dir, "a.mkv")]);
});
after(() => rm(dir, { recursive: true, force: true }));
const project = async (filters: AddOptions["filters"]) => {
  const v = await video({ size: [64, 64], fps: 30, color: "hlg" }, (v) => { v.track("a").add("a.mkv", { color: "as-is", filters }); }).load();
  const t = new Timeline(v, dir, engine!, new Clips({ engine: engine!, dir, work: join(dir, "work"), video: v.format, log: () => {} }));
  await t.open();
  return parseXml((await t.build({ lock: () => Promise.reject(new Error("no GPU needed")) })).toXml());
};
const filtersOf = (root: ReturnType<typeof parseXml>) => elements(elements(root, "producer")[1]!, "filter").map((f) => { const { in: _in, out: _out, ...p } = properties(f); return p; });

test("what a table has to be", async () => {
  const file = join(dir, "x.cube"), check = async (text: string) => { await writeFile(file, text); await checkLut(file, 'track "a", clip 1'); };
  await check(table("LUT_3D_SIZE 2").replaceAll("\n", "\r\n"));
  for (const [text, error] of [
    ["", /no LUT_3D_SIZE/], [table("LUT_3D_SIZE 2", 7), /7 table lines, expected 2\^3 = 8/], [table("LUT_1D_SIZE 8"), /line 1: LUT_1D_SIZE is not supported, only 3D tables are/],
    [table("LUT_3D_SIZE 2\nDOMAIN_MAX 2 2 2"), /line 2: only a table from 0 to 1/], [table("LUT_3D_SIZE 1", 1), /LUT_3D_SIZE is 1: expected 2 to 129/], [table("LUT_3D_SIZE 2\nLUT_3D_INPUT_RANGE 0 1"), /line 2: LUT_3D_INPUT_RANGE is not supported/],
    [table("LUT_3D_SIZE 2", 7, "1 1\n"), /bad table line "1 1"/],
    // What FFmpeg can't read: melt would go on without the table.
    [`\ufeff${table("LUT_3D_SIZE 2")}`, /byte order mark/], [table(" LUT_3D_SIZE 2"), /line 1: remove the space before LUT_3D_SIZE/], [table("LUT_3D_SIZE 2").replace(/^(.*)\n(.*)/, "$2\n$1"), /line 1: colours before LUT_3D_SIZE/], [table(`LUT_3D_SIZE 2\n#${"x".repeat(600)}`), /a line is too long/],
  ] as const) await assert.rejects(check(text), error);
  await writeFile(join(dir, "look.txt"), table("LUT_3D_SIZE 2"));
  await assert.rejects(checkLut(join(dir, "look.txt"), "a"), /its name has to end in \.cube/);
  await assert.rejects(checkLut(join(dir, "none.cube"), 'track "a", clip 1'), /track "a", clip 1: colour table .*none\.cube: /);
});

test("in the project it is Shotcut's filter, in the render movit.lut3d, or FFmpeg's after a movit filter", { skip }, async () => {
  const root = await project([lut("look.cube"), saturation(1.2)]), path = join(dir, "look.cube"), cpu = { "av.file": path, "av.interp": "tetrahedral", mlt_service: "avfilter.lut3d" }, more = { saturation: "1.2000", mlt_service: "movit.saturation" };
  assert.deepEqual(filtersOf(root), [cpu, more]);
  await writeFile(join(dir, "v.mlt"), formatXml(root));
  assert.deepEqual(await validate(join(dir, "v.mlt"), engine!), { errors: [], warnings: [] });
  const log: string[] = [], gpu = renderCopy(root, dir, true), old = renderCopy(root, dir, true);
  await lutsToGpu(gpu, dir, true, (l) => log.push(l));
  assert.deepEqual([filtersOf(gpu), log], [[{ resource: path, mlt_service: "movit.lut3d" }, more], ["colour tables on the GPU: 1"]]);
  assert.equal(pqInOnePass(gpu), undefined);
  const span = elements(elements(gpu, "producer")[1]!, "filter").map((f) => [properties(f)["in"], properties(f)["out"]]);
  assert.deepEqual(span[0], span[1]);
  await lutsToGpu(old, dir, false, (l) => log.push(l));
  assert.deepEqual([filtersOf(old), log.length], [[{ mlt_service: "movit.saturation", saturation: "1" }, cpu, more], 1]);
  assert.match(pqInOnePass(old) ?? "", /lut3d/);
  await assert.rejects(project([lut("no.cube")]), /track "a", clip 1: colour table .*no\.cube/);
});

test("the table on the graphics card, FFmpeg's in melt and FFmpeg's alone give the same picture", { skip: skip || (canDraw() && hasGpuLut(engine!) ? false : "needs xvfb-run and a melty with movit.lut3d") }, async () => {
  const gpu = await fakeGpu(engine!, join(dir, "gpu"), true), size = "320x192", raw = async (args: string[]) => { const b = (await must("ffmpeg", engine!.ffmpeg, ["-v", "error", ...args, "-frames:v", "1", "-pix_fmt", "yuv444p10le", "-f", "rawvideo", "-"])).stdout as Buffer; return new Uint16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
  const rows = [...Array(125).keys()].map((i) => [i % 5, Math.floor(i / 5) % 5, Math.floor(i / 25)].map((x) => x / 4)).map(([r, g, b]) => `${(0.1 + 0.7 * r! ** 1.2).toFixed(6)} ${(0.05 + 0.8 * g!).toFixed(6)} ${(0.2 * r! + 0.6 * b! + 0.1).toFixed(6)}`);
  await writeFile(join(dir, "real.cube"), `LUT_3D_SIZE 5\n${rows.join("\n")}\n`);
  for (const [hlg, tags] of [[false, ["bt709", "bt709", "bt709"]], [true, ["bt2020", "arib-std-b67", "bt2020nc"]]] as const) {
    // Large patches of one colour: how the colours are brought to half and full size is not what counts here.
    const clip = join(dir, `patches-${hlg}.mkv`), set = `setparams=range=tv:color_primaries=${tags[0]}:color_trc=${tags[1]}:colorspace=${tags[2]}`;
    await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `nullsrc=s=10x6:r=30:d=2,format=yuv444p10le,geq=lum='300+6*mod(X*7+Y*13\\,60)':cb='452+4*mod(X*11+Y*5\\,31)':cr='452+4*mod(X*3+Y*17\\,31)',scale=${size.replace("x", ":")}:flags=neighbor,format=yuv420p10le,${set}`, "-c:v", "ffv1", clip]);
    const p = new Project({ width: 320, height: 192, fps: [30, 1], hlg }), out: Uint16Array[] = [];
    p.add(p.track("a", "video"), { path: clip, start: 0, frames: 60, filters: [lut(join(dir, "real.cube"))] });
    for (const onGpu of [true, false]) {
      const copy = renderCopy(parseXml(p.toXml()), dir, true), mlt = join(dir, `real-${hlg}-${onGpu}.mlt`), file = mlt.replace(".mlt", ".mp4");
      await lutsToGpu(copy, dir, onGpu, () => {});
      await writeFile(mlt, formatXml(copy));
      await must("melt", gpu.engine.melt, pictureArgs(mlt, file, { vcodec: "av1_nvenc", cq: 18 }, hlg));
      out.push(await raw(["-ss", "1", "-i", file, "-vf", "scale=flags=neighbor"]));
    }
    const table = `scale=flags=neighbor:in_color_matrix=${hlg ? "bt2020" : "bt709"}:in_range=tv,format=gbrp10le,lut3d=file=${join(dir, "real.cube")}:interp=tetrahedral,scale=flags=neighbor:out_color_matrix=${hlg ? "bt2020" : "bt709"}:out_range=tv`;
    const right = await raw(["-ss", "1", "-i", clip, "-vf", table]), plain = await raw(["-ss", "1", "-i", clip, "-vf", "scale=flags=neighbor"]);
    const far = (x: Uint16Array) => { let most = 0; for (let y = 16; y < 192; y += 32) for (let x0 = 16; x0 < 320; x0 += 32) for (let c = 0; c < 3; c++) { const i = c * 320 * 192 + y * 320 + x0; most = Math.max(most, Math.abs(x[i]! - right[i]!)); } return most; };
    const off = [...out, plain].map(far);
    assert.ok(off[0]! <= 6 && off[1]! <= 6 && off[2]! > 50, `${hlg ? "HLG" : "SDR"}: ${off}`);
  }
});

test("another table in the same file is another picture", { skip }, async () => {
  const root = await project([lut("look.cube")]), id = () => pictureId(engine!, root, dir), was = await id();
  assert.equal(await id(), was);
  await writeFile(join(dir, "look.cube"), table("LUT_3D_SIZE 2").replace("0.25", "0.26"));
  assert.notEqual(await id(), was);
});
