import { filters as f, video } from "@danielxir96/meltor";
import { blender } from "meltor-plugin-blender";
import { captions } from "meltor-plugin-captions";
import { html } from "meltor-plugin-html";
import { manim } from "meltor-plugin-manim";
import { remotion } from "meltor-plugin-remotion";
import { threejs } from "meltor-plugin-threejs";
import { vhs } from "meltor-plugin-vhs";
import { voice } from "meltor-plugin-voice";
import { narrator } from "../voice/narrator.ts";

const fonts = { publicDir: "../public/fonts" };
const melt = threejs("./scenes/melt.ts");
const words = remotion("./scenes/words.tsx", fonts);
const cubes = threejs("./scenes/cubes.ts");
const glass = blender("./scenes/glass.ts");
const circles = manim("./scenes/circles.py");
const page = html("./scenes/page.html", fonts);
const frames = remotion("./scenes/frames.tsx", fonts);
const check = vhs("./scenes/check.tape");
const me = voice(narrator);
const nobody = me.say("Nobody recorded this. I typed it.", { name: "nobody", seed: 3 });
const every = me.say("These words appear exactly when you hear them.", { name: "every-word", seed: 3 });

export default video({ size: "4k", fps: 60 }, (v) => {
  // These shots know when each word is said.
  const spoken = remotion("./scenes/spoken.tsx", { ...fonts, props: { from: 0.5, words: v.timing(nobody).words } });
  const rings = remotion("./scenes/rings.tsx", { props: { from: 0.4, words: v.timing(every).words } });
  const written = captions(v.timing(every), { style: "./scenes/captions.html", words: 5 });

  // One shot after another, two seconds to the bar.
  v.track("main").add(melt, { start: 0, duration: 4 })
    .add(words, { duration: 4 })
    .add(cubes, { duration: 4 })
    .add(glass, { duration: 4 })
    .add(circles, { duration: 4 })
    .add(page, { duration: 4 })
    .add(spoken, { duration: 4 })
    .add(rings, { duration: 4 })
    .add(frames, { duration: 4 })
    .add(check, { duration: 4 })
    .add(melt, { from: 4, duration: 6, filters: [f.liftGammaGain({ gain: 0.25 })] })
    .add(remotion("./scenes/end.tsx", fonts), { duration: 4 });

  // On top: a title, a picture in the corner, then every shot at once.
  v.track("a").add(remotion("./scenes/title.tsx", fonts), { start: 0.5, duration: 3.5 })
    .add(melt, { start: 37, from: 5, duration: 3, fade: 0.25, filters: corner() })
    .add(melt, { start: 40, from: 4, duration: 6, filters: tile(0, 0) });
  v.track("b").add(words, { start: 40.5, duration: 5.5, hold: true, filters: tile(1, 0) });
  v.track("c").add(cubes, { start: 41, duration: 5, hold: true, filters: tile(2, 0) });
  v.track("d").add(glass, { start: 41.5, duration: 4.5, hold: true, filters: tile(3, 0) });
  v.track("e").add(circles, { start: 42, duration: 4, hold: true, filters: tile(4, 0) });
  v.track("f").add(page, { start: 42.25, duration: 3.75, hold: true, filters: tile(0, 1) });
  v.track("g").add(spoken, { start: 42.5, duration: 3.5, hold: true, filters: tile(1, 1) });
  v.track("h").add(rings, { start: 42.75, duration: 3.25, hold: true, filters: tile(2, 1) });
  v.track("text").add(written, { start: 28.4, duration: 3.6, hold: true })
    .add(written, { start: 42.75, duration: 3.25, hold: true, filters: tile(2, 1) });
  v.track("i").add(frames, { start: 43, duration: 3, hold: true, filters: tile(3, 1) });
  v.track("j").add(check, { start: 43.25, duration: 2.75, hold: true, filters: tile(4, 1) });

  // The music makes room for the voice.
  v.audio("voice").add(nobody, { start: 24.5 })
    .add(every, { start: 28.4 });
  v.audio("music").add("media/music.wav", { start: 0, filters: [f.volume([[24, 0], [24.4, -12], [31.4, -12], [32, 0]])] });
});

/** From the full frame to its place in a wall of five by two, in half a second. */
function tile(column: number, row: number) {
  return [f.rect([[0, [0, 0, 3840, 2160]], [0.5, [60 + column * 754, 659 + row * 446, 704, 396]]])];
}

function corner() {
  const at = [2560, 1370, 1120, 630] as const;
  return [f.rect(at), f.roundedCorners(at, 48), f.dropShadow()];
}
