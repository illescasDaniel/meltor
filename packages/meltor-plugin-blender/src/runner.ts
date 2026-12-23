/** The Node process a scene file runs in: next to Meltor and not inside, because waiting for Blender blocks it. */
import { openSync, readFileSync, writeFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { Bridge } from "./bridge.ts";
import type { Scene, Stage } from "./index.ts";

export interface RunnerConfig {
  /** The bundled scene. */
  scene: string;
  /** Only write the scene's `meta` here. */
  meta?: string;
  requests?: string;
  answers?: string;
  assets?: [string, string][];
  stage?: Pick<Stage, "width" | "height" | "fps" | "duration" | "frames" | "props">;
  first?: number;
  count?: number;
}

const config = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as RunnerConfig;

// The same numbers in every render (mulberry32).
let seed = 0x9e3779b9;
Math.random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
};

try {
  const scene = await import(pathToFileURL(config.scene).href) as { default?: Scene; meta?: unknown };
  if (config.meta) writeFileSync(config.meta, JSON.stringify(scene.meta ?? {}));
  else await draw(scene.default);
  process.exit(0);
} catch (e) {
  // Of the stack only the user's part: not Node, not this package.
  const [first = "", ...stack] = (e instanceof Error ? e.stack ?? e.message : String(e)).split("\n"), here = new URL(".", import.meta.url).href;
  const from = stack.findIndex((l) => /^\s+at /.test(l)), message = stack.slice(0, from < 0 ? undefined : from);
  const mine = stack.filter((l) => /^\s+at /.test(l) && !/node:|bridge\.[jt]s|runner\.[jt]s/.test(l) && !l.includes(here));
  console.error([first, ...message, ...mine.slice(0, 6)].join("\n"));
  process.exit(1);
}

async function draw(build: Scene | undefined): Promise<void> {
  if (typeof build !== "function") throw new Error("the scene has no default export. Export a function that builds it: export default ({ bpy }) => { ... }");
  const bridge = new Bridge(openSync(config.requests!, "w"), openSync(config.answers!, "r")), assets = new Map(config.assets), { stage, first, count } = config;
  const update = await build({
    ...stage!, bpy: bridge.root(),
    python: (code, vars) => bridge.python(code, vars),
    module: (name) => bridge.module(name),
    asset: (path) => {
      const f = assets.get(path);
      if (!f) throw new Error(`asset "${path}" is not in the public folder, or not listed in \`assets\``);
      return f;
    },
  });
  if (update !== undefined && typeof update !== "function") throw new Error("the scene must return nothing, or a function (t, frame) => void");
  bridge.ask("begin");
  for (let f = first!; f < first! + count!; f++) {
    bridge.ask("frame", { f });
    await update?.(f / stage!.fps, f);
    bridge.ask("render");
    await setImmediate(); // lets go of the objects the frame used
  }
  bridge.ask("finish");
}
