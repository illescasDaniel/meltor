import { filters as f, video } from "@danielxir96/meltor";
import { blender } from "meltor-plugin-blender";
import { captions } from "meltor-plugin-captions";
import { html } from "meltor-plugin-html";
import { manim } from "meltor-plugin-manim";
import { remotion } from "meltor-plugin-remotion";
import { talkingHead } from "meltor-plugin-talking-head";
import { threejs } from "meltor-plugin-threejs";
import { vhs } from "meltor-plugin-vhs";
import { voice } from "meltor-plugin-voice";
import { narrator } from "../voice/narrator.ts";
import { take } from "./take.ts";

const fonts = { publicDir: "../public/fonts" };
const melt = threejs("./scenes/melt.ts");
const words = remotion("./scenes/words.tsx", fonts);
const cubes = threejs("./scenes/cubes.ts");
const glass = blender("./scenes/glass.ts");
const circles = manim("./scenes/circles.py");
const page = html("./scenes/page.html", fonts);
const heard = html("./scenes/heard.html", fonts);
const frames = remotion("./scenes/frames.tsx", fonts);
const check = vhs("./scenes/check.tape");
const me = voice(narrator);
const nobody = me.say("Nobody recorded this. I typed it.", { name: "nobody", seed: 3 });
const every = me.say("These words appear exactly when you hear them.", { name: "every-word", seed: 3 });
const never = me.say("My lips never said this. A computer moved them.", { name: "lips", seed: 3 });
const card = [2190, 290, 1340, 1480] as const;
const head = talkingHead({ takes: take, sound: never, before: 0.35, after: 1, width: card[2], height: card[3], name: "head" });

export default video({ size: "4k", fps: 60 }, (v) => {
  // These shots know when each word is said.
  const lips = remotion("./scenes/lips.tsx", { ...fonts, props: { from: 0.35, words: v.timing(never).words, card } });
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
    .add(lips, { duration: 4 })
    .add(rings, { duration: 4 })
    .add(heard, { duration: 4 })
    .add(frames, { duration: 4 })
    .add(check, { duration: 4 })
    .add(melt, { from: 4, duration: 6, filters: [f.liftGammaGain({ gain: 0.25 })] })
    .add(remotion("./scenes/end.tsx", fonts), { duration: 4 });

  // On top: a title, a picture in the corner, then every shot at once.
  v.track("a").add(remotion("./scenes/title.tsx", fonts), { start: 0.5, duration: 3.5 })
    .add(head, { start: 28, duration: 4, filters: [f.rect(card), f.roundedCorners(card, 200)] })
    .add(melt, { start: 45, from: 5, duration: 3, fade: 0.25, filters: corner() })
    .add(melt, { start: 48, from: 4, duration: 6, filters: tile(0, 0) });
  v.track("b").add(words, { start: 48.5, duration: 5.5, hold: true, filters: tile(1, 0) });
  v.track("c").add(cubes, { start: 49, duration: 5, hold: true, filters: tile(2, 0) });
  v.track("d").add(glass, { start: 49.5, duration: 4.5, hold: true, filters: tile(3, 0) });
  v.track("e").add(circles, { start: 50, duration: 4, hold: true, filters: tile(0, 1) });
  v.track("f").add(page, { start: 50.25, duration: 3.75, hold: true, filters: tile(1, 1) });
  v.track("g").add(spoken, { start: 50.5, duration: 3.5, hold: true, filters: tile(2, 1) });
  v.track("h").add(lips, { start: 50.75, duration: 3.25, hold: true, filters: tile(3, 1) });
  v.track("h2").add(head, { start: 50.75, duration: 3.25, hold: true, filters: onTile(card, 3, 1) });
  v.track("i").add(rings, { start: 51, duration: 3, hold: true, filters: tile(0, 2) });
  v.track("text").add(written, { start: 32.4, duration: 3.6, hold: true })
    .add(written, { start: 51, duration: 3, hold: true, filters: tile(0, 2) });
  v.track("j").add(heard, { start: 51.25, duration: 2.75, hold: true, filters: tile(1, 2) });
  v.track("k").add(frames, { start: 51.5, duration: 2.5, hold: true, filters: tile(2, 2) });
  v.track("l").add(check, { start: 51.75, duration: 2.25, hold: true, filters: tile(3, 2) });

  // The music makes room for the voice.
  v.audio("voice").add(nobody, { start: 24.5 })
    .add(never, { start: 28.35 })
    .add(every, { start: 32.4 });
  v.audio("music").add("media/music.wav", { start: 0, filters: [f.volume([[24, 0], [24.4, -12], [35.4, -12], [36, 0]])] });
});

/** From the full frame to its place in a wall of four by three, in half a second. */
function tile(column: number, row: number) {
  return [f.rect([[0, [0, 0, 3840, 2160]], [0.5, [85 + column * 930, 287 + row * 545, 880, 495]]])];
}

function corner() {
  const at = [2560, 1370, 1120, 630] as const;
  return [f.rect(at), f.roundedCorners(at, 48), f.dropShadow()];
}

/** The face, on its card in a shot that goes to its place in the wall. */
function onTile([x, y, width, height]: readonly [number, number, number, number], column: number, row: number) {
  const k = 880 / 3840;
  return [f.rect([[0, [x, y, width, height]], [0.5, [85 + column * 930 + x * k, 287 + row * 545 + y * k, width * k, height * k]]])];
}
