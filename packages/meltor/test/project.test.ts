import assert from "node:assert/strict";
import { test } from "node:test";
import { fadeDb, Project } from "../src/project.ts";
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

test("overlaps, empty videos and clips without a frame are errors", () => {
  const p = make(), t = p.track("v", "video");
  assert.throws(() => p.length, /empty/);
  assert.throws(() => p.add(t, { path: "/a", start: 0, frames: 0 }), /shorter than one frame/);
  p.add(t, { path: "/a", start: 0, frames: 60 });
  p.add(t, { path: "/b", start: 59, frames: 60 });
  assert.throws(() => p.toXml(), /track "v": two clips overlap at 0\.98/);
  assert.throws(() => p.track("v", "audio"), /exists/);
});
