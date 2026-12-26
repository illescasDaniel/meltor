/** What the voice needs besides Node: a Python of its own with fixed packages, and two models at fixed revisions. Every file is checked by its sha256. */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readdir, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { dataDir, MeltorError, must, start } from "@danielxir96/meltor";

type Log = (line: string) => void;
interface File_ { name: string; size: number; sha256: string }
interface Model { folder: string; repo: string; revision: string; what: string; files: readonly File_[] }

const UV: File_ & { version: string; url: string } = {
  version: "0.14.0", name: "uv.tar.gz", size: 17300110, sha256: "5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9",
  url: "https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-gnu.tar.gz",
};
const PYTHON = "3.12.13", REQUIREMENTS = fileURLToPath(new URL("../python/requirements.txt", import.meta.url));
/** Of the environment: Python itself and 88 packages, most of it PyTorch and CUDA. */
const ENV = { download: 4_375_000_000, disk: 7_500_000_000 };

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
export const LISTENER: Model = {
  folder: "whisper-small", repo: "Systran/faster-whisper-small", revision: "536b0662742c02347bc0e980a01041f333bce120", what: "Whisper small, which checks what was said (MIT)", files: [
    { name: "config.json", size: 2370, sha256: "b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828" },
    { name: "tokenizer.json", size: 2203239, sha256: "fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab" },
    { name: "vocabulary.txt", size: 459861, sha256: "34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913" },
    { name: "model.bin", size: 483546902, sha256: "3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671" },
  ],
};
const MODELS = [SPEAKER, LISTENER];

export const home = (): string => join(dataDir(), "voice");
const own = (m: Model): string => join(home(), "models", `${m.folder}-${m.revision.slice(0, 8)}`);
const python = (): string => join(home(), "env/bin/python");
const mark = (): string => join(home(), "env/meltor-plugin-voice.txt");
/** Another Python or other packages in a new version of the plugin give another one, and the environment is made again. */
const wanted = (): string => createHash("sha256").update(PYTHON).update(readFileSync(REQUIREMENTS)).digest("hex");
const whole = (dir: string, m: Model): boolean => m.files.every((f) => statSync(join(dir, f.name), { throwIfNoEntry: false })?.size === f.size);

/** A model's folder: ours, or Hugging Face's own cache if this revision is there already. */
function find(m: Model): string | undefined {
  const { HF_HOME, HF_HUB_CACHE, XDG_CACHE_HOME } = process.env, hub = HF_HUB_CACHE || join(HF_HOME || join(XDG_CACHE_HOME || join(homedir(), ".cache"), "huggingface"), "hub");
  return [own(m), join(hub, `models--${m.repo.replace("/", "--")}`, "snapshots", m.revision)].find((d) => whole(d, m));
}
function environment(): string | undefined {
  try { return readFileSync(mark(), "utf8") === wanted() && existsSync(python()) ? python() : undefined; } catch { return undefined; }
}

/** What a sentence is made with. MELTOR_VOICE_PYTHON is another Python that has the packages. */
export function installed(): { python: string; model: string; listener: string } {
  const chosen = process.env["MELTOR_VOICE_PYTHON"], [model, listener] = MODELS.map(find), run = chosen || environment();
  if (chosen && !existsSync(chosen)) throw new MeltorError(`MELTOR_VOICE_PYTHON: ${chosen} does not exist`);
  if (!run || !model || !listener) throw new MeltorError("the voice is not installed, or only in part. Run: npx meltor-plugin-voice setup (it shows the sizes and asks before it downloads)");
  return { python: run, model, listener };
}

const GB = (n: number): string => `${(n / 1e9).toFixed(1)} GB`;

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

/** Installs what is missing. After an interruption it goes on where it was. */
export async function setup({ yes = false, log = console.log }: { yes?: boolean; log?: Log } = {}): Promise<void> {
  const dir = home(), models = MODELS.filter((m) => !find(m)), env = !environment();
  for (const m of MODELS) { const at = find(m); if (at) log(`${m.what}: already in ${at}`); }
  if (!env) log(`Python with PyTorch: already in ${dirname(dirname(python()))}`);
  if (env || models.length) {
    const size = (m: Model) => m.files.reduce((n, f) => n + f.size, 0), left = (m: Model) => m.files.reduce((n, f) => n + f.size - got(join(own(m), f.name)), 0), rest = models.reduce((n, m) => n + left(m), 0);
    let disk = dir;
    while (!existsSync(disk)) disk = dirname(disk); // nothing is made before the answer
    const { bavail, bsize } = await statfs(disk), free = bavail * bsize, need = rest + (env ? ENV.disk : 0);
    log(`To install in ${dir}:`);
    if (env) log(`  Python ${PYTHON} with PyTorch: ${GB(ENV.download)} to download, ${GB(ENV.disk)} on disk`);
    for (const m of models) log(`  ${m.what}: ${GB(size(m))}${left(m) < size(m) ? `, ${GB(left(m))} of it still to download` : ""}`);
    log(`In all ${GB(rest + (env ? ENV.download : 0))} to download and ${GB(need)} on disk; ${GB(free)} are free. Remove it with: npx meltor-plugin-voice remove`);
    log("Clone only your own voice, or one you have permission for, and say that the speech is made by AI. The model's authors forbid impersonation, fraud and disinformation.");
    if (free < need + 1e9) throw new MeltorError(`not enough space: ${GB(need + 1e9)} have to be free (1 GB to spare). Free some, or set MELTOR_HOME to a folder on another disk, always, and run npx meltor setup there too`);
    if (!await ask("Download and install it?", yes, log)) return;
    if (env) await makeEnvironment(log);
    for (const m of models) for (const f of m.files) await download(`https://huggingface.co/${m.repo}/resolve/${m.revision}/${f.name}`, join(own(m), f.name), f, log);
  }
  // Models of an earlier version of the plugin.
  const keep = new Set(MODELS.map((m) => basename(own(m))));
  for (const old of await readdir(join(dir, "models")).catch(() => [] as string[])) if (!keep.has(old)) await rm(join(dir, "models", old), { recursive: true });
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
  for (const m of MODELS) { const at = find(m); if (at) log(`not deleted, because other programs may use it: ${at}`); }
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
  await must("trying the packages", python(), ["-c", "import torch, voxcpm, faster_whisper"]);
  await writeFile(mark(), wanted());
  await rm(tmp, { recursive: true, force: true });
  await rm(cache, { recursive: true, force: true }); // the environment has its own links to the files
}

/** Bytes of a file that are there: all of it, or a part. */
const got = (to: string): number => (statSync(to, { throwIfNoEntry: false }) ?? statSync(`${to}.part`, { throwIfNoEntry: false }))?.size ?? 0;

/** Goes on with what is in `to`.part. The file gets its name when its sha256 is right. */
export async function download(url: string, to: string, { size, sha256 }: Pick<File_, "size" | "sha256">, log: Log, wait = 3000): Promise<void> {
  if ((await stat(to).catch(() => undefined))?.size === size) return;
  await mkdir(dirname(to), { recursive: true });
  const part = `${to}.part`, big = size > 5e7;
  for (let failures = 0; ;) {
    const hash = createHash("sha256");
    let at = (await stat(part).catch(() => undefined))?.size ?? 0;
    if (at > size) { await rm(part); at = 0; }
    if (at) for await (const chunk of createReadStream(part)) hash.update(chunk as Buffer);
    const before = at;
    let shown = Math.floor((at / size) * 10);
    if (big) log(`${basename(to)}: ${at ? `${GB(at)} of ` : ""}${GB(size)}${at ? " are there, going on" : ""}`);
    try {
      if (at < size) {
        const r = await fetch(url, { headers: { "User-Agent": "meltor", ...(at ? { Range: `bytes=${at}-` } : {}) } });
        if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
        if (at && r.status !== 206) { await r.body.cancel(); await rm(part); throw new Error("the server can't go on in the middle of a file"); }
        const count = new Transform({ transform(chunk: Buffer, _, next) {
          hash.update(chunk);
          at += chunk.length;
          if (big && Math.floor((at / size) * 10) > shown) log(`  ${(shown = Math.floor((at / size) * 10)) * 10} %`);
          next(null, chunk);
        } });
        await pipeline(Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0]), count, createWriteStream(part, { flags: at ? "a" : "w" }));
        if (at < size) throw new Error("the connection was closed early");
      }
    } catch (e) {
      if (at > before) failures = 0; // it moves on, so a bad connection only takes longer
      if (++failures === 4) throw new MeltorError(`could not download ${url}: ${e instanceof Error ? e.message : String(e)}. What is there is kept: run the setup again to go on`);
      await new Promise((done) => setTimeout(done, wait * failures));
      continue;
    }
    const found = hash.digest("hex");
    if (at !== size || found !== sha256) { await rm(part); throw new MeltorError(`${url}: the file is not the expected one (sha256 ${found}, expected ${sha256}), so it was deleted`); }
    await rename(part, to);
    return;
  }
}
