// The sentences that can be played on the website. make.ts turns them into its files.
// The voice is a clone of Daniel's, who wrote Meltor and agreed to it for this page. The recording is not in this repository.
import { readFileSync } from "node:fs";
import { MeltorError, video } from "@danielxir96/meltor";
import { voice } from "meltor-plugin-voice";

const reference = process.env["MELTOR_VOICE_REFERENCE"];
if (!reference) throw new MeltorError("set MELTOR_VOICE_REFERENCE to a recording of the voice, with its transcript beside it as .txt");
const me = voice({ reference, transcript: readFileSync(reference.replace(/\.\w+$/, ".txt"), "utf8"), seed: 2 });

export const sentences = [
  "Nobody read this out loud. A computer made it from a line of text, in my voice.",
  "Change one sentence, and Meltor speaks only that sentence again.",
  "And it knows when I say each word, so a picture can wait, and appear right now.",
];

export default video({ size: "1080p", fps: 60 }, (v) => {
  sentences.forEach((text, i) => v.audio("voice").add(me.say(text, { name: `voice-${i + 1}` })));
});
