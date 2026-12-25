// The sentences that can be played on the website. make.ts turns them into its files.
import { video } from "@danielxir96/meltor";
import { voice } from "meltor-plugin-voice";
import { narrator } from "./narrator.ts";

const me = voice(narrator);

/** The calmest take of each, of seven. */
const seeds = [6, 4, 5];
export const sentences = [
  "Nobody read this out loud. A computer made it from a line of text, in my voice.",
  "Change one sentence, and Meltor speaks only that sentence again.",
  "And it knows when I say each word, so a picture can wait, and appear right now.",
];

export default video({ size: "1080p", fps: 60 }, (v) => {
  sentences.forEach((text, i) => v.audio("voice").add(me.say(text, { name: `voice-${i + 1}`, seed: seeds[i]! })));
});
