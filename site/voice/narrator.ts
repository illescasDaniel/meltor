// The voice of the website and its film: a clone of Daniel's, who wrote Meltor and agreed to it for this site only.
// The recording is not in this repository. Without it the site can still be built, but nothing new can be said.
import { readFileSync } from "node:fs";
import type { VoiceOptions } from "meltor-plugin-voice";

const recording = process.env["MELTOR_VOICE_REFERENCE"];
export const narrator: VoiceOptions = recording
  ? { reference: recording, transcript: readFileSync(recording.replace(/\.\w+$/, ".txt"), "utf8") }
  : { reference: "MELTOR_VOICE_REFERENCE is not set", transcript: "None." };
