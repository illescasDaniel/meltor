/** Drives chrome-headless-shell over its debugging pipe. Small on purpose: open a page, run code in it, hear its errors. */
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { MeltorError } from "../errors.ts";
import { lastLines, start } from "../process.ts";

/** ANGLE on EGL: Chrome's fastest way to the NVIDIA driver without a window. */
export const GPU_ARGS = ["--use-gl=angle", "--use-angle=gl-egl", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu"];
const ARGS = ["--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-dev-shm-usage", "--disable-extensions", "--mute-audio",
  "--hide-scrollbars", "--force-color-profile=srgb", "--force-device-scale-factor=1", "--allow-file-access-from-files", "--autoplay-policy=no-user-gesture-required"];

type Json = Record<string, unknown>;
interface Reply { id?: number; result?: Json; error?: { message: string }; method?: string; params?: Json; sessionId?: string }

export interface Page {
  goto(url: string): Promise<void>;
  /** Run an expression in the page (promises are awaited) and return its JSON value. Page errors become exceptions. */
  evaluate<T>(expression: string): Promise<T>;
  close(): Promise<void>;
}

/** Open browsers and their profile folders. When Meltor ends before close() is through (a second Ctrl+C), both go here. */
const open = new Map<string, ChildProcess>();
process.on("exit", () => {
  for (const child of open.values()) child.kill("SIGKILL");
  // Its helper processes end a moment after it, and write until then. A folder that is still there after that is left to the system.
  for (let i = 0; open.size && i < 20; i++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    for (const profile of open.keys()) {
      if (i && !existsSync(profile)) { open.delete(profile); continue; } // gone, and nobody made it again
      try { rmSync(profile, { recursive: true, force: true }); } catch { /* once more */ }
    }
  }
});

export class Browser {
  readonly #child: ChildProcess;
  readonly #profile: string;
  readonly #waiting = new Map<number, { done: (r: Json) => void; fail: (e: Error) => void }>();
  readonly #listeners = new Map<string, (method: string, params: Json) => void>();
  #id = 0;
  #stderr = "";
  #gone: Error | undefined;

  private constructor(child: ChildProcess, profile: string) {
    [this.#child, this.#profile] = [child, profile];
    let rest = "";
    const from = child.stdio[4] as Readable;
    from.setEncoding("utf8");
    from.on("data", (d: string) => {
      const parts = (rest + d).split("\0");
      rest = parts.pop()!;
      for (const p of parts) this.#receive(JSON.parse(p) as Reply);
    });
    (child.stdio[3] as Writable).on("error", () => {});
    child.stderr!.on("data", (d) => { this.#stderr = (this.#stderr + d).slice(-4000); });
    const end = (why: string) => {
      this.#gone ??= new MeltorError(`the browser ${why}${this.#stderr ? `:\n${lastLines(this.#stderr, 5)}` : ""}`);
      for (const w of this.#waiting.values()) w.fail(this.#gone);
      this.#waiting.clear();
    };
    child.on("error", (e) => end(`could not start (${e.message})`));
    child.on("close", (code, signal) => end(`stopped (${signal ?? `exit code ${code}`})`));
  }

  static async launch(executable: string, { gpu = true }: { gpu?: boolean } = {}): Promise<Browser> {
    const profile = mkdtempSync(join(tmpdir(), "meltor-browser-"));
    const args = [...ARGS, ...(gpu ? GPU_ARGS : []), `--user-data-dir=${profile}`, ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []), "about:blank"];
    let child: ChildProcess;
    // Chrome's own temporary files go into the profile folder too: a stopped one leaves some. start() refuses when Meltor is being stopped.
    try { child = start(executable, args, { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], env: { ...process.env, TMPDIR: profile } }); } catch (e) { rmSync(profile, { recursive: true }); throw e; }
    open.set(profile, child);
    const b = new Browser(child, profile);
    try { await b.#send("Browser.getVersion"); } catch (e) { await b.close(); throw e; }
    return b;
  }

  #receive(m: Reply): void {
    if (m.id !== undefined) {
      const w = this.#waiting.get(m.id);
      this.#waiting.delete(m.id);
      if (m.error) w?.fail(new MeltorError(`the browser said: ${m.error.message}`)); else w?.done(m.result ?? {});
    } else if (m.method && m.sessionId) this.#listeners.get(m.sessionId)?.(m.method, m.params ?? {});
  }

  #send(method: string, params: Json = {}, sessionId?: string): Promise<Json> {
    if (this.#gone) return Promise.reject(this.#gone);
    const id = ++this.#id;
    return new Promise((done, fail) => {
      this.#waiting.set(id, { done, fail });
      (this.#child.stdio[3] as Writable).write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  /** `log` gets what the page prints and the errors nobody catches. */
  async page({ width, height, log }: { width: number; height: number; log(line: string, isError: boolean): void }): Promise<Page> {
    const { targetId } = await this.#send("Target.createTarget", { url: "about:blank", width, height });
    const { sessionId } = await this.#send("Target.attachToTarget", { targetId, flatten: true }) as { sessionId: string };
    const send = (m: string, p?: Json) => this.#send(m, p, sessionId);
    let loaded: (() => void) | undefined, crashed: ((e: Error) => void) | undefined;
    const dead = new Promise<never>((_, fail) => { crashed = fail; });
    dead.catch(() => {});
    this.#listeners.set(sessionId, (method, p) => {
      if (method === "Page.loadEventFired") loaded?.();
      else if (method === "Inspector.targetCrashed") crashed?.(new MeltorError("the browser tab crashed (out of graphics memory?)"));
      else if (method === "Runtime.exceptionThrown") log(describe((p["exceptionDetails"] ?? {}) as Exception), true);
      else if (method === "Runtime.consoleAPICalled") log(((p["args"] ?? []) as { value?: unknown; description?: string }[]).map((a) => String(a.value ?? a.description ?? "")).join(" "), p["type"] === "error");
    });
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Inspector.enable");
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    return {
      goto: async (url) => {
        const ready = new Promise<void>((done) => { loaded = done; });
        const r = await send("Page.navigate", { url });
        if (r["errorText"]) throw new MeltorError(`${url}: ${String(r["errorText"])}`);
        await Promise.race([ready, dead]);
      },
      evaluate: async <T>(expression: string) => {
        const r = await Promise.race([send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }), dead]) as { result?: { value?: T }; exceptionDetails?: Exception };
        if (r.exceptionDetails) throw new MeltorError(describe(r.exceptionDetails));
        return r.result?.value as T;
      },
      close: async () => { this.#listeners.delete(sessionId); await this.#send("Target.closeTarget", { targetId }); },
    };
  }

  async close(): Promise<void> {
    const closed = this.#child.exitCode !== null || this.#child.signalCode !== null || !this.#child.pid ? Promise.resolve() : new Promise<void>((done) => this.#child.once("close", () => done()));
    this.#child.kill();
    const hard = setTimeout(() => this.#child.kill("SIGKILL"), 3000);
    await closed;
    clearTimeout(hard);
    await rm(this.#profile, { recursive: true, force: true, maxRetries: 5 }).then(() => open.delete(this.#profile), () => {}); // what is still there goes at the end
  }
}

interface Exception { text?: string; exception?: { description?: string; value?: unknown } }
const describe = (e: Exception): string => e.exception?.description ?? (e.exception?.value === undefined ? (e.text ?? "unknown error") : String(e.exception.value));

export const isSoftware = (renderer: string): boolean => /swiftshader|llvmpipe|softpipe|software|microsoft basic|^none$/i.test(renderer);

/** Name of what draws WebGL in this browser, e.g. "ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX ...)"; "none" without WebGL. */
export async function gpuName(executable: string): Promise<string> {
  const b = await Browser.launch(executable);
  try {
    const page = await b.page({ width: 64, height: 64, log: () => {} });
    return await page.evaluate<string>(`(() => { const g = document.createElement("canvas").getContext("webgl"), i = g?.getExtension("WEBGL_debug_renderer_info");
      return g ? String(g.getParameter(i ? i.UNMASKED_RENDERER_WEBGL : g.RENDERER)) : "none"; })()`);
  } finally { await b.close(); }
}

const checked = new Map<string, Promise<string>>();

/** Stops unless the browser draws on the graphics card: software drawing is 10 times slower and has lost parts of pictures. */
export async function requireGpu(executable: string): Promise<string> {
  let name = checked.get(executable);
  if (!name) checked.set(executable, name = gpuName(executable));
  const renderer = await name;
  if (isSoftware(renderer)) throw new MeltorError(`the browser draws without the graphics card (${renderer}). Check that the NVIDIA driver works (nvidia-smi) and that the graphics memory isn't full`);
  return renderer;
}
