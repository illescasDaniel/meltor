import { filters as f, video } from "@danielxir96/meltor";
import { blender } from "meltor-plugin-blender";
import { remotion } from "meltor-plugin-remotion";
import { threejs } from "meltor-plugin-threejs";
import { vhs } from "meltor-plugin-vhs";

const fonts = { publicDir: "../public/fonts" };
const melt = threejs("./scenes/melt.ts");
const words = remotion("./scenes/words.tsx", fonts);
const cubes = threejs("./scenes/cubes.ts");
const glass = blender("./scenes/glass.ts");
const frames = remotion("./scenes/frames.tsx", fonts);
const check = vhs("./scenes/check.tape");

export default video({ size: "4k", fps: 60 }, (v) => {
  // One shot after another, two seconds to the bar.
  v.track("main").add(melt, { start: 0, duration: 4 })
    .add(words, { duration: 4 })
    .add(cubes, { duration: 4 })
    .add(glass, { duration: 4 })
    .add(frames, { duration: 4 })
    .add(check, { duration: 4 })
    .add(melt, { from: 4, duration: 6, filters: [f.liftGammaGain({ gain: 0.25 })] })
    .add(remotion("./scenes/end.tsx", fonts), { duration: 4 });

  // On top: a title, a picture in the corner, then every shot at once.
  v.track("a").add(remotion("./scenes/title.tsx", fonts), { start: 0.5, duration: 3.5 })
    .add(melt, { start: 21, from: 5, duration: 3, fade: 0.25, filters: corner() })
    .add(melt, { start: 24, from: 4, duration: 6, filters: tile(0, 0) });
  v.track("b").add(words, { start: 24.5, duration: 5.5, hold: true, filters: tile(1, 0) });
  v.track("c").add(cubes, { start: 25, duration: 5, hold: true, filters: tile(2, 0) });
  v.track("d").add(glass, { start: 25.5, duration: 4.5, hold: true, filters: tile(0, 1) });
  v.track("e").add(frames, { start: 26, duration: 4, hold: true, filters: tile(1, 1) });
  v.track("f").add(check, { start: 26.5, duration: 3.5, hold: true, filters: tile(2, 1) });

  v.audio("music").add("media/music.wav", { start: 0 });
});

/** From the full frame to its place in a wall of three by two, in half a second. */
function tile(column: number, row: number) {
  return [f.rect([[0, [0, 0, 3840, 2160]], [0.5, [100 + column * 1240, 388 + row * 732, 1160, 652]]])];
}

function corner() {
  const at = [2560, 1370, 1120, 630] as const;
  return [f.rect(at), f.roundedCorners(at, 48), f.dropShadow()];
}
