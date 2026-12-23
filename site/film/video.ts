import { filters as f, video } from "@danielxir96/meltor";
import { remotion } from "meltor-plugin-remotion";
import { threejs } from "meltor-plugin-threejs";
import { vhs } from "meltor-plugin-vhs";

const fonts = { publicDir: "../public/fonts" };
const melt = threejs("./scenes/melt.ts");
const words = remotion("./scenes/words.tsx", fonts);
const cubes = threejs("./scenes/cubes.ts");
const frames = remotion("./scenes/frames.tsx", fonts);
const check = vhs("./scenes/check.tape");

export default video({ size: "4k", fps: 60 }, (v) => {
  // One shot after another, two seconds to the bar.
  v.track("main").add(melt, { start: 0, duration: 4 })
    .add(words, { duration: 4 })
    .add(cubes, { duration: 4 })
    .add(frames, { duration: 4 })
    .add(check, { duration: 4 })
    .add(melt, { from: 4, duration: 6 })
    .add(remotion("./scenes/end.tsx", fonts), { duration: 4 });

  // On top: a title, a picture in the corner, then every shot at once.
  v.track("a").add(remotion("./scenes/title.tsx", fonts), { start: 0.5, duration: 3.5 })
    .add(melt, { start: 17, from: 5, duration: 3, fade: 0.25, filters: corner() })
    .add(words, { start: 20, duration: 6, hold: true, filters: tile(140, 100) });
  v.track("b").add(cubes, { start: 20.5, duration: 5.5, hold: true, filters: tile(1960, 100) });
  v.track("c").add(frames, { start: 21, duration: 5, hold: true, filters: tile(140, 1100) });
  v.track("d").add(check, { start: 21.5, duration: 4.5, hold: true, filters: tile(1960, 1100) });

  v.audio("music").add("media/music.wav", { start: 0 });
});

/** From the full frame to a quarter of it, in half a second. */
function tile(x: number, y: number) {
  return [f.rect([[0, [0, 0, 3840, 2160]], [0.5, [x, y, 1740, 979]]])];
}

function corner() {
  const at = [2560, 1370, 1120, 630] as const;
  return [f.rect(at), f.roundedCorners(at, 48), f.dropShadow()];
}
