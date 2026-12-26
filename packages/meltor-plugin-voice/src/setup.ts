/** What the voice needs besides Node: a Python of its own with fixed packages, its model at a fixed revision, and the ears of meltor-plugin-speech. Every file is checked by its sha256. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ask, dataDir, download, freeSpace, GB, MeltorError, must, start } from "@danielxir96/meltor";
import { downloadSize, installed as heard, type ModelName, setup as setupSpeech } from "meltor-plugin-speech";

type Log = (line: string) => void;
interface File_ { name: string; size: number; sha256: string }
interface Model { folder: string; repo: string; revision: string; what: string; files: readonly File_[] }

const UV: File_ & { version: string; url: string } = {
  version: "0.14.0", name: "uv.tar.gz", size: 17300110, sha256: "5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9",
  url: "https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-gnu.tar.gz",
};
const PYTHON = "3.12.13", REQUIREMENTS = fileURLToPath(new URL("../python/requirements.txt", import.meta.url));
/** Of the environment: Python itself and 82 packages, most of it PyTorch and CUDA. */
const ENV = { download: 4_285_000_000, disk: 7_225_000_000 };

export const SPEAKER: Model = {
  folder: "voxcpm2", repo: "openbmb/VoxCPM2", revision: "7936080b41163874f38610f46f438e2c0757f9fd", what: "VoxCPM2, the model that speaks (Apache-2.0)", files: [
    { name: "config.json", size: 4336, sha256: "405f0dcd92f7feba6011ed4eac5c8d4f74cba9712f07fd5cfa3063bbdd95402c" },
    { name: "special_tokens_map.json", size: 1632, sha256: "068594063e37662c02b21acf42ebb334ef6a74fb810e68a2368f88f08351de76" },
    { name: "tokenizer_config.json", size: 5059, sha256: "e78a3ebb48a0b9437efd1823b6b726c823da89e49dd8bcc90c02419d9baa772b" },
    { name: "tokenizer.json", size: 3676772, sha256: "f8984687e4a92a3503d521396d454b7d68e9fdaab2a0288eb3536c7c1aa4bc20" },
    { name: "audiovae.pth", size: 376951122, sha256: "94b5d51e107e0507d4acc976cfdadb64edd6fd06d1f751dadbf2fd1594274bf1" },
    { name: "model.safetensors", size: 4580080592, sha256: "f7f964cfa9da23653baec6e6f7750719977ad944ed9f95fe52fe3a620506891d" },
  ],
};

export const home = (): string => join(dataDir(), "voice");
const own = (m: Model): string => join(home(), "models", `${m.folder}-${m.revision.slice(0, 8)}`);
const python = (): string => join(home(), "env/bin/python");
const mark = (): string => join(home(), "env/meltor-plugin-voice.txt");
/** Another Python or other packages in a new version of the plugin give another one, and the environment is made again. */
const wanted = (): string => createHash("sha256").update(PYTHON).update(readFileSync(REQUIREMENTS)).digest("hex");
/** An environment from before the first release has all of these packages, and Whisper with its own. */
const BEFORE = "019aeaa1b337fe0808620e16694a05ad1f82f720e5f2630d337bf242940f3711";
const whole = (dir: string, m: Model): boolean => m.files.every((f) => statSync(join(dir, f.name), { throwIfNoEntry: false })?.size === f.size);

/** A model's folder: ours, or Hugging Face's own cache if this revision is there already. */
function find(m: Model): string | undefined {
  const { HF_HOME, HF_HUB_CACHE, XDG_CACHE_HOME } = process.env, hub = HF_HUB_CACHE || join(HF_HOME || join(XDG_CACHE_HOME || join(homedir(), ".cache"), "huggingface"), "hub");
  return [own(m), join(hub, `models--${m.repo.replace("/", "--")}`, "snapshots", m.revision)].find((d) => whole(d, m));
}
function environment(): string | undefined {
  try { return [wanted(), BEFORE].includes(readFileSync(mark(), "utf8")) && existsSync(python()) ? python() : undefined; } catch { return undefined; }
}

/** What checks the sentences: the large model if it is there, for the captions, else the small one. */
function ears(): ModelName | undefined {
  return (["large", "small"] as const).find((m) => { try { return heard(m); } catch { return false; } });
}

/** What a sentence is made with. MELTOR_VOICE_PYTHON is another Python that has the packages. */
export function installed(): { python: string; model: string; ears: ModelName } {
  const chosen = process.env["MELTOR_VOICE_PYTHON"], model = find(SPEAKER), hearing = ears(), run = chosen || environment();
  if (chosen && !existsSync(chosen)) throw new MeltorError(`MELTOR_VOICE_PYTHON: ${chosen} does not exist`);
  if (!run || !model || !hearing) throw new MeltorError("the voice is not installed, or only in part. Run: npx meltor-plugin-voice setup (it shows the sizes and asks before it downloads)");
  return { python: run, model, ears: hearing };
}

/** Installs what is missing. After an interruption it goes on where it was. */
export async function setup({ yes = false, log = console.log }: { yes?: boolean; log?: Log } = {}): Promise<void> {
  const dir = home(), at = find(SPEAKER), hearing = ears(), env = !environment();
  if (at) log(`${SPEAKER.what}: already in ${at}`);
  if (hearing) log(`Cohere Transcribe 2, ${hearing}, which checks what was said: already installed`);
  if (!env) log(`Python with PyTorch: already in ${dirname(dirname(python()))}`);
  if (env || !at || !hearing) {
    const size = SPEAKER.files.reduce((n, f) => n + f.size, 0), left = SPEAKER.files.reduce((n, f) => n + f.size - got(join(own(SPEAKER), f.name)), 0), small = downloadSize("small");
    const rest = (at ? 0 : left) + (hearing ? 0 : small.left), part = (all: number, still: number): string => `${GB(all)}${still < all ? `, ${GB(still)} of it still to download` : ""}`;
    const free = await freeSpace(dir), need = rest + (env ? ENV.disk : 0);
    log(`To install in ${dataDir()}:`);
    if (env) log(`  Python ${PYTHON} with PyTorch: ${GB(ENV.download)} to download, ${GB(ENV.disk)} on disk`);
    if (!at) log(`  ${SPEAKER.what}: ${part(size, left)}`);
    if (!hearing) log(`  Cohere Transcribe 2, small, which checks what was said (Apache-2.0): ${part(small.size, small.left)}`);
    log(`In all ${GB(rest + (env ? ENV.download : 0))} to download and ${GB(need)} on disk; ${GB(free)} are free. Remove it with: npx meltor-plugin-voice remove`);
    log("Clone only your own voice, or one you have permission for, and say that the speech is made by AI. The model's authors forbid impersonation, fraud and disinformation.");
    if (free < need + 1e9) throw new MeltorError(`not enough space: ${GB(need + 1e9)} have to be free (1 GB to spare). Free some, or set MELTOR_HOME to a folder on another disk, always, and run npx meltor setup there too`);
    if (!await ask("Download and install it?", yes, log)) return;
    if (env) await makeEnvironment(log);
    if (!at) for (const f of SPEAKER.files) await download(`https://huggingface.co/${SPEAKER.repo}/resolve/${SPEAKER.revision}/${f.name}`, join(own(SPEAKER), f.name), f, log);
    if (!hearing) await setupSpeech({ model: "small", yes: true, log });
  }
  // Models of an earlier version of the plugin.
  const keep = basename(own(SPEAKER));
  for (const old of await readdir(join(dir, "models")).catch(() => [] as string[])) if (old !== keep) await rm(join(dir, "models", old), { recursive: true });
  installed();
  log("the voice is ready");
}

export async function remove({ yes = false, log = console.log }: { yes?: boolean; log?: Log } = {}): Promise<void> {
  const dir = home();
  if (!existsSync(dir)) return log(`nothing to remove: ${dir} does not exist`);
  const { stdout } = await must("measuring the folder", "du", ["-sB1", dir]);
  if (!await ask(`Delete ${dir} (${GB(parseInt(stdout.toString()))})? Finished sentences stay in the work folders of your videos.`, yes, log)) return;
  await rm(dir, { recursive: true });
  log(`deleted ${dir}`);
  const at = find(SPEAKER);
  if (at) log(`not deleted, because other programs may use it: ${at}`);
  if (ears()) log("the model that checks what was said is also for captions. To delete it: npx meltor-plugin-speech remove");
}

/** What uv had begun to unpack when it was stopped. It starts such a package again and never deletes the old part. */
export async function dropLeftovers(cache: string): Promise<void> {
  for (const f of await readdir(cache).catch(() => [] as string[])) if (f.startsWith(".tmp")) await rm(join(cache, f), { recursive: true, force: true });
}

let child: ReturnType<typeof start> | undefined;
/** For when the setup is stopped by a signal that only it gets: uv would go on alone. */
export const stop = (): void => { child?.kill(); };

async function makeEnvironment(log: Log): Promise<void> {
  const dir = home(), tools = join(dir, `uv-${UV.version}`), uv = join(tools, "uv"), packed = join(dir, UV.name), cache = join(dir, "cache"), tmp = join(dir, "tmp");
  if (!existsSync(uv)) {
    await download(UV.url, packed, UV, log);
    await rm(`${tools}.part`, { recursive: true, force: true });
    await mkdir(`${tools}.part`);
    await must("unpacking uv", "tar", ["-xzf", packed, "-C", `${tools}.part`, "--strip-components=1"]);
    await rename(`${tools}.part`, tools);
    await rm(packed);
  }
  await dropLeftovers(cache);
  await mkdir(tmp, { recursive: true }); // on many systems /tmp is in RAM, too small for PyTorch
  const run = async (what: string, args: readonly string[]) => {
    const p = child = start(uv, args, { stdio: ["ignore", "inherit", "inherit"], env: { UV_CACHE_DIR: cache, ...process.env, UV_PYTHON_INSTALL_DIR: join(dir, "python"), UV_NO_CONFIG: "1", TMPDIR: tmp } });
    const code = await new Promise<number>((done, fail) => { p.on("close", (c) => done(c ?? 1)); p.on("error", fail); });
    if (code) throw new MeltorError(`${what} failed. What was downloaded is kept: run the setup again to go on`);
  };
  log(`Python ${PYTHON} and its packages: PyTorch and CUDA are large, so this takes a while`);
  await run("installing Python", ["venv", "--quiet", "--clear", "--no-project", "--managed-python", "--python", PYTHON, join(dir, "env")]);
  await run("installing the packages", ["pip", "install", "--python", python(), "--no-deps", "--require-hashes", "--only-binary", ":all:", "-r", REQUIREMENTS]);
  await must("trying the packages", python(), ["-c", "import torch, voxcpm"]);
  await writeFile(mark(), wanted());
  await rm(tmp, { recursive: true, force: true });
  await rm(cache, { recursive: true, force: true }); // the environment has its own links to the files
}

/** Bytes of a file that are there: all of it, or a part. */
const got = (to: string): number => (statSync(to, { throwIfNoEntry: false }) ?? statSync(`${to}.part`, { throwIfNoEntry: false }))?.size ?? 0;
