/**
 * For plugins whose work is done by a model in Python: a Python of their own with fixed packages, and models at fixed revisions,
 * installed on request. Every file is checked by its sha256. Packages that two plugins use are downloaded and stored once.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import type { PlanContext } from "./clip.ts";
import { ask, download, freeSpace, GB, stoppable } from "./download.ts";
import { dataDir } from "./engine.ts";
import { MeltorError } from "./errors.ts";
import { must, start, stopAll } from "./process.ts";

type Log = (line: string) => void;
export interface Download { name: string; size: number; sha256: string; /** Default: the file `name` of the model's `repo`. */ url?: string }
export interface Model {
  /** Its folder's name. */
  folder: string;
  /** For messages, with its licence. */
  what: string;
  /** On Hugging Face. Files that are in its cache already are used from there. */
  repo?: string;
  /** Another one gives another folder. */
  revision: string;
  files: readonly Download[];
  /** A file that is made here from a download, which is deleted afterwards. */
  made?: { name: string; size: number; from: Download; make(python: string, from: string, to: string): Promise<void> };
}
export interface PythonOptions {
  /** The plugin's command, e.g. "meltor-plugin-voice". */
  command: string;
  /** What messages call it, e.g. "the voice". */
  what: string;
  /** Its folder in Meltor's own. */
  folder: string;
  /** Version of Python. */
  python: string;
  /** File with every package as `name==version --hash=sha256:... # bytes`. */
  requirements: string;
  /** Bytes of the environment on the disk. */
  disk: number;
  /** Python code that fails if the packages don't work. */
  test: string;
  models: readonly Model[];
  /** Something that another plugin installs, asked for in the same question. */
  also?: { what: string; there(): boolean; size(): { size: number; left: number }; setup(log: Log): Promise<void>; /** Shown when the rest is deleted. */ stays: string };
  /** Environments that were made without this file: they stay valid when the file `mark` in them has one of these texts. */
  before?: { mark: string; texts: readonly string[] };
  /** Shown before the question. */
  notice: string;
  /** Shown when everything is deleted, e.g. "Finished sentences stay in the work folders of your videos." */
  stays: string;
  /** Environment variable with another Python that has the packages. */
  variable: string;
}

const UV: Download & { version: string } = {
  version: "0.14.0", name: "uv.tar.gz", size: 17300110, sha256: "5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9",
  url: "https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-gnu.tar.gz",
};
/** uv and Python themselves. */
const TOOLS = 52_000_000;
const MARK = "meltor-packages.txt";

const lines = (requirements: string): string[] => requirements.split("\n").filter((l) => l.includes("=="));
const bytes = (line: string): number => Number(/# (\d+)$/.exec(line)?.[1] ?? 0);
const sum = (ns: readonly number[]): number => ns.reduce((a, b) => a + b, 0);

export interface SetupOptions { yes?: boolean; log?: Log }

export class PythonSetup {
  readonly #o: PythonOptions;
  constructor(options: PythonOptions) { this.#o = options; }

  get models(): readonly Model[] { return this.#o.models; }
  get home(): string { return join(dataDir(), this.#o.folder); }
  get #python(): string { return join(this.home, "env/bin/python"); }
  /** uv, Python and the packages, for all plugins. */
  get #shared(): string { return join(dataDir(), "python"); }
  /** What the environment was made from: with other packages in a new version of the plugin it is made again. */
  get #wanted(): string { return `Python ${this.#o.python}\n${readFileSync(this.#o.requirements, "utf8")}`; }
  #own(m: Model): string { return join(this.home, "models", `${m.folder}-${m.revision.slice(0, 8)}`); }

  /** A model's folder: ours, or Hugging Face's own cache if this revision is there already. */
  #find(m: Model): string | undefined {
    const { HF_HOME, HF_HUB_CACHE, XDG_CACHE_HOME } = process.env, hub = HF_HUB_CACHE || join(HF_HOME || join(XDG_CACHE_HOME || join(homedir(), ".cache"), "huggingface"), "hub");
    const whole = (dir: string) => [...m.files, ...(m.made ? [m.made] : [])].every((f) => statSync(join(dir, f.name), { throwIfNoEntry: false })?.size === f.size);
    return [this.#own(m), ...(m.repo ? [join(hub, `models--${m.repo.replace("/", "--")}`, "snapshots", m.revision)] : [])].find(whole);
  }
  #environment(): string | undefined {
    const has = (file: string, texts: readonly string[]) => { try { return texts.includes(readFileSync(join(this.home, "env", file), "utf8")); } catch { return false; } }, { before } = this.#o;
    return existsSync(this.#python) && (has(MARK, [this.#wanted]) || (before && has(before.mark, before.texts))) ? this.#python : undefined;
  }

  /** What a clip is made with: Python, and the folder of each model, in their order. */
  installed(): { python: string; models: string[] } {
    const { variable, what, command } = this.#o, chosen = process.env[variable], models = this.#o.models.map((m) => this.#find(m)), python = chosen || this.#environment();
    if (chosen && !existsSync(chosen)) throw new MeltorError(`${variable}: ${chosen} does not exist`);
    if (!python || models.some((m) => !m) || this.#o.also?.there() === false) throw new MeltorError(`${what} is not installed, or only in part. Run: npx ${command} setup (it shows the sizes and asks before it downloads)`);
    return { python, models: models as string[] };
  }

  /** Installs what is missing. After an interruption it goes on where it was. */
  async setup({ yes = false, log = console.log }: SetupOptions = {}): Promise<void> {
    const { command, python: version, disk, also } = this.#o, more = also && !also.there() ? also.size() : undefined, dir = this.home, models = this.#o.models.filter((m) => !this.#find(m)), chosen = process.env[this.#o.variable], env = !chosen && !this.#environment();
    for (const m of this.#o.models) { const at = this.#find(m); if (at) log(`${m.what}: already in ${at}`); }
    if (also && !more) log(`${also.what}: already installed`);
    if (!env) log(`Python with PyTorch: already in ${chosen || join(dir, "env")}`);
    if (env || models.length || more) {
      const all = (m: Model) => [...m.files, ...(m.made ? [m.made.from] : [])], size = (m: Model) => sum(all(m).map((f) => f.size)), left = (m: Model) => sum(all(m).map((f) => f.size - got(join(this.#own(m), f.name))));
      const others = await this.#others(), wanted = lines(this.#wanted), missing = wanted.filter((l) => !others.has(l)), part = sum(missing.map(bytes)) / (sum(wanted.map(bytes)) || 1);
      const packages = env ? { download: sum(missing.map(bytes)) + (others.size ? 0 : TOOLS), disk: disk * part } : { download: 0, disk: 0 };
      const free = await freeSpace(dir), need = sum(models.map((m) => left(m) + (m.made?.size ?? 0))) + packages.disk + (more?.left ?? 0), spare = sum(models.map((m) => m.made?.from.size ?? 0));
      log(`To install in ${dataDir()}:`);
      if (env) log(`  Python ${version} with PyTorch: ${GB(packages.download)} to download, ${GB(packages.disk)} on disk${part < 0.9 ? " (another plugin has the rest)" : ""}`);
      for (const m of models) log(`  ${m.what}: ${GB(size(m))}${m.made ? ` to download, ${GB(size(m) - m.made.from.size + m.made.size)} on disk` : ""}${left(m) < size(m) ? `, ${GB(left(m))} of it still to download` : ""}`);
      if (more) log(`  ${also!.what}: ${GB(more.size)}${more.left < more.size ? `, ${GB(more.left)} of it still to download` : ""}`);
      log(`In all ${GB(sum(models.map(left)) + packages.download + (more?.left ?? 0))} to download and ${GB(need - spare)} on disk${spare ? ` (${GB(need)} for a while)` : ""}; ${GB(free)} are free. Remove it with: npx ${command} remove`);
      log(this.#o.notice);
      if (free < need + 1e9) throw new MeltorError(`not enough space: ${GB(need + 1e9)} have to be free (1 GB to spare). Free some, or set MELTOR_HOME to a folder on another disk, always, and run npx meltor setup there too`);
      if (!await ask("Download and install it?", yes, log)) return;
      if (env) await this.#makeEnvironment(log);
      for (const m of models) await this.#fetch(m, log);
      if (more) await also!.setup(log);
    }
    // Models of an earlier version of the plugin.
    const keep = new Set(this.#o.models.map((m) => basename(this.#own(m))));
    for (const old of await readdir(join(dir, "models")).catch(() => [] as string[])) if (!keep.has(old)) await rm(join(dir, "models", old), { recursive: true });
    this.installed();
    log(`${this.#o.what} is ready`);
  }

  async remove({ yes = false, log = console.log }: SetupOptions = {}): Promise<void> {
    const dir = this.home;
    if (!existsSync(dir)) return log(`nothing to remove: ${dir} does not exist`);
    const { stdout } = await must("measuring the folder", "du", ["-sB1", dir]);
    if (!await ask(`Delete ${dir} (${GB(parseInt(stdout.toString()))})? ${this.#o.stays}`, yes, log)) return;
    const had = await readFile(join(dir, "env", MARK));
    await rm(dir, { recursive: true });
    log(`deleted ${dir}`);
    await this.#tidy(had, log);
    for (const m of this.#o.models) { const at = this.#find(m); if (at) log(`not deleted, because other programs may use it: ${at}`); }
    if (this.#o.also?.there()) log(this.#o.also.stays);
  }

  async #fetch(m: Model, log: Log): Promise<void> {
    const dir = this.#own(m), from = (f: Download) => f.url ?? `https://huggingface.co/${m.repo}/resolve/${m.revision}/${f.name}`;
    for (const f of m.files) await download(from(f), join(dir, f.name), f, log);
    if (!m.made) return;
    const { made } = m, source = join(dir, made.from.name), to = join(dir, made.name);
    if (statSync(to, { throwIfNoEntry: false })?.size !== made.size) {
      await download(from(made.from), source, made.from, log);
      log(`making ${made.name} (${GB(made.size)}) from it`);
      await made.make(process.env[this.#o.variable] || this.#python, source, `${to}.part`);
      const size = got(to);
      if (size !== made.size) throw new MeltorError(`${made.name} has ${size} bytes instead of ${made.size}`);
      await rename(`${to}.part`, to);
    }
    await rm(source, { force: true });
  }

  /** The packages of the other plugins' environments. */
  async #others(): Promise<Set<string>> {
    const found = new Set<string>();
    for (const d of await readdir(dataDir()).catch(() => [] as string[])) if (d !== this.#o.folder) for (const l of lines(await readFile(join(dataDir(), d, "env", MARK)))) found.add(l);
    return found;
  }

  /** Links to its files are in every environment. With UV_CACHE_DIR it is the user's own, where nothing is deleted. */
  get #cache(): string { return process.env["UV_CACHE_DIR"] || join(this.#shared, "cache"); }

  #uv(what: string, args: readonly string[], tmp = this.#shared): Promise<void> {
    const dir = this.#shared, p = start(join(dir, `uv-${UV.version}`, "uv"), args, { stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, UV_CACHE_DIR: this.#cache, UV_PYTHON_INSTALL_DIR: join(dir, "versions"), UV_NO_CONFIG: "1", TMPDIR: tmp } });
    return new Promise((done, fail) => { p.on("close", (c) => (c ? fail(new MeltorError(`${what} failed. What was downloaded is kept: run the setup again to go on`)) : done())); p.on("error", fail); });
  }

  async #makeEnvironment(log: Log): Promise<void> {
    const dir = this.#shared, tools = join(dir, `uv-${UV.version}`), packed = join(dir, UV.name), tmp = join(dir, "tmp"), env = join(this.home, "env"), { python, requirements, test } = this.#o;
    if (!existsSync(join(tools, "uv"))) {
      await download(UV.url!, packed, UV, log);
      await rm(`${tools}.part`, { recursive: true, force: true });
      await mkdir(`${tools}.part`);
      await must("unpacking uv", "tar", ["-xzf", packed, "-C", `${tools}.part`, "--strip-components=1"]);
      await rename(`${tools}.part`, tools);
      await rm(packed);
    }
    if (!process.env["UV_CACHE_DIR"]) await dropLeftovers(this.#cache);
    await mkdir(tmp, { recursive: true }); // on many systems /tmp is in RAM, too small for PyTorch
    const had = await readFile(join(env, MARK));
    log(`Python ${python} and its packages: PyTorch and CUDA are large, so this takes a while`);
    await this.#uv("installing Python", ["venv", "--quiet", "--clear", "--no-project", "--managed-python", "--python", python, env], tmp);
    // The environment gets links to the files in the cache, which stays for the next plugin and takes no space of its own.
    await this.#uv("installing the packages", ["pip", "install", "--python", this.#python, "--no-deps", "--require-hashes", "--only-binary", ":all:", "-r", requirements], tmp);
    await must("trying the packages", this.#python, ["-c", test]);
    await writeFile(join(env, MARK), this.#wanted);
    // What an environment from before had for itself.
    if (this.#o.before) for (const f of await readdir(this.home)) if (/^(python|cache|tmp|uv[-.].*)$/.test(f)) await rm(join(this.home, f), { recursive: true });
    await this.#tidy(had, log);
    await rm(tmp, { recursive: true, force: true });
  }

  /** Deletes the packages of an environment that is gone, unless another one has them too. */
  async #tidy(had: string, log: Log): Promise<void> {
    const kept = await this.#others();
    for (const l of lines(await readFile(join(this.home, "env", MARK)))) kept.add(l);
    if (!kept.size) { if (existsSync(this.#shared)) { await rm(this.#shared, { recursive: true }); log(`deleted ${this.#shared}`); } return; }
    const gone = lines(had).filter((l) => !kept.has(l)).map((l) => l.split("==")[0]!);
    if (gone.length && !process.env["UV_CACHE_DIR"] && existsSync(join(this.#shared, `uv-${UV.version}`))) await this.#uv("deleting old packages", ["cache", "clean", "--quiet", ...gone]);
  }
}

/** What uv had begun to unpack when it was stopped. It starts such a package again and never deletes the old part. */
export async function dropLeftovers(cache: string): Promise<void> {
  for (const f of await readdir(cache).catch(() => [] as string[])) if (f.startsWith(".tmp")) await rm(join(cache, f), { recursive: true, force: true });
}

const readFile = async (file: string): Promise<string> => { try { return readFileSync(file, "utf8"); } catch { return ""; } };

/** The command of such a plugin: `setup`, `remove`, `--yes`, `--help`. */
export async function pythonCommand(tools: PythonSetup, help: string): Promise<void> {
  stoppable(stopAll); // uv would go on alone
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { yes: { type: "boolean" }, help: { type: "boolean", short: "h" } } }), [what, ...rest] = positionals;
    if (values.help || !what) { console.log(help); process.exitCode = values.help ? 0 : 2; }
    else if (rest.length || (what !== "setup" && what !== "remove")) throw new MeltorError(`${positionals.join(" ")}: expected setup or remove`);
    else await tools[what]({ yes: !!values.yes });
  } catch (e) {
    const known = e instanceof MeltorError || (e as { code?: string }).code?.startsWith("ERR_PARSE_ARGS");
    console.error(`error: ${known ? (e as Error).message : e instanceof Error ? e.stack : String(e)}`);
    process.exitCode = 1;
  }
}

/**
 * Runs a plugin's Python script with one argument, the path of its job as JSON. The script prints a JSON object per line:
 * `log` is shown, `error` is why it ends, and `said` gets the others.
 */
export async function runPython(python: string, script: string, job: unknown, ctx: Pick<PlanContext, "cache" | "log">, texts: { failed: string; stopped: string }, said: (line: Record<string, unknown>) => Promise<void> | void): Promise<void> {
  await mkdir(ctx.cache, { recursive: true });
  const dir = await mkdtemp(join(ctx.cache, "python-"));
  try {
    const file = join(dir, "job.json");
    await writeFile(file, JSON.stringify(job));
    const p = start(python, [script, file], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", HF_HUB_OFFLINE: "1" } });
    let err = "", failed: string | undefined, stopped = false;
    p.stderr!.on("data", (d) => { err = (err + d).slice(-8000); });
    const closed = new Promise<number>((done, fail) => { p.on("close", (c, signal) => { stopped = signal === "SIGTERM" || signal === "SIGINT"; done(c ?? 1); }); p.on("error", fail); });
    closed.catch(() => {});
    for await (const text of createInterface({ input: p.stdout! })) {
      if (!text.startsWith("{")) continue; // a library's own message
      const line = JSON.parse(text) as Record<string, unknown>;
      if (typeof line["log"] === "string") ctx.log(line["log"]);
      else if (typeof line["error"] === "string") failed = line["error"];
      else await said(line);
    }
    const code = await closed;
    if (stopped) throw new MeltorError(texts.stopped);
    if (code || failed) throw new MeltorError(failed ?? `${texts.failed}:\n${err.trim().split(/[\n\r]+/).filter((l) => !/\d+%\|/.test(l)).slice(-12).map((l) => `  ${l}`).join("\n")}`);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** Bytes of a file that are there: all of it, or a part. */
const got = (to: string): number => (statSync(to, { throwIfNoEntry: false }) ?? statSync(`${to}.part`, { throwIfNoEntry: false }))?.size ?? 0;
