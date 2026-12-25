// Speaks the sentences of video.ts and makes what the website needs: a sound file for each, and samples.json with the times of the words.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findEngine, loudness, must, Run, type Word } from "@danielxir96/meltor";
import { sentences } from "./video.ts";

const HERE = import.meta.dirname, CLIPS = join(HERE, ".meltor/clips"), engine = findEngine(), samples = [];
await new Run(join(HERE, "video.ts")).sound();
for (const [i, text] of sentences.entries()) {
  const name = `voice-${i + 1}`, record = readdirSync(CLIPS).filter((f) => f.startsWith(`${name}-`) && f.endsWith(".json")).map((f) => join(CLIPS, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]!;
  const { timing } = JSON.parse(readFileSync(record, "utf8")) as { timing: { duration: number; words: Word[] } }, wav = record.replace(/json$/, "wav"), { lufs, peak } = await loudness(engine, wav);
  // As loud as the film, unless its peaks would go over -1 dBFS.
  await must("encoding", engine.ffmpeg, ["-v", "error", "-y", "-i", wav, "-af", `volume=${Math.min(-14 - lufs, -1 - peak).toFixed(2)}dB`, "-ac", "1", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", join(HERE, `../public/media/${name}.m4a`)]);
  samples.push({ file: `${name}.m4a`, text, duration: timing.duration, words: timing.words.map((w) => [w.text, w.start]) });
}
writeFileSync(join(HERE, "samples.json"), `[\n${samples.map((s) => `  ${JSON.stringify(s)}`).join(",\n")}\n]\n`);
