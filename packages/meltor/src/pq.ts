/**
 * HDR10 in one render: melt writes PQ itself, so the picture is encoded once.
 *
 * movit has no PQ curve. But it reads its shaders from files next to melt, and the one that turns the finished picture into
 * Y'CbCr is the last to touch every pixel. So Meltor starts melt from a folder that looks like the engine, with a shader of
 * its own in that place: the same step, then HLG to PQ. melt still says "HLG" in the file; hdr10.ts corrects that.
 *
 * Only a frame that leaves movit goes through it. A picture that a CPU filter touches last doesn't, and one that a CPU
 * filter takes out of movit as Y'CbCr halfway would go through it twice. `pqInOnePass` finds what could do that.
 */
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Engine } from "./engine.ts";
import { MeltorError } from "./errors.ts";
import { DELAY } from "./project.ts";
import { type Element, element, elements, properties, property, walk } from "./xml.ts";

const SHADER = "ycbcr_conversion_effect.frag";

/**
 * movit asks for 10-bit limited range in 16-bit numbers and dithers afterwards. Its R'G'B' was made with the Rec.709 matrix
 * in HLG videos too, and only its Y'CbCr is right, so the conversion starts from that. The curves are those of zscale with
 * npl=1000: a 1000-nit display, whose system gamma of 1.2 is applied to each channel.
 */
const PQ_SHADER = `// Meltor: HLG to PQ after movit's conversion to Y'CbCr.
vec3 PREFIX(to_pq)(vec3 ycc) {
	vec3 v = (ycc * 65535.0 - vec3(64.0, 512.0, 512.0)) / vec3(876.0, 896.0, 896.0);
	vec3 hlg = clamp(vec3(v.x + 1.4746 * v.z, v.x - 0.164553127 * v.y - 0.571353127 * v.z, v.x + 1.8814 * v.y), 0.0, 1.0);
	vec3 scene = mix(hlg * hlg / 3.0, (exp((hlg - 0.55991073) / 0.17883277) + 0.28466892) / 12.0, vec3(greaterThan(hlg, vec3(0.5))));
	vec3 p = pow(pow(scene, vec3(1.2)) * 0.1, vec3(0.1593017578125));
	vec3 pq = pow((0.8359375 + 18.8515625 * p) / (1.0 + 18.6875 * p), vec3(78.84375));
	float y = dot(pq, vec3(0.2627, 0.6780, 0.0593));
	return (vec3(y, (pq.b - y) / 1.8814, (pq.r - y) / 1.4746) * vec3(876.0, 896.0, 896.0) + vec3(64.0, 512.0, 512.0)) / 65535.0;
}

vec4 FUNCNAME(vec2 tc) {
	vec4 rgba = INPUT(tc);
	vec3 ycc = PREFIX(ycbcr_matrix) * rgba.rgb + PREFIX(offset);
	return vec4(PREFIX(to_pq)(clamp(ycc, vec3(64.0) / 65535.0, vec3(940.0, 960.0, 960.0) / 65535.0)), rgba.a);
}
`;

/** The engine in `dir`, a new folder, but with a melt whose HLG output is PQ. */
export async function pqEngine(engine: Engine, dir: string): Promise<Engine> {
  const from = await realpath(engine.dir), shaders = join(from, "share/movit");
  if (!existsSync(join(shaders, SHADER))) throw new MeltorError(`the engine in ${engine.dir} has no ${SHADER}, which HDR10 needs`);
  const link = async (sub: string, ...own: string[]) => {
    await mkdir(join(dir, sub), { recursive: true });
    for (const f of await readdir(join(from, sub))) if (!own.includes(f)) await symlink(join(from, sub, f), join(dir, sub, f));
  };
  await rm(dir, { recursive: true, force: true });
  await link("", "bin", "share");
  await link("bin", "melt");
  await link("share", "movit");
  await link("share/movit", SHADER);
  await writeFile(join(dir, "share/movit", SHADER), PQ_SHADER);
  await copyFile(await realpath(engine.melt), join(dir, "bin/melt")); // a link would lead it back to the engine's own shaders
  return new Engine(dir);
}

/** Filters and transitions that only change the sound. */
export const SOUND = new Set(["volume", "rnnoise", "mix", DELAY]);
/** CPU filters that take the picture as RGBA. */
const RGBA = new Set(["qtcrop", "dropshadow", "crop"]);

/**
 * Why this render copy can't be made in one pass; undefined if it can, and then the copy is ready for it: a layer that ends
 * with a CPU filter goes back to movit, through two flips that cancel each other out.
 */
export function pqInOnePass(copy: Element): string | undefined {
  const active = (e: Element, tag: string) => elements(e, tag).map((at) => ({ at, props: properties(at) })).filter(({ props }) => (props["disable"] ?? "0") === "0")
    .map(({ at, props }) => ({ at, name: props["mlt_service"] ?? "?" })).filter(({ name }) => !SOUND.has(name));
  const movit = (name: string) => name.startsWith("movit.");
  const back: { layer: Element; after: Element }[] = [];
  for (const e of walk(copy)) {
    if (elements(e, "link").length) return "a link";
    for (const { name } of active(e, "transition")) if (!movit(name)) return `the transition ${name}`;
    const filters = active(e, "filter"), last = filters.at(-1);
    for (const { name } of filters) if (!movit(name) && !(RGBA.has(name) && (e.tag === "producer" || e.tag === "chain"))) return `the filter ${name}`;
    if (last && !movit(last.name)) back.push({ layer: e, after: last.at });
  }
  for (const { layer, after } of back) layer.children.splice(layer.children.indexOf(after) + 1, 0, ...[1, 2].map(() => element("filter", {}, [property("mlt_service", "movit.flip")])));
  return undefined;
}
