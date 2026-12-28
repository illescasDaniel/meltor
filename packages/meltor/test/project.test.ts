import assert from "node:assert/strict";
import { test } from "node:test";
import { type Cut, denoiseDelay, fadeDb, Project, type VoiceOptions } from "../src/project.ts";
import { elements, parseXml, properties } from "../src/xml.ts";

const make = (hlg = true) => new Project({ width: 3840, height: 2160, fps: [60, 1], hlg });

test("the project has Shotcut's track layout", () => {
  const p = make(), low = p.track("low", "video"), high = p.track("high", "video"), music = p.track("music", "audio");
  p.add(low, { path: "/a.mp4", start: 0, frames: 100 });
  p.add(high, { path: "/b.png", start: 20, frames: 30, image: true });
  p.add(music, { path: "/c.wav", start: 10, frames: 50, from: 5 });
  const x = parseXml(p.toXml()), tractor = elements(x, "tractor")[0]!;
  assert.deepEqual(elements(tractor, "track").map((t) => [t.attrs["producer"], t.attrs["hide"]]),
    [["background", undefined], ["pl-low", undefined], ["pl-high", undefined], ["pl-music", "video"]]);
  const over = elements(tractor, "transition").map(properties).filter((t) => t["mlt_service"] === "movit.overlay");
  assert.deepEqual(over.map((t) => [t["a_track"], t["b_track"], t["disable"]]), [["0", "1", "1"], ["1", "2", "0"]]);
  assert.equal(tractor.attrs["out"], "99");
  assert.equal(properties(tractor)["shotcut:colorTransfer"], "arib-std-b67");
  const [a, b, c] = elements(x, "producer").filter((e) => e.attrs["id"] !== "black");
  assert.deepEqual([a!.attrs["in"], a!.attrs["out"], properties(a!)["eof"], properties(a!)["audio_index"]], ["0", "99", "pause", "-1"]);
  assert.deepEqual([properties(b!)["mlt_service"], properties(b!)["length"]], ["qimage", "31"]);
  assert.deepEqual([c!.attrs["in"], c!.attrs["out"], properties(c!)["video_index"]], ["0", "54", "-1"]);
  const entry = elements(elements(x, "playlist").find((l) => l.attrs["id"] === "pl-music")!, "entry")[0]!;
  assert.deepEqual([entry.attrs["in"], entry.attrs["out"]], ["5", "54"]);
});

test("voice cuts overlap, alternate tracks and make up for the denoiser's delay", () => {
  const p = make();
  p.add(p.track("v", "video"), { path: "/a.mp4", start: 0, frames: 200 });
  p.voice("voice", [{ path: "/a.mov", start: 0, end: 100, from: 30 }, { path: "/b.mov", start: 100, end: 200, from: 50 }]);
  const [, a, b] = p.tracks.map((t) => t.entries[0]!);
  assert.deepEqual([a!.start, a!.a, a!.b - a!.a + 1], [0, 32, 102]); // it can't start 2 frames earlier, so it reads 2 frames later
  assert.deepEqual([b!.start, b!.a, b!.b - b!.a + 1], [96, 48, 104]); // 2 for the crossfade, 2 for the delay, which are muted
  assert.match(p.toXml(), /name="level">0=-60;2=-60;3=-8\.34;/);
});

test("crossfades keep the power constant", () => {
  for (let k = 1; k < 4; k++) assert.ok(Math.abs(10 ** (fadeDb(k, 4, true) / 10) + 10 ** (fadeDb(k, 4, false) / 10) - 1) < 0.002);
  assert.deepEqual([fadeDb(0, 4, true), fadeDb(4, 4, true), fadeDb(4, 4, false)], [-60, 0, -60]);
});

test("the noise reduction's delay at each frame rate: frames and samples", () => {
  const at = (n: number, d = 1) => { const { frames, rest } = denoiseDelay([n, d]); return [frames, Math.round((frames * 48000 * d) / n) - rest]; };
  // The delay in samples, measured with clicks through melt.
  assert.deepEqual([at(24000, 1001), at(24), at(25), at(30), at(48), at(50), at(60), at(120)], [[1, 1838], [1, 1360], [1, 960], [1, 1280], [2, 1400], [1, 960], [2, 1600], [4, 1520]]);
  assert.equal(denoiseDelay([60000, 1001]).rest, 0);
  const { frames, rest } = denoiseDelay([30000, 1001]);
  assert.ok(frames === 2 && Math.abs(3203.2 - rest - 1759) <= 1, String(rest));
});

/** What the tracks of a voice add up to at the end of every frame, as power, and the loudest gain. */
const gains = (cuts: Cut[], options: VoiceOptions = {}): { tracks: string[]; sum: number[]; top: number[] } => {
  const p = make();
  p.voice("me", cuts, { denoise: 0, ...options });
  const x = parseXml(p.toXml()), sum = Array<number>(p.length).fill(0), top = Array<number>(p.length).fill(0);
  for (const t of p.tracks) for (const e of t.entries) {
    const keys = properties(elements(elements(x, "producer").find((y) => y.attrs["id"] === e.producer)!, "filter").at(-1)!)["level"]!.split(";").map((k) => k.split("=").map(Number) as [number, number]);
    assert.ok(keys.every(([f], i) => f >= 0 && f <= e.b - e.a && (!i || f > keys[i - 1]![0])), JSON.stringify(keys));
    // The first frames are the silence of the noise reduction, which makes up for its delay.
    for (let k = options.denoise && e.start ? denoiseDelay(p.fps).frames : 0; k <= e.b - e.a; k++) {
      const i = keys.findIndex(([f]) => f >= k), [f1, y1] = keys.at(i)!, [f0, y0] = i > 0 ? keys[i - 1]! : [f1, y1], db = i < 0 || f1 === f0 ? y1 : y0 + ((y1 - y0) * (k - f0)) / (f1 - f0), g = db <= -60 ? 0 : 10 ** (db / 20);
      sum[e.start + k]! += g * g;
      top[e.start + k] = Math.max(top[e.start + k]!, g);
    }
  }
  return { tracks: p.tracks.map((t) => t.name), sum, top };
};
/** Cuts of these lengths, one after another, from the middle of a long source. */
const cutsOf = (...lengths: number[]): Cut[] => { let end = 0; return lengths.map((n, i) => ({ path: `/${i}.wav`, from: 1000 * i + 50, start: end, end: end += n })); };

test("crossfades of any length and next to short cuts: no hole and no bump", () => {
  for (const crossfade of [0, 1, 2, 3, 4, 5, 7, 12]) for (const short of [1, 2, 3, 4, 5, 6, 30]) for (const denoise of [0, 0.3]) {
    const { sum } = gains(cutsOf(30, short, 30), { crossfade, denoise, fadeIn: 0, fadeOut: 0 }), db = sum.map((s) => 10 * Math.log10(s + 1e-9));
    assert.ok(db.length === 60 + short && Math.min(...db) > -2.6 && Math.max(...db) < 0.9, `crossfade ${crossfade}, a cut of ${short}: ${db.map((x) => x.toFixed(1)).join(" ")}`);
  }
  assert.deepEqual(gains(cutsOf(30, 1, 1, 1, 30)).tracks, ["me-a", "me-b", "me-c"]);
  assert.deepEqual(gains(cutsOf(30, 30, 30)).tracks, ["me-a", "me-b"]);
});

test("a crossfade overlaps as many frames as it says, or as the sources have", () => {
  const overlap = (crossfade: number, more: Partial<Cut> = {}, next: Partial<Cut> = {}) => {
    const p = make(), [a, b] = cutsOf(30, 30);
    p.voice("me", [{ ...a!, ...more }, { ...b!, ...next }], { crossfade, denoise: 0, fadeIn: 0 });
    const [x, y] = p.tracks.map((t) => t.entries[0]!), level = properties(elements(elements(parseXml(p.toXml()), "producer").find((e) => e.attrs["id"] === x!.producer)!, "filter")[0]!)["level"]!;
    // The keyframes of the first cut's fade, without the one it starts from and the one at the start of the cut.
    const n = level.split(";").length - 2, frames = x!.start + x!.b - x!.a + 1 - y!.start;
    assert.ok(frames === n || frames === n + 1, `${frames} frames for a fade of ${n}`); // one more is muted
    return n;
  };
  assert.deepEqual([0, 1, 2, 3, 4, 5, 12].map((n) => overlap(n)), [0, 1, 2, 3, 4, 5, 12]);
  assert.deepEqual([overlap(4, { sourceFrames: 80 }), overlap(4, {}, { from: 0 }), overlap(4, { sourceFrames: 80 }, { from: 0 })], [2, 2, 0]);
});

test("a short voice fades in and out once, in what it has", () => {
  for (let n = 2; n <= 14; n++) {
    const { top } = gains(cutsOf(n)), peak = top.indexOf(Math.max(...top));
    assert.ok(top[0] === (n < 3 ? 1 : 0) && top.at(-1) === 0 && top[peak] === 1, `${n}: ${top}`);
    assert.ok(top.every((g, i) => !i || (i <= peak ? g >= top[i - 1]! : g <= top[i - 1]!)), `${n}: ${top}`);
  }
});

test("a clip that is held after its source's end is turned down there", () => {
  const p = make(), t = p.track("v", "video"), clip = { path: "/a.mp4", audio: true, sourceFrames: 100 };
  p.add(t, { ...clip, start: 0, from: 40, frames: 90 });
  p.add(t, { ...clip, start: 90, from: 120, frames: 10 });
  p.add(t, { ...clip, start: 100, from: 40, frames: 60 });
  p.add(t, { ...clip, start: 160, from: 40, frames: 90, audio: false });
  assert.deepEqual(elements(parseXml(p.toXml()), "producer").slice(1).map((e) => elements(e, "filter").map(properties).map((f) => [f["mlt_service"], f["level"], f["in"]])),
    [[["volume", "58=0;59=-100", "40"]], [["volume", "-100", "99"]], [], []]);
});

test("overlaps, empty videos and clips without a frame are errors", () => {
  const p = make(), t = p.track("v", "video");
  assert.throws(() => p.length, /empty/);
  assert.throws(() => p.add(t, { path: "/a", start: 0, frames: 0 }), /shorter than one frame/);
  p.add(t, { path: "/a", start: 0, frames: 60 });
  p.add(t, { path: "/b", start: 59, frames: 60 });
  assert.throws(() => p.toXml(), /track "v": two clips overlap at 0\.98/);
  assert.throws(() => p.track("v", "audio"), /exists/);
});
