#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { MeltorError, stoppable } from "@danielxir96/meltor";
import { type Heard, listener, type Part, part } from "./listen.ts";
import { remove, setup } from "./setup.ts";
import { cards, srt } from "./words.ts";

const HELP = `meltor-plugin-speech: what was said in videos and sound files, and when

  npx meltor-plugin-speech setup              install the speech model: 2.4 GB. Shows the size and asks first
  npx meltor-plugin-speech listen <files>     write their words with times to the standard output
  npx meltor-plugin-speech remove             delete the model

Files:
  take.mov            the whole file
  take.mov#t=12.5,30  only from second 12.5 to second 30; the times stay those of the whole file
  -                   read files from the standard input, one a line, and answer each when it comes

Options of listen:
  --format <name>     json (default): one line for each file. srt: subtitles. text: a line for each sentence
  --out <folder>      write a file for each into this folder instead: take.json, take.srt or take.txt
  --language <code>   the language that is spoken, such as es. Default: the model finds out
  --processor         don't use the graphics card
  --quiet             no messages

  --small             the small model: 0.5 GB, a little less precise. For setup and listen
  --yes               don't ask. For setup and remove
`;

const FORMATS = { json: ".json", srt: ".srt", text: ".txt" } as const;
type Format = keyof typeof FORMATS;
const round = (x: number): number => Math.round(x * 1000) / 1000;

/** What scripts read. New fields can come; `version` changes when one of these changes its meaning or goes. */
const json = (h: Heard, model: string): string =>
  JSON.stringify({ version: 1, file: h.path, from: round(h.from), duration: round(h.duration), model, words: h.words.map((w) => ({ text: w.text, start: round(w.start), end: round(w.end) })) });
const written = (h: Heard, model: string, format: Format): string =>
  format === "json" ? `${json(h, model)}\n` : format === "srt" ? srt(h.words) : cards(h.words, { maxWords: Infinity, maxChars: Infinity, pause: 2, linger: 0 }).map((c) => `${c.words.map((w) => w.text).join(" ")}\n`).join("");

try {
  const { values: v, positionals } = parseArgs({ allowPositionals: true, options: {
    small: { type: "boolean" }, yes: { type: "boolean" }, help: { type: "boolean", short: "h" }, format: { type: "string" }, out: { type: "string" },
    language: { type: "string" }, processor: { type: "boolean" }, quiet: { type: "boolean" },
  } }), [what, ...files] = positionals, model = v.small ? "small" as const : "large" as const;
  const wrong = (only: string, ...names: (keyof typeof v)[]): void => { for (const n of names) if (v[n] !== undefined) throw new MeltorError(`--${n} is only for ${only}`); };
  if (v.help || !what) { console.log(HELP); process.exitCode = v.help ? 0 : 2; }
  else if (what === "setup" || what === "remove") {
    if (files.length) throw new MeltorError(`${files.join(" ")}: ${what} takes no files`);
    wrong("listen", "format", "out", "language", "processor", "quiet");
    if (what === "setup") stoppable();
    await (what === "setup" ? setup({ yes: !!v.yes, model }) : remove({ yes: !!v.yes }));
  } else if (what === "listen") {
    wrong("setup and remove", "yes");
    await hearAll(files, model, v);
  } else throw new MeltorError(`${what}: expected setup, listen or remove`);
} catch (e) {
  const known = e instanceof MeltorError || (e as { code?: string }).code?.startsWith("ERR_PARSE_ARGS");
  console.error(`error: ${known ? (e as Error).message : e instanceof Error ? e.stack : String(e)}`);
  process.exitCode = 1;
}

async function hearAll(files: readonly string[], model: "small" | "large", v: { format?: string | undefined; out?: string | undefined; language?: string | undefined; processor?: boolean | undefined; quiet?: boolean | undefined }): Promise<void> {
  const format = (v.format ?? "json") as Format, stdin = files.length === 1 && files[0] === "-", out = v.out === undefined ? undefined : resolve(v.out);
  if (!Object.hasOwn(FORMATS, format)) throw new MeltorError(`--format ${format}: use ${Object.keys(FORMATS).join(", ")}`);
  if (!files.length) throw new MeltorError("listen to what? Give it files, or - to read their names from the standard input");
  if (!stdin && files.includes("-")) throw new MeltorError("- stands alone: the names of the files come from the standard input");
  if (format !== "json" && !out && (stdin || files.length > 1)) throw new MeltorError(`--format ${format} of several files needs --out <folder>`);
  // The name of what is written for a file. Two that share it would overwrite each other.
  const taken = new Map<string, string>(), target = (text: string, p: Part): string | undefined => {
    if (!out) return undefined;
    const to = join(out, `${basename(p.path, extname(p.path))}${p.from || p.duration ? `.${p.from ?? 0}` : ""}${FORMATS[format]}`), other = taken.get(to);
    if (other !== undefined) throw new MeltorError(`${other} and ${text} would both be written to ${to}`);
    taken.set(to, text);
    return to;
  };
  const read = (text: string): { p: Part; to: string | undefined } => { const p = part(text); return { p, to: target(text, p) }; };
  const ready = stdin ? undefined : files.map((f) => ({ text: f, ...read(f) })); // mistakes in the arguments show before the model is loaded
  const ears = await listener({ model, language: v.language, processor: v.processor, log: v.quiet ? () => {} : console.error });
  const one = async (text: string, get: () => { p: Part; to: string | undefined }): Promise<void> => {
    let path = text;
    try {
      const { p, to } = get();
      path = p.path;
      const result = written(await ears.hear(p), ears.model, format);
      if (to) { await mkdir(out!, { recursive: true }); await writeFile(to, result); }
      else process.stdout.write(result);
    } catch (e) {
      // The others are still heard. A script finds the reason in the place of the words.
      if (!(e instanceof MeltorError)) throw e;
      process.exitCode = 1;
      console.error(`error: ${e.message}`);
      if (format === "json" && !out) process.stdout.write(`${JSON.stringify({ version: 1, file: path, error: e.message })}\n`);
    }
  };
  try {
    if (ready) for (const f of ready) await one(f.text, () => f);
    else for await (const line of createInterface({ input: process.stdin })) if (line.trim()) await one(line, () => read(line));
  } finally { ears.close(); }
}
