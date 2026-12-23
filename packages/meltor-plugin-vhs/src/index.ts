/** Terminal recordings as clips, made by VHS (https://github.com/charmbracelet/vhs) from .tape files. */
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { type Clip, exec, MeltorError, type PlanContext, which } from "@danielxir96/meltor";

export interface VhsOptions {
  /**
   * Files and folders the commands in the tape depend on (scripts, data, the program itself). Meltor records again when
   * one changes. It can't see anything else the commands use: record again by hand with `--force <name>`.
   */
  inputs?: readonly string[];
  /** Folder the commands run in. Default: the tape's folder. */
  cwd?: string;
  /** Extra environment variables for the commands. */
  env?: Record<string, string>;
  /** Short name for messages and files. Default: the tape's file name. */
  name?: string;
}

const { version: VERSION } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const program = (): string => {
  const f = which("vhs");
  if (!f) throw new MeltorError("vhs is not installed or not on PATH: https://github.com/charmbracelet/vhs#installation");
  return f;
};

/** The settings a tape has, by lower-case name, and the tapes it includes. */
function settings(tape: string): { set: Map<string, string>; sources: string[] } {
  const set = new Map<string, string>(), sources: string[] = [];
  for (const line of tape.split("\n")) {
    const s = /^\s*Set\s+(\w+)\s+(.+?)\s*$/i.exec(line), include = /^\s*Source\s+["']?(.+?\.tape)["']?\s*$/i.exec(line);
    if (s) set.set(s[1]!.toLowerCase(), s[2]!.replace(/\s+#.*$/, ""));
    if (include) sources.push(include[1]!);
  }
  return { set, sources };
}

/**
 * A VHS tape. The size and the frame rate are the video's, unless the tape sets its own; `Output` lines are ignored. The
 * length is known only after the recording, so give add() a duration if other clips follow it without a start.
 */
export function vhs(path: string, { inputs = [], cwd, env, name }: VhsOptions = {}): Clip {
  if (typeof path !== "string") throw new MeltorError("vhs() takes the path of a .tape file");
  const folder = (ctx: PlanContext) => (cwd ? ctx.resolve(cwd) : dirname(ctx.resolve(path)));
  /** The tape and every tape it includes. */
  const tapes = async (ctx: PlanContext): Promise<Map<string, string>> => {
    const found = new Map<string, string>(), todo = [ctx.resolve(path)];
    for (let f; (f = todo.pop());) {
      if (found.has(f)) continue;
      if (!existsSync(f)) throw new MeltorError(`the tape ${f} does not exist`);
      const text = await readFile(f, "utf8");
      found.set(f, text);
      todo.push(...settings(text).sources.map((s) => resolve(folder(ctx), s)));
    }
    return found;
  };
  const all = async (ctx: PlanContext) => new Map([...(await tapes(ctx)).values()].reverse().flatMap((t) => [...settings(t).set]));

  return {
    name: name ?? basename(path).replace(/\.\w+$/, ""),
    plugin: `meltor-plugin-vhs ${VERSION}`,
    recipe: "meltor-plugin-vhs 0.1.1",
    file: path,
    options: { cwd, env },
    gpu: false,
    tiles: false, // VHS reads the terminal's canvas, not screenshots
    inputs: async (ctx) => [...(await tapes(ctx)).keys(), ...inputs.map((f) => ctx.resolve(f)), program()],
    output: async (ctx) => {
      const set = await all(ctx), number = (key: string, or: number) => {
        const v = set.get(key), x = v === undefined ? or : Number(v);
        if (!Number.isInteger(x) || x <= 0) throw new MeltorError(`Set ${key} ${v} in ${path} is not a whole number`);
        return x;
      };
      if (set.has("rows") || set.has("columns")) throw new MeltorError(`${path} sets Rows or Columns; Meltor needs the size in pixels. Use Set Width, Set Height and Set FontSize`);
      return { width: number("width", ctx.video.width), height: number("height", ctx.video.height), fps: number("framerate", Math.round(ctx.video.fps[0] / ctx.video.fps[1])), color: "sdr" };
    },
    render: async (out, ctx) => {
      const { width, height, fps } = ctx.output, set = await all(ctx), text = await readFile(ctx.resolve(path), "utf8");
      await mkdir(ctx.cache, { recursive: true });
      const dir = await mkdtemp(join(ctx.cache, "vhs-")), video = join(dir, "terminal.mp4"), tape = join(dir, basename(path));
      const add = [["Width", width], ["Height", height], ["Framerate", fps],
        // Without this VHS adds a 25 fps background, and the whole recording falls to 25 fps.
        ...(set.has("marginfill") || set.has("margin") ? [] : [["MarginFill", '""']])].filter(([k]) => !set.has(String(k).toLowerCase()));
      try {
        await writeFile(tape, `Output ${JSON.stringify(video)}\n${add.map(([k, v]) => `Set ${k} ${v}\n`).join("")}${text.split("\n").filter((l) => !/^\s*Output\s/i.test(l)).join("\n")}\n`);
        const r = await exec(program(), [tape], { cwd: folder(ctx), env: { ...process.env, ...env } });
        const said = `${r.stdout.toString()}${r.stderr}`.trim().split("\n").slice(-12).map((l) => `  ${l}`).join("\n");
        if (r.code || !existsSync(video)) throw new MeltorError(`vhs failed (exit code ${r.code}):\n${said}`);
        await rename(video, out);
      } finally { await rm(dir, { recursive: true, force: true }); }
    },
  };
}
