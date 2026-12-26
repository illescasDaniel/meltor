/** Narration from text, in a voice cloned from a recording (VoxCPM2: https://github.com/OpenBMB/VoxCPM). */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { MeltorError, type PlanContext, type SoundClip, type SoundMaker, type SoundPart, type Word } from "@danielxir96/meltor";
import { runPython } from "@danielxir96/meltor/python";
import { tools } from "./setup.ts";

export interface VoiceOptions {
  /** 12 to 16 s of clean speech in whole sentences: your own voice, or one you have permission for. Its pace becomes the pace of the narration. */
  reference: string;
  /** Exactly what is said in `reference`. */
  transcript: string;
  /** Another number gives another take of every sentence. Default 1. */
  seed?: number;
  /** Seconds of silence after each text. Default 0.35. */
  pause?: number;
}
export interface SayOptions extends Pick<VoiceOptions, "seed" | "pause"> {
  /** Short name for messages and files. Default: the first words. */
  name?: string;
}
export interface Voice {
  /** A sentence or a short paragraph as a sound clip. Long texts get faster and faster, so split them. */
  say(text: string, options?: SayOptions): SoundClip;
}

/** What Python gets for each text. */
interface Line { text: string; reference: string; transcript: string; seed: number; pause: number }
interface Said { line: number; words: Word[]; warning?: string }

const SCRIPT = fileURLToPath(new URL("../python/meltor_voice.py", import.meta.url));
const { version: VERSION } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const LONGEST = 60, WORDS_A_MINUTE = 185;

export function voice({ reference, transcript, seed = 1, pause = 0.35 }: VoiceOptions): Voice {
  if (typeof reference !== "string") throw new MeltorError("voice() needs a reference: the path of an audio file");
  if (typeof transcript !== "string" || !transcript.trim()) throw new MeltorError(`voice() needs the transcript of ${reference}: exactly what is said in it`);
  return {
    say(text, own = {}) {
      const said = typeof text === "string" ? text.trim().replace(/\s+/g, " ") : "", words = said.split(" ");
      if (!/[\p{L}\p{N}]/u.test(said)) throw new MeltorError("say() needs a text");
      if (words.length > LONGEST) throw new MeltorError(`say("${words.slice(0, 5).join(" ")} ..."): ${words.length} words. The voice speeds up in long texts, so split it: ${LONGEST} words at most`);
      const line: Line = { text: said, reference, transcript: transcript.trim(), seed: own.seed ?? seed, pause: own.pause ?? pause };
      return {
        kind: "sound", name: own.name ?? (words.slice(0, 4).join("-").toLowerCase().replace(/[^\p{L}\p{N}-]+/gu, "") || "voice"),
        plugin: `meltor-plugin-voice ${VERSION}`, recipe: "meltor-plugin-voice 0.1.0", file: basename(reference), options: line, gpu: true, maker,
        inputs: (ctx) => [ctx.resolve(reference)],
        estimate: guess(words, line.pause),
      };
    },
  };
}

/** By the number of letters: good enough to check a timeline before anything is said. */
function guess(words: readonly string[], pause: number): { duration: number; words: Word[] } {
  const length = (words.length / WORDS_A_MINUTE) * 60, letters = words.reduce((n, w) => n + w.length + 1, 0);
  let at = 0;
  return { duration: length + pause, words: words.map((text) => ({ text, start: at, end: at += (length * (text.length + 1)) / letters })) };
}

/** One for all voices, so that the model is loaded once. */
const maker: SoundMaker = {
  async make(parts: readonly SoundPart[], ctx: PlanContext) {
    const { python, models: [model, listener] } = tools.installed(), lines = parts.map((p) => { const line = p.clip.options as Line; return { ...line, reference: ctx.resolve(line.reference), out: p.out }; });
    await runPython(python, SCRIPT, { model, listener, lines }, ctx, { failed: "the voice could not be made", stopped: "stopped. The sentences that were finished are kept" }, async (line) => {
      const said = line as unknown as Said, part = parts[said.line]!;
      await part.done(said.words);
      if (said.warning) ctx.log(`warning: "${part.clip.name}": ${said.warning}`);
    });
  },
};
