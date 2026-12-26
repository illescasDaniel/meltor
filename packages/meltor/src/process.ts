import { type ChildProcess, type SpawnOptions, spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { MeltorError } from "./errors.ts";

export interface Result { code: number; stdout: Buffer; stderr: string }

const running = new Set<ChildProcess>();
let stopping = false;

/** Like spawn, for programs that must not outlive Meltor: stopAll() ends them. */
export function start(program: string, args: readonly string[], options: SpawnOptions = {}): ChildProcess {
  if (stopping) throw new MeltorError("stopped");
  const p = spawn(program, args, options);
  running.add(p);
  p.on("close", () => running.delete(p));
  p.on("error", () => running.delete(p));
  return p;
}

/** For when Meltor itself is stopped: a render that goes on alone would keep the graphics card busy. No program starts after this. */
export function stopAll(): void { stopping = true; for (const p of running) p.kill(); }
/** stopAll() doesn't end this one any more. */
export function leave(p: ChildProcess): void { running.delete(p); }
export const isStopping = (): boolean => stopping;

/** Run a program to its end and collect what it prints. Never throws for a non-zero exit code. */
export function exec(program: string, args: readonly string[], options: SpawnOptions = {}): Promise<Result> {
  return new Promise((done, fail) => {
    const p = start(program, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
    const out: Buffer[] = [], err: Buffer[] = [];
    p.stdout?.on("data", (d: Buffer) => out.push(d));
    p.stderr?.on("data", (d: Buffer) => err.push(d));
    p.on("error", (e: NodeJS.ErrnoException) => fail(e.code === "ENOENT" ? new MeltorError(`${program} was not found`) : e));
    p.on("close", (code, signal) => done({ code: code ?? (signal ? 128 + (SIGNALS[signal] ?? 0) : 1), stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString() }));
  });
}
const SIGNALS: Record<string, number> = { SIGINT: 2, SIGABRT: 6, SIGKILL: 9, SIGSEGV: 11, SIGTERM: 15 };

/** Like exec, but a failure is an error with the last lines the program printed. */
export async function must(what: string, program: string, args: readonly string[], options: SpawnOptions = {}): Promise<Result> {
  const r = await exec(program, args, options);
  if (r.code) throw new MeltorError(`${what} failed (exit code ${r.code}):\n${lastLines(r.stderr || r.stdout.toString())}`);
  return r;
}

export const lastLines = (s: string, n = 12): string => s.trim().split("\n").slice(-n).map((l) => `  ${l}`).join("\n");

/** Full path of a program on PATH, or undefined. */
export function which(program: string): string | undefined {
  for (const dir of (process.env["PATH"] ?? "").split(delimiter)) {
    const f = join(dir, program);
    try { accessSync(f, constants.X_OK); return f; } catch { /* next */ }
  }
  return undefined;
}

/** Gives turns to work that competes for something: `limit` at a time, first come, first served. */
export class Turns {
  readonly #limit: number;
  readonly #room: () => boolean;
  readonly #waiting: { go: () => void; alone: boolean }[] = [];
  #busy = 0;
  #closed = false;
  /** `room` is asked before a turn that would run next to another one; if it says no, that turn waits for the others. */
  constructor(limit: number, room: () => boolean = () => true) { [this.#limit, this.#room] = [limit, room]; }

  /** `alone`: nothing else has a turn meanwhile. */
  async take<T>(work: () => Promise<T>, alone = false): Promise<T> {
    if (this.#waiting.length || !this.#free(alone)) await new Promise<void>((go) => { this.#waiting.push({ go, alone }); }); else this.#start(alone);
    try { return await work(); } finally { this.#busy--; if (alone) this.#closed = false; this.#next(); }
  }
  #free(alone: boolean): boolean { return this.#busy === 0 || (!alone && !this.#closed && this.#busy < this.#limit && this.#room()); }
  #start(alone: boolean): void { this.#busy++; if (alone) this.#closed = true; }
  #next(): void { while (this.#waiting.length && this.#free(this.#waiting[0]!.alone)) { const { go, alone } = this.#waiting.shift()!; this.#start(alone); go(); } }
}

/** Run `work` on every item, at most `limit` at a time. The first failure stops new work and is thrown. */
export async function each<T>(items: readonly T[], limit: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0, failed = false;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try { await work(items[i]!, i); } catch (e) { failed = true; throw e; }
    }
  }));
}
