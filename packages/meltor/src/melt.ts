/** Starting melt, the engine's renderer: its environment, a shared memory cap, and how many fit at once. */
import { type ChildProcess, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Engine } from "./engine.ts";
import { exec, start, which } from "./process.ts";

/** Measured with 4K60 HLG projects: graphics memory in MiB (movit textures and NVENC) and RAM of one melt. */
const VRAM_PER_JOB = 2000, RAM_PER_JOB = 6.5 * 2 ** 30;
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
}

export function startMelt(engine: Engine, args: readonly string[], { log, slice, memoryMax, decoderThreads }: MeltOptions): ChildProcess {
  // With --scope, systemd-run becomes the program: signals reach melt itself.
  const cap = slice ? [`--slice=${slice}`] : memoryMax && which("systemd-run") ? ["-p", `MemoryMax=${memoryMax}`, "-p", "MemorySwapMax=0"] : undefined;
  const [program, ...rest] = [...(cap ? ["systemd-run", "--user", "--scope", "-q", ...cap] : []), engine.melt, ...args] as [string, ...string[]];
  return start(program, rest, { stdio: ["ignore", log, log], env: { ...meltEnv(engine), ...(decoderThreads ? { MLT_AVFORMAT_THREADS: String(decoderThreads) } : {}) } });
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

/** How many melts fit in this much graphics memory (MiB) and under the cap. Too many slow every one down, so this errs low. */
export function jobsThatFit(free: number, memoryMax: string): number {
  const cap = bytes(memoryMax);
  return Math.max(1, Math.min(MAX_JOBS, Math.floor((free - 150) / VRAM_PER_JOB), cap === undefined ? MAX_JOBS : Math.floor(cap / RAM_PER_JOB)));
}

export async function autoJobs(memoryMax: string, log: (line: string) => void): Promise<number> {
  const r = await exec("nvidia-smi", ["--query-gpu=memory.free", "--format=csv,noheader,nounits"], { timeout: 20_000 }).catch(() => undefined);
  const free = parseInt(r?.stdout.toString() ?? "", 10);
  if (Number.isNaN(free)) { log("nvidia-smi doesn't answer: one worker"); return 1; }
  const jobs = jobsThatFit(free, memoryMax);
  log(`${free} MiB of graphics memory free, memory cap ${memoryMax}: ${jobs} worker${jobs > 1 ? "s" : ""}`);
  return jobs;
}
