/** Starting melt, the engine's renderer: its environment, a shared memory cap, and how many fit at once. */
import { type ChildProcess, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Engine } from "./engine.ts";
import { exec, start, which } from "./process.ts";

/** Graphics memory in MiB (movit textures and NVENC) and RAM of one melt. Measured with melty v0.3.0 and 4K60 HLG projects: up to 2.7 GB of RAM each, and up to 5 while other programs fill the graphics memory. */
const VRAM_PER_JOB = 2000, RAM_PER_JOB = 4 * 2 ** 30;
/** Four were slower than three on an 8 GB card. */
const MAX_JOBS = 3;

export function meltEnv(engine: Engine): NodeJS.ProcessEnv {
  const env = { ...process.env };
  // melty finds its own modules; settings meant for another MLT would mislead it.
  for (const k of ["MLT_REPOSITORY", "MLT_MOVIT_PATH", "QML2_IMPORT_PATH", "FREI0R_PATH", "LADSPA_PATH"]) delete env[k];
  return {
    ...env, PATH: `${join(engine.dir, "bin")}:${env["PATH"] ?? ""}`, MLT_DATA: engine.share, MLT_PROFILES_PATH: join(engine.share, "profiles"),
    QT_PLUGIN_PATH: join(engine.dir, "lib/qt6/plugins"),
    // Under Wayland Qt gives movit an OpenGL ES context, in which its shaders don't compile on NVIDIA.
    QT_QPA_PLATFORM: env["QT_QPA_PLATFORM"] ?? "xcb",
  };
}

export interface MeltOptions {
  /** File descriptor for everything it prints. */
  log: number;
  /** A slice from memorySlice(), shared with other melts; or a cap of its own. */
  slice?: string | undefined;
  memoryMax?: string | undefined;
  /** Decoder threads per source file; 0: one per core. */
  decoderThreads: number;
  /** A folder with the only fonts its Qt knows, for text in SVG files. Bold of a font without it is then drawn at any size, not only below 64 pixels. */
  fonts?: string | undefined;
  /** The folder it runs in. Files in it are given to melt by their place there, so a % or ? in the path of the folder means nothing. */
  cwd: string;
  /** Needs no display. It has no OpenGL then: only for work on the processor. */
  offscreen?: boolean;
}

export function startMelt(engine: Engine, args: readonly string[], { log, slice, memoryMax, decoderThreads, fonts, cwd, offscreen }: MeltOptions): ChildProcess {
  // With --scope, systemd-run becomes the program: signals reach melt itself.
  const cap = slice ? [`--slice=${slice}`] : memoryMax && which("systemd-run") ? ["-p", `MemoryMax=${memoryMax}`, "-p", "MemorySwapMax=0"] : undefined;
  const [program, ...rest] = [...(cap ? ["systemd-run", "--user", "--scope", "-q", ...cap] : []), engine.melt, ...args.map((a) => a.replace(`${cwd}/`, "./"))] as [string, ...string[]];
  return start(program, rest, { stdio: ["ignore", log, log], cwd, env: { ...meltEnv(engine), ...(decoderThreads ? { MLT_AVFORMAT_THREADS: String(decoderThreads) } : {}), ...(fonts ? { QT_QPA_FONTDIR: fonts, QT_NO_SYNTHESIZED_BOLD_LIMIT: "1" } : {}), ...(offscreen ? { QT_QPA_PLATFORM: "offscreen" } : {}) } });
}

/** A systemd slice with one memory cap for all melts of a render; undefined without systemd. */
export async function memorySlice(memoryMax: string): Promise<string | undefined> {
  if (!which("systemd-run") || !which("systemctl")) return undefined;
  const unit = `meltor-${process.pid}.slice`;
  const r = await exec("systemctl", ["--user", "set-property", "--runtime", unit, `MemoryMax=${memoryMax}`, "MemorySwapMax=0"]);
  return r.code ? undefined : unit;
}

/** Remove the slice's settings; returns the most memory it used, in GB, if the system knows. Works while Meltor is being stopped too. */
export function endSlice(unit: string): number | undefined {
  const systemctl = (...args: string[]) => (spawnSync("systemctl", ["--user", ...args]).stdout ?? "").toString().trim();
  const v = systemctl("show", unit, "-p", "MemoryPeak", "--value");
  systemctl("stop", unit); // it would stay, empty
  systemctl("revert", unit);
  return /^\d+$/.test(v) ? Number(v) / 2 ** 30 : undefined;
}

/**
 * One memory cap for this process and all it starts, such as the browsers: it moves into a systemd scope of its own.
 * Returns what lifts the cap again; undefined without systemd. Only for the command: a program that uses Meltor as a library stays where it is.
 */
export async function capSelf(memoryMax: string): Promise<(() => Promise<void>) | undefined> {
  const cap = bytes(memoryMax), unit = `meltor-scenes-${process.pid}.scope`;
  if (cap === undefined || !which("busctl") || !which("systemctl")) return undefined;
  const r = await exec("busctl", ["--user", "call", "org.freedesktop.systemd1", "/org/freedesktop/systemd1", "org.freedesktop.systemd1.Manager", "StartTransientUnit", "ssa(sv)a(sa(sv))", unit, "fail",
    "5", "PIDs", "au", "1", String(process.pid), "MemoryMax", "t", String(cap), "MemorySwapMax", "t", "0", "OOMPolicy", "s", "continue", "CollectMode", "s", "inactive-or-failed", "0"]);
  return r.code ? undefined : async () => { await exec("systemctl", ["--user", "set-property", "--runtime", unit, "MemoryMax=infinity", "MemorySwapMax=infinity"]); };
}

/** "20G", "512M" or a number of bytes; undefined for anything else, such as "infinity". */
export function bytes(size: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)([KMGT]?)$/i.exec(size.trim());
  return m ? Math.floor(Number(m[1]) * 1024 ** " KMGT".indexOf(m[2]!.toUpperCase() || " ")) : undefined;
}

/** What programs can still use without swapping, which is less than the RAM when others are open. */
const availableMemory = (): number | undefined => {
  try { return Number(/^MemAvailable:\s+(\d+)/m.exec(readFileSync("/proc/meminfo", "utf8"))?.[1]) * 1024 || undefined; } catch { return undefined; }
};

/** 70 % of the RAM that is available now, at most 20 GB, so that the programs that are open keep the rest. */
export function defaultMemoryMax(available = availableMemory()): string {
  return available === undefined || available * 0.7 >= 20 * 2 ** 30 ? "20G" : `${Math.max(1, Math.floor((available * 0.7) / 2 ** 30))}G`;
}

/** A warning when the cap is less than one melt may need: it could be stopped for it. */
export function lowMemory(memoryMax: string): string | undefined {
  const cap = bytes(memoryMax);
  return cap === undefined || cap >= RAM_PER_JOB ? undefined
    : `warning: memory cap ${memoryMax}, but one renderer of a 4K video can need ${RAM_PER_JOB / 2 ** 30} GB. If it is stopped, close other programs or set --memory-max`;
}

/** Measured with the scenes of a real video, two at a time, with their conversions. Scenes with Three.js take more graphics memory and are drawn alone. */
const VRAM_PER_SCENE = 2200, RAM_PER_SCENE = 6 * 2 ** 30;
/** Three took 12 % less time than two, for 17 GB. */
const MAX_SCENES = 2;

/** Is there memory left for one more scene next to the ones that are being drawn? */
export const roomForScene = (available = availableMemory()): boolean => available === undefined || available * 0.7 >= RAM_PER_SCENE;

/** How many scenes to draw at the same time with this much graphics memory (MiB) and this memory cap. */
export function scenesThatFit(free: number, memoryMax: string): number {
  const cap = bytes(memoryMax);
  return Math.max(1, Math.min(MAX_SCENES, Math.floor((free - 150) / VRAM_PER_SCENE), cap === undefined ? MAX_SCENES : Math.floor(cap / RAM_PER_SCENE)));
}

/** Free graphics memory in MiB; undefined if nvidia-smi doesn't answer. */
async function freeGraphicsMemory(): Promise<number | undefined> {
  const r = await exec("nvidia-smi", ["--query-gpu=memory.free", "--format=csv,noheader,nounits"], { timeout: 20_000 }).catch(() => undefined);
  const free = parseInt(r?.stdout.toString() ?? "", 10);
  return Number.isNaN(free) ? undefined : free;
}

export async function autoScenes(memoryMax: string): Promise<number> {
  const free = await freeGraphicsMemory();
  return free === undefined ? 1 : scenesThatFit(free, memoryMax);
}

/** How many melts fit in this much graphics memory (MiB) and under the cap. Too many slow every one down, so this errs low. */
export function jobsThatFit(free: number, memoryMax: string): number {
  const cap = bytes(memoryMax);
  return Math.max(1, Math.min(MAX_JOBS, Math.floor((free - 150) / VRAM_PER_JOB), cap === undefined ? MAX_JOBS : Math.floor(cap / RAM_PER_JOB)));
}

export async function autoJobs(memoryMax: string, log: (line: string) => void): Promise<number> {
  const free = await freeGraphicsMemory();
  if (free === undefined) { log("nvidia-smi doesn't answer: one worker"); return 1; }
  const jobs = jobsThatFit(free, memoryMax);
  log(`${free} MiB of graphics memory free, memory cap ${memoryMax}: ${jobs} worker${jobs > 1 ? "s" : ""}`);
  return jobs;
}
