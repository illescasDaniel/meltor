/** Bundles a scene with esbuild. The list of files in the bundle is also what decides if the scene must render again. */
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { build, type BuildFailure } from "esbuild";
import { MeltorError } from "../errors.ts";

const ASSETS = ["png", "jpg", "jpeg", "webp", "gif", "svg", "avif", "ktx2", "hdr", "exr", "glb", "gltf", "bin", "obj", "fbx", "woff", "woff2", "ttf", "otf", "mp4", "webm", "mov", "mp3", "wav", "wasm"];

export interface BundleOptions {
  /** The scene file. */
  scene: string;
  /** Code that imports the scene as "meltor:scene"; default: just the scene. */
  entry?: string;
  /** Write the bundle here. Without it nothing is written: use that to list the files. */
  out?: string;
  /** Return the code of the bundle. */
  code?: boolean;
  /** Import names to replace, e.g. { "@lib": "/path/to/lib" }. */
  alias?: Record<string, string>;
  /** Where packages are searched after the folders above the importing file. */
  modules?: readonly string[];
}

export interface Bundle {
  /** Absolute paths of every file that went in, packages included. */
  files: string[];
  /** What the entry exports; without an `entry`, what the scene exports. */
  exports: string[];
  code?: string;
}

/** The node_modules folders above these paths, nearest first. */
export function moduleFolders(...paths: string[]): string[] {
  const found: string[] = [];
  for (const p of paths) for (let d = resolve(p); ; d = dirname(d)) {
    const m = join(d, "node_modules");
    if (!d.endsWith("node_modules") && existsSync(m) && !found.includes(m)) found.push(m);
    if (dirname(d) === d) break;
  }
  return found;
}

export async function bundleScene({ scene, entry, out, code = false, alias = {}, modules = [] }: BundleOptions): Promise<Bundle> {
  if (!existsSync(scene)) throw new MeltorError(`the scene ${scene} does not exist`);
  const dir = dirname(scene);
  try {
    const r = await build({
      stdin: { contents: entry ?? 'export * from "meltor:scene"; export { default } from "meltor:scene";', resolveDir: dir, sourcefile: "meltor-entry.ts", loader: "ts" },
      bundle: true, metafile: true, write: !!out, outdir: out ?? join(dir, ".bundle"), entryNames: "scene", assetNames: "assets/[name]-[hash]", publicPath: "/",
      format: "esm", platform: "browser", target: "chrome140", jsx: "automatic", logLevel: "silent", absWorkingDir: dir, sourcemap: out ? "inline" : false,
      alias: { ...alias, "meltor:scene": scene }, nodePaths: [...modules], define: { "process.env.NODE_ENV": '"production"' },
      loader: Object.fromEntries(ASSETS.map((x) => [`.${x}`, "file"])),
    });
    const main = Object.values(r.metafile.outputs).find((o) => o.entryPoint);
    return { exports: main?.exports ?? [], ...(code ? { code: r.outputFiles?.find((f) => f.path.endsWith("scene.js"))?.text ?? "" } : {}), files: Object.keys(r.metafile.inputs).filter((f) => f !== "meltor-entry.ts" && !f.startsWith("<")).map((f) => resolve(dir, f.replace(/^[\w-]+:(?=\/)/, ""))) };
  } catch (e) {
    const errors = (e as Partial<BuildFailure>).errors;
    if (!errors?.length) throw e;
    throw new MeltorError(errors.slice(0, 5).map((x) => {
      const where = x.location ? `${resolve(dir, x.location.file)}:${x.location.line}:${x.location.column + 1}: ` : "", missing = /^Could not resolve "([^."/][^"]*)"/.exec(x.text);
      return `${where}${x.text}${missing && !missing[1]!.startsWith("@/") ? ` (not installed? npm install ${missing[1]!.split("/").slice(0, missing[1]!.startsWith("@") ? 2 : 1).join("/")})` : ""}${x.location?.lineText ? `\n    ${x.location.lineText.trim().slice(0, 160)}` : ""}`;
    }).join("\n"));
  }
}

