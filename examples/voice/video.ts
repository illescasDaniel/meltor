// A video that speaks. The pictures follow the words: nothing here is timed by hand.
import { readFileSync } from "node:fs";
import { type SoundClip, video } from "@danielxir96/meltor";
import { voice } from "meltor-plugin-voice";

// A made-up voice: VoxCPM2 drew it from a description, and it is nobody's.
const her = voice({ reference: "assets/reference.flac", transcript: readFileSync(new URL("assets/reference.txt", import.meta.url), "utf8") });

export default video({ size: "1080p", fps: 30, title: "A video that speaks" }, (v) => {
  const pictures = v.track("pictures"), over = v.track("over"), speech = v.audio("speech");
  let now = 0;
  /** Says a text over a picture, and returns when its words are said, in seconds of the video. */
  const scene = (picture: string, text: SoundClip) => {
    const start = now, t = v.timing(text);
    pictures.add(picture, { start, duration: t.duration });
    speech.add(text, { start });
    now += t.duration;
    return { end: now, at: (words: string) => start + t.at(words) };
  };

  scene("assets/title.svg", her.say("This voice was never recorded. It is a clone, made from a few seconds of sound."));

  const count = scene("assets/empty.svg", her.say("The pictures wait for the words: a circle, a square, and a triangle."));
  for (const [i, shape] of ["circle", "square", "triangle"].entries()) {
    const start = count.at(shape);
    (i ? v.track(shape) : over).add(`assets/${shape}.svg`, { start, duration: count.end - start, fade: { in: 0.15 } });
  }

  scene("assets/change.svg", her.say("Change one sentence, and Meltor speaks only that sentence again."));
  scene("assets/end.svg", her.say("And please tell people when a voice is made by a computer, like this one.", { pause: 0.8 }));
});
