/**
 * `meltor docs`: the documentation of this version, for a model to read. The text comes from docs/, the types from the .d.ts
 * files that tsc wrote into dist/, so a new option is there by itself. It only reads files.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { MeltorError } from "./errors.ts";
import { VERSION } from "./version.ts";

const NAME = "@danielxir96/meltor", PACKAGE = fileURLToPath(new URL("../", import.meta.url)), DIST = join(PACKAGE, "dist");
// The package has a copy of docs/. In a checkout, which has src/ too, that copy can be an old one.
const DOCS = existsSync(join(PACKAGE, "src")) ? join(PACKAGE, "../../docs") : join(PACKAGE, "docs");

interface Topic {
  name: string;
  about: string;
  /** Headings in reference.md. */
  sections?: string[];
  /** Files in src/ whose public types belong here ("browser/": all in that folder), and single types from other files. */
  modules?: string[];
  types?: string[];
}
/** In the order they are printed. A heading that is not here becomes a topic of its own; types go to "api". */
const TOPICS: Topic[] = [
  { name: "video", about: "describe a video: settings, tracks, options of add(), voice", sections: ["Describe a video"], modules: ["video", "time"], types: ["VoiceOptions", "DuckOptions"] },
  { name: "filters", about: "filters and keyframes", sections: ["Filters"], modules: ["filters"] },
  { name: "render", about: "how a render works, HDR10, finished clips, memory", sections: ["Render"], modules: ["render", "hdr10"] },
  { name: "command", about: "every option of the command", sections: ["Command"] },
  { name: "sound", about: "loudness and peaks, measuring and replacing the sound", sections: ["Sound"], modules: ["sound", "mix"] },
  { name: "files", about: ".mlt projects, checking and comparing finished files", sections: ["Projects and finished files"], modules: ["verify", "validate", "look"] },
  { name: "api", about: "the other functions and classes, for scripts and plugins" },
  { name: "plugins", about: "write a plugin: guide, the Clip interface, helpers for browser scenes and for models in Python", modules: ["clip", "browser/", "python"] },
  { name: "craft", about: "editing advice: reading times, movement, cuts, sound, and how to look at a video you can't watch" },
  { name: "example", about: "one complete video file" },
];

// The .d.ts files

interface Declaration { name: string; file: string; comment: string; text: string; exported: boolean }
interface Module {
  declarations: Map<string, Declaration>;
  imports: Map<string, [file: string, name: string]>;
  /** `export { from as name } from file`; `from` is "*" for all of the file, under `name` if it has one. */
  exports: { name: string; file: string; from: string }[];
}

const COMMENT = String.raw`\/\*\*(?:(?!\*\/)[^])*\*\/`;
/** Without comments and strings. */
const bare = (code: string): string => code.replace(/\/\*[^]*?\*\/|\/\/.*|"(?:[^"\\\n]|\\.)*"/g, " ");
const modules = new Map<string, Module>();

/** Reads one file, such as "video" or "browser/index". */
function read(file: string): Module {
  const known = modules.get(file);
  if (known) return known;
  const m: Module = { declarations: new Map(), imports: new Map(), exports: [] };
  modules.set(file, m);
  let text = "", comment = "";
  for (const line of readFileSync(join(DIST, `${file}.d.ts`), "utf8").split("\n")) {
    text += text ? `\n${line}` : line;
    if (new RegExp(`^${COMMENT}$`).test(text)) { comment = text; text = ""; }
    const code = bare(text);
    if (text.startsWith("/**") || !/[;}]\s*$/.test(code) || (code.match(/[([{]/g)?.length ?? 0) !== (code.match(/[)\]}]/g)?.length ?? 0)) continue;
    statement(m, file, text, comment);
    text = comment = "";
  }
  return m;
}

function statement(m: Module, file: string, text: string, comment: string): void {
  const from = /from "(\.[^"]+)\.[jt]s";$/.exec(text)?.[1], other = from && posix.join(posix.dirname(file), from);
  const names = (/\{([^}]*)\}/.exec(text)?.[1] ?? "").split(",").map((n) => n.trim().replace(/^type /, "").split(" as ")).filter(([n]) => n) as [string, string?][];
  const star = /^export (?:type )?\* (?:as (\w+) )?from/.exec(text);
  if (text.startsWith("import ")) { if (other) for (const [n, as = n] of names) m.imports.set(as, [other, n]); return; }
  if (star) { if (other) m.exports.push({ name: star[1] ?? "", file: other, from: "*" }); return; }
  if (/^export (?:type )?\{/.test(text)) { for (const [n, as = n] of names) m.exports.push({ name: as, file: other || file, from: n }); return; }
  const name = /^(?:export )?(?:declare )?(?:abstract )?(?:interface|type|class|function|const|let|enum) ([\w$]+)/.exec(text)?.[1];
  if (!name) return;
  const before = m.declarations.get(name); // of an overloaded function
  m.declarations.set(name, before ? { ...before, text: [before.text, comment, text].filter(Boolean).join("\n") } : { name, file, comment, text, exported: text.startsWith("export ") });
}

/** The declaration that a name in a file stands for; undefined if it is not one of Meltor's. */
function find(file: string, name: string): Declaration | undefined {
  const m = read(file), own = m.declarations.get(name), imported = m.imports.get(name), again = m.exports.find((e) => e.name === name && e.file !== file && e.from !== "*");
  return own ?? (imported ? find(...imported) : again ? find(again.file, again.from) : undefined);
}

/** A declaration that can be imported from `path`, inside a namespace such as `filters` or by itself. */
interface Public { declaration: Declaration; path: string; inside: string }

function exported(file: string, path: string, inside = ""): Public[] {
  const m = read(file), all: Public[] = [...m.declarations.values()].filter((d) => d.exported).map((declaration) => ({ declaration, path, inside }));
  for (const e of m.exports) {
    const declaration = e.from === "*" ? undefined : find(e.file, e.from);
    if (declaration) all.push({ declaration, path, inside });
    else if (e.from === "*") all.push(...exported(e.file, path, e.name || inside));
  }
  return all;
}

/** Everything a program can import, each once, and the declarations those are made of. */
function types(): { all: Public[]; parts: Declaration[] } {
  const entries = (JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8")) as { exports: Record<string, string | { types?: string }> }).exports;
  const found = Object.entries(entries).flatMap(([at, e]) => (typeof e === "object" && e.types ? exported(e.types.replace(/^\.\/dist\/|\.d\.ts$/g, ""), posix.join(NAME, at)) : []));
  const all = new Map<Declaration, Public>();
  // Its own name goes first: Filter is both `Filter` and `filters.Filter`.
  for (const p of [...found.filter((x) => !x.inside), ...found.filter((x) => x.inside)]) if (!all.has(p.declaration)) all.set(p.declaration, p);
  const parts = new Set<Declaration>(), queue = [...all.keys()];
  for (let d = queue.shift(); d; d = queue.shift()) for (const used of uses(d)) if (!all.has(used) && !parts.has(used)) { parts.add(used); queue.push(used); }
  return { all: [...all.values()], parts: [...parts] };
}

/** Meltor's declarations that are named in this one. Names of members and parameters are not types. */
function uses(d: Declaration): Declaration[] {
  const code = bare(visible(d.text)).replace(/[\w$]+\??(?=\s*:)/g, " ");
  return [...new Set(code.match(/[A-Za-z_$][\w$]*/g))].flatMap((n) => { const used = n === d.name ? undefined : find(d.file, n); return used ? [used] : []; });
}

/** Without private members. */
const visible = (text: string): string => text.replace(new RegExp(`(?:^ *${COMMENT}\\n)?^ +(?:#private|private |protected ).*\\n`, "gm"), "");

/** A declaration written shorter: no `export declare`, small objects on one line, two spaces. */
function short({ comment, text }: Declaration): string {
  let code = visible(text).replace(/^(?:export )?(?:declare )?/gm, "").replace(/(\?: .*) \| undefined;$/gm, "$1;").replace(/^(?: {4})+/gm, (s) => " ".repeat(s.length / 2));
  for (let before = ""; before !== code;) {
    before = code;
    // An object without comments and without another object over several lines in it.
    code = code.replace(/^(.*)\{\n((?:(?!.*(?:\/\*|\*\/|\{$)| *\}).*\n)+) *\}(.*)$/gm, (all, start: string, body: string, end: string) => {
      const line = `${start}{ ${body.trim().replace(/\n\s*/g, " ").replace(/;$/, "")} }${end}`;
      return line.length <= 150 ? line : all;
    });
  }
  return [comment, code].filter(Boolean).join("\n");
}

// The text

const file = (name: string): string => readFileSync(join(DOCS, name), "utf8").trim();

/** reference.md by its headings; what is before the first one has "" as heading. */
function sections(): { heading: string; text: string }[] {
  const parts = [{ heading: "", text: "" }];
  let code = false;
  for (const line of file("reference.md").split("\n")) {
    if (line.startsWith("```")) code = !code;
    const heading = code ? undefined : /^##+ (.+)/.exec(line)?.[1];
    // A smaller heading that no topic has stays with the text above it.
    if (heading && (line.startsWith("## ") || TOPICS.some((t) => t.sections?.includes(heading)))) parts.push({ heading, text: `## ${heading}\n` });
    else if (code || !line.startsWith("# ")) parts.at(-1)!.text += `${line}\n`;
  }
  return parts;
}

/** The plugins in the node_modules folders from `cwd` upwards, each once, with the way to their README. */
function plugins(cwd: string): string[] {
  const found = new Map<string, string>(), list = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };
  for (let at = cwd, last = ""; at !== last; last = at, at = dirname(at)) {
    const dir = join(at, "node_modules");
    for (const entry of list(dir)) for (const name of entry.startsWith("@") ? list(join(dir, entry)).map((n) => `${entry}/${n}`) : [entry]) {
      if (!/(?:^|\/)meltor-plugin-/.test(name) || found.has(name)) continue;
      const readme = join(dir, name, "README.md");
      let version = "";
      try { version = ` ${(JSON.parse(readFileSync(join(dir, name, "package.json"), "utf8")) as { version: string }).version}`; } catch { /* half installed */ }
      found.set(name, `- ${name}${version}: ${existsSync(readme) ? relative(cwd, readme) : "it has no README"}`);
    }
  }
  return [...found.values()].sort();
}

/** What `meltor docs` prints: everything, or only the topics in `wanted`. `cwd`: where plugins are looked for. */
export function docs(wanted: readonly string[] = [], cwd = process.cwd()): string {
  const text = sections(), others = text.filter((s) => s.heading && !TOPICS.some((t) => t.sections?.includes(s.heading)))
    .map((s): Topic => ({ name: s.heading.toLowerCase().replace(/[^a-z0-9]+/g, "-"), about: s.heading, sections: [s.heading] }));
  const topics = [...TOPICS.slice(0, -1), ...others, ...TOPICS.slice(-1)], list = topics.map((t) => `- ${t.name}: ${t.about}`).join("\n");
  const unknown = wanted.find((w) => !topics.some((t) => t.name === w));
  if (unknown !== undefined) throw new MeltorError(`there is no topic "${unknown}". Topics of meltor docs:\n${list}`);

  const { all, parts } = types();
  const topicOf = (d: Declaration): string => (topics.find((t) => t.types?.includes(d.name))
    ?? topics.find((t) => t.modules?.some((m) => m === d.file || (m.endsWith("/") && d.file.startsWith(m)))))?.name ?? "api";
  const print = (t: Topic): string => {
    const blocks = text.filter((s) => t.sections?.includes(s.heading)).map((s) => s.text.trim()), code: string[] = [];
    if (t.name === "plugins") blocks.push(file("plugins.md").replace(/^# /, "## "));
    if (t.name === "craft") blocks.push(file("craft.md").replace(/^# /, "## "));
    if (t.name === "example") blocks.push(`## A complete video file\n\n\`\`\`ts\n${file("example.ts")}\n\`\`\``);
    const mine = all.filter((p) => topicOf(p.declaration) === t.name), inner = parts.filter((d) => topicOf(d) === t.name);
    for (const [first, ...more] of Map.groupBy(mine, (p) => `${p.path} ${p.inside}`).values()) {
      const { path, inside } = first!, one = [first!, ...more].find((p) => /^export declare (?:function|const)/.test(p.declaration.text)) ?? first!;
      code.push(inside ? `// import { ${inside} } from "${path}": ${inside}.${one.declaration.name}(...)` : `// from "${path}"`, ...[first!, ...more].map((p) => short(p.declaration)));
    }
    if (inner.length) code.push("// not exported, only parts of other types", ...new Set(inner.map(short)));
    if (code.length) blocks.push(`${blocks.length ? "### Types" : `## Types: ${t.about}`}\n\n\`\`\`ts\n${code.join("\n")}\n\`\`\``);
    if (wanted.length) {
      const elsewhere = Map.groupBy(new Set([...mine.map((p) => p.declaration), ...inner].flatMap(uses).filter((d) => !wanted.includes(topicOf(d)))), topicOf);
      if (elsewhere.size) blocks.push(`Types from other topics: ${[...elsewhere].map(([topic, ds]) => `${ds.map((d) => d.name).join(", ")} (${topic})`).join("; ")}.`);
    }
    return blocks.join("\n\n");
  };

  const installed = plugins(cwd), title = `# Meltor ${VERSION}`;
  const about = installed.length ? `Plugins installed here. Their options are only in their README:\n${installed.join("\n")}` : "No plugins (meltor-plugin-*) are installed here. The options of a plugin are in its README.";
  const whole = topics.map(print).join("\n\n");
  const blocks = wanted.length ? [title, ...topics.filter((t) => wanted.includes(t.name)).map(print), ...(wanted.includes("plugins") ? [about] : [])]
    : [`${title}: documentation of the installed version`, `All of it is ${Math.round(whole.length / 1000)},000 characters. If that is cut off, read it in parts: \`npx meltor docs <topic...>\`, with one or more of these topics:\n${list}`, about,
      `The same texts as files, where the links in them start: ${relative(cwd, DOCS) || "."}`, text[0]!.text.trim(), whole];
  return `${blocks.filter(Boolean).join("\n\n")}\n`;
}
