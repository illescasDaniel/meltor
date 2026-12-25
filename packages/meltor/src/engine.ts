/** Where the programs Meltor runs live: melty (melt + ffmpeg) and the browser. `meltor setup` puts them there. */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { MeltorError } from "./errors.ts";

/** The melty release this version of Meltor was tested with (GPL, a separate program: https://github.com/illescasDaniel/melty). */
export const MELTY = {
  version: "v0.3.0",
  sha256: "4624ec0c8606a1207c5156583516acd48060d2b31ecd89b9f0abc91db6da3507",
} as const;

/** The browser every scene is drawn with, so a scene looks the same on every machine. */
export const BROWSER = {
  version: "158.0.8127.2",
  sha256: "240e3389b065d5b2f7fe3487d7940f5e2f0c52a257d7338cf89f80a6664d407d",
} as const;

/** Where what is downloaded once for all videos goes: $MELTOR_HOME, or ~/.local/share/meltor. */
export const dataDir = (): string =>
  process.env["MELTOR_HOME"] ? resolve(process.env["MELTOR_HOME"]) : join(process.env["XDG_DATA_HOME"] || join(homedir(), ".local/share"), "meltor");

export const engineDir = (): string => join(dataDir(), "engine", `melty-${MELTY.version}-linux-x86_64`);
export const browserDir = (): string => join(dataDir(), "browser", BROWSER.version);

/** The installed melty: the paths of its programs. */
export class Engine {
  readonly dir: string;
  constructor(dir: string) { this.dir = dir; }
  get melt(): string { return join(this.dir, "bin/melt"); }
  get ffmpeg(): string { return join(this.dir, "bin/ffmpeg"); }
  get ffprobe(): string { return join(this.dir, "bin/ffprobe"); }
  /** MLT's own files: service metadata and the DTD. */
  get share(): string { return join(this.dir, "share/mlt-7"); }
  /** melty v0.2.1 or newer: a render can start on a frame held after a clip's end. Before, that was white or a crash. */
  get holdsFrames(): boolean {
    let text = "";
    try { text = readFileSync(join(this.dir, "VERSION"), "utf8"); } catch { /* not a melty release */ }
    const [major = 0, minor = 0, patch = 0] = /^melty v(\d+)\.(\d+)\.(\d+)/.exec(text)?.slice(1).map(Number) ?? [];
    return major > 0 || minor > 2 || (minor === 2 && patch >= 1);
  }
}

/** The engine in `override` (`--engine`), in $MELTOR_ENGINE, or the one `meltor setup` installed. */
export function findEngine(override?: string): Engine {
  const chosen = override ?? process.env["MELTOR_ENGINE"], dir = chosen ? resolve(chosen) : engineDir();
  const engine = new Engine(dir);
  const missing = [engine.melt, engine.ffmpeg, engine.ffprobe].filter((f) => !existsSync(f));
  if (missing.length) {
    throw new MeltorError(chosen ? `no melty engine in ${dir}: ${missing.join(", ")} missing` : "the video engine is not installed. Run: npx meltor setup");
  }
  return engine;
}

/** The browser in `override` (`--browser`), in $MELTOR_BROWSER, or the one `meltor setup` installed. */
export function findBrowser(override?: string): string {
  const chosen = override ?? process.env["MELTOR_BROWSER"];
  const f = chosen ? resolve(chosen) : join(browserDir(), "chrome-headless-shell-linux64/chrome-headless-shell");
  if (!existsSync(f)) throw new MeltorError(chosen ? `no browser at ${f}` : "the browser is not installed. Run: npx meltor setup");
  return f;
}
