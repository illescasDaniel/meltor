/** Narration from text, in a voice cloned from a recording (VoxCPM2: https://github.com/OpenBMB/VoxCPM). */
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { MeltorError, type PlanContext, type SoundClip, type SoundMaker, type SoundPart, start, type Word } from "@danielxir96/meltor";
import { listener } from "meltor-plugin-speech";
import { check, type Checked } from "./check.ts";
import { installed } from "./setup.ts";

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
/** `last`: there is no other take after this one. */
type Said = { line: number; take: string; last: boolean; spoken: number; took: number } | { log: string } | { error: string };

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
    const { python, model, ears: hearing } = installed();
    await mkdir(ctx.cache, { recursive: true });
    const dir = await mkdtemp(join(ctx.cache, "voice-"));
    let ears: Awaited<ReturnType<typeof listener>> | undefined;
    try {
      const job = join(dir, "job.json"), lines = parts.map((p) => { const line = p.clip.options as Line; return { ...line, reference: ctx.resolve(line.reference), out: p.out }; });
      await writeFile(job, JSON.stringify({ model, takes: dir, lines }));
      const p = start(python, [SCRIPT, job], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", HF_HUB_OFFLINE: "1" } });
      let err = "", failed: string | undefined, stopped = false;
      p.stderr!.on("data", (d) => { err = (err + d).slice(-8000); });
      const closed = new Promise<number>((done, fail) => { p.on("close", (c, signal) => { stopped = signal === "SIGTERM" || signal === "SIGINT"; done(c ?? 1); }); p.on("error", fail); });
      closed.catch(() => {});
      p.stdin!.on("error", () => {}); // it ended: the reason comes below
      let best: (Checked & { take: string; spoken: number }) | undefined, takes = 0, took = 0;
      for await (const text of createInterface({ input: p.stdout! })) {
        if (!text.startsWith("{")) continue; // a library's own message
        const said = JSON.parse(text) as Said;
        if ("log" in said) ctx.log(said.log);
        else if ("error" in said) failed = said.error;
        else {
          // The voice has the graphics card, so this listens on the processor.
          ears ??= await listener({ model: hearing, processor: true, ffmpeg: ctx.engine.ffmpeg });
          const part = parts[said.line]!, { text } = lines[said.line]!, count = text.split(" ").length, t = performance.now(), found = check(text, (await ears.hear(said.take)).words);
          takes++;
          took += said.took + (performance.now() - t) / 1000;
          if (!best || found.missed < best.missed) best = { ...found, take: said.take, spoken: said.spoken };
          // One word is mostly a name that the listener doesn't know.
          if (found.missed > Math.max(1, Math.floor(count / 12)) && !said.last) { p.stdin!.write("again\n"); continue; }
          const { take, spoken, words, wrong } = best;
          best = undefined;
          await rename(take, part.out);
          await part.done(words);
          p.stdin!.write("next\n");
          ctx.log(`${spoken.toFixed(1)} s of speech in ${took.toFixed(1)} s, ${Math.round((count / spoken) * 60)} words a minute${takes > 1 ? `, the best of ${takes} takes` : ""}: ${text.slice(0, 50)}`);
          takes = took = 0;
          const differs = wrong.map(([want, got]) => (got && want ? `heard "${got}" for "${want}"` : want ? `did not hear "${want}"` : `heard "${got}" too`));
          if (differs.length) ctx.log(`warning: "${part.clip.name}": ${differs.join("; ")}. Listen to it; another seed gives another take`);
        }
      }
      const code = await closed;
      if (stopped) throw new MeltorError("stopped. The sentences that were finished are kept");
      if (code || failed) throw new MeltorError(failed ?? `the voice could not be made:\n${err.trim().split(/[\n\r]+/).filter((l) => !/\d+%\|/.test(l)).slice(-12).map((l) => `  ${l}`).join("\n")}`);
    } finally { ears?.close(); await rm(dir, { recursive: true, force: true }); }
  },
};
