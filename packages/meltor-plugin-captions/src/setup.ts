/** The speech models: one file each, at a fixed revision, checked by its sha256. */
import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm, stat, statfs } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { dataDir, MeltorError } from "@danielxir96/meltor";

type Log = (line: string) => void;
interface Model { url: string; bytes: number; sha256: string }

/** Cohere Transcribe 2 (Apache-2.0), as files for transcribe.cpp. The large one also works without a graphics card, ten times as fast as the sound. */
const MODELS = {
  large: { bytes: 2352361856, sha256: "5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca",
    url: "https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/c5ee570b152bafdede71a08da15a10526d889209/cohere-transcribe-2.0-Q8_0.gguf" },
  small: { bytes: 527797280, sha256: "2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89",
    url: "https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/e964315c3683c5c767418452ccce0819f455ac11/cohere-transcribe-2.0-nano-Q8_0.gguf" },
} as const satisfies Record<string, Model>;
export type ModelName = keyof typeof MODELS;

const folder = (): string => join(dataDir(), "speech");
const fileOf = (name: ModelName): string => join(folder(), basename(MODELS[name].url));
const GB = (n: number): string => `${(n / 1e9).toFixed(1)} GB`;

/** The file of a model; an error that says what to do if it isn't there. */
export function installed(name: ModelName): string {
  if (!(name in MODELS)) throw new MeltorError(`speech model "${name}": use ${Object.keys(MODELS).join(" or ")}`);
  const file = fileOf(name);
  if (!existsSync(file)) throw new MeltorError(`the speech model is not installed. Run: npx meltor-plugin-captions setup${name === "large" ? "" : ` --${name}`} (it shows the size and asks before it downloads)`);
  return file;
}

async function ask(question: string, yes: boolean, log: Log): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY) throw new MeltorError("nobody can answer here. If the owner of this computer agrees, run it again with --yes");
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const agreed = /^y(es)?$/i.test((await lines.question(`${question} [y/N] `)).trim());
    if (!agreed) log("nothing was changed");
    return agreed;
  } finally { lines.close(); }
}

export interface SetupOptions { model?: ModelName; yes?: boolean; log?: Log }

export async function setup({ model = "large", yes = false, log = console.log }: SetupOptions = {}): Promise<void> {
  const { url, bytes } = MODELS[model], file = fileOf(model);
  if (existsSync(file)) return log(`the ${model} speech model is already in ${file}`);
  await mkdir(folder(), { recursive: true });
  const { bavail, bsize } = await statfs(folder()), free = bavail * bsize;
  log(`Cohere Transcribe 2, ${model}, the model that listens (Apache-2.0): ${GB(bytes)} to download from ${new URL(url).host}, and as much on disk in ${folder()}; ${GB(free)} are free.`);
  log("Your recordings stay on this computer. Remove it with: npx meltor-plugin-captions remove");
  if (free < bytes + 1e9) throw new MeltorError(`not enough space: ${GB(bytes + 1e9)} have to be free (1 GB to spare)`);
  if (!await ask("Download it?", yes, log)) return;
  await download(MODELS[model], file, log);
  log("the captions are ready");
}

export async function remove({ yes = false, log = console.log }: Omit<SetupOptions, "model"> = {}): Promise<void> {
  const files = (Object.keys(MODELS) as ModelName[]).map(fileOf).filter((f) => existsSync(f));
  if (!files.length) return log(`nothing to remove: there is no speech model in ${folder()}`);
  const sizes = await Promise.all(files.map(async (f) => (await stat(f)).size));
  if (!await ask(`Delete ${files.join(" and ")} (${GB(sizes.reduce((a, b) => a + b, 0))})? The words that were heard stay in your projects.`, yes, log)) return;
  for (const f of files) { await rm(f); log(`deleted ${f}`); }
}

/** The file gets its name when its sha256 is right. */
export async function download({ url, bytes, sha256 }: Model, file: string, log: Log): Promise<void> {
  const part = `${file}.${process.pid}.part`;
  try {
    const r = await fetch(url, { headers: { "User-Agent": "meltor" } }).catch((e: unknown) => { throw new MeltorError(`could not download ${url}: ${e instanceof Error ? e.message : String(e)}`); });
    if (!r.ok || !r.body) throw new MeltorError(`could not download ${url}: HTTP ${r.status}`);
    const hash = createHash("sha256");
    let got = 0, shown = 0;
    await pipeline(Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0]), new Transform({
      transform(chunk: Buffer, _, next) { hash.update(chunk); got += chunk.length; if (got / bytes >= shown + 0.1) { shown = Math.floor((got / bytes) * 10) / 10; log(`  ${Math.round(shown * 100)} %`); } next(null, chunk); },
    }), createWriteStream(part));
    if (hash.digest("hex") !== sha256) throw new MeltorError(`${url}: the file is not the expected one. Nothing was installed`);
    await rename(part, file);
  } finally { await rm(part, { force: true }); }
}
