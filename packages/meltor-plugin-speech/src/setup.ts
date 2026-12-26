/** The speech models: one file each, at a fixed revision, checked by its sha256. */
import { existsSync, statSync } from "node:fs";
import { rm, rmdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { ask, dataDir, download, freeSpace, GB, MeltorError } from "@danielxir96/meltor";

type Log = (line: string) => void;
interface Model { url: string; size: number; sha256: string }

/** Cohere Transcribe 2 (Apache-2.0), as files for transcribe.cpp. The large one also works without a graphics card, ten times as fast as the sound. */
const MODELS = {
  large: { size: 2352361856, sha256: "5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca",
    url: "https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/c5ee570b152bafdede71a08da15a10526d889209/cohere-transcribe-2.0-Q8_0.gguf" },
  small: { size: 527797280, sha256: "2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89",
    url: "https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/e964315c3683c5c767418452ccce0819f455ac11/cohere-transcribe-2.0-nano-Q8_0.gguf" },
} as const satisfies Record<string, Model>;
export type ModelName = keyof typeof MODELS;

const folder = (): string => join(dataDir(), "speech");
const fileOf = (name: ModelName): string => join(folder(), basename(MODELS[name].url));

/** The file of a model; an error that says what to do if it isn't there. `command`: what to run, for a plugin with a setup of its own. */
export function installed(name: ModelName, command = "meltor-plugin-speech"): string {
  if (!(name in MODELS)) throw new MeltorError(`speech model "${name}": use ${Object.keys(MODELS).join(" or ")}`);
  const file = fileOf(name);
  if (!existsSync(file)) throw new MeltorError(`the speech model is not installed. Run: npx ${command} setup${name === "large" ? "" : ` --${name}`} (it shows the size and asks before it downloads)`);
  return file;
}

/** Bytes of a model, and how many of them are still to download: for a plugin that asks for everything in one question. */
export function downloadSize(name: ModelName): { size: number; left: number } {
  const { size } = MODELS[name], file = fileOf(name);
  return { size, left: existsSync(file) ? 0 : size - (statSync(`${file}.part`, { throwIfNoEntry: false })?.size ?? 0) };
}

export interface SetupOptions {
  model?: ModelName;
  /** Don't ask. */
  yes?: boolean;
  log?: Log;
  /** The command to name in messages, for a plugin with a setup of its own. */
  command?: string;
}

/** Downloads a model after a question. After an interruption it goes on where it was. */
export async function setup({ model = "large", yes = false, log = console.log, command = "meltor-plugin-speech" }: SetupOptions = {}): Promise<void> {
  const { url } = MODELS[model], file = fileOf(model), { size, left } = downloadSize(model);
  if (existsSync(file)) return log(`the ${model} speech model is already in ${file}`);
  const free = await freeSpace(folder());
  log(`Cohere Transcribe 2, ${model}, the model that listens (Apache-2.0): ${GB(size)} to download from ${new URL(url).host}, and as much on disk in ${folder()}${left < size ? `, ${GB(left)} of it still to download` : ""}; ${GB(free)} are free.`);
  log(`Your recordings stay on this computer. Remove it with: npx ${command} remove`);
  if (free < left + 1e9) throw new MeltorError(`not enough space: ${GB(left + 1e9)} have to be free (1 GB to spare)`);
  if (!await ask("Download it?", yes, log)) return;
  await download(url, file, MODELS[model], log);
  log("the speech model is ready");
}

export async function remove({ yes = false, log = console.log }: Pick<SetupOptions, "yes" | "log"> = {}): Promise<void> {
  const files = (Object.keys(MODELS) as ModelName[]).flatMap((m) => [fileOf(m), `${fileOf(m)}.part`]).filter((f) => existsSync(f));
  if (!files.length) return log(`nothing to remove: there is no speech model in ${folder()}`);
  const sizes = await Promise.all(files.map(async (f) => (await stat(f)).size));
  if (!await ask(`Delete ${files.join(" and ")} (${GB(sizes.reduce((a, b) => a + b, 0))})? The words that were heard stay in your projects.`, yes, log)) return;
  for (const f of files) { await rm(f); log(`deleted ${f}`); }
  await rmdir(folder()).catch(() => {}); // only if nothing else is in it
}
