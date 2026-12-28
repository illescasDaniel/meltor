/** `meltor docs`: nothing public is missing, by what the TypeScript compiler finds, and it works from the npm package, offline. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Node, SyntaxKind as K } from "typescript/ast";
import { API } from "typescript/sync";
import type { Clip, RenderContext } from "../src/clip.ts";
import { docs } from "../src/docs.ts";
import { type Engine, findEngine } from "../src/engine.ts";
import * as filters from "../src/filters.ts";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url)), ROOT = join(PACKAGE, "../.."), CLI = join(PACKAGE, "dist/cli.js");
let dir = "", engine: Engine | undefined;
try { engine = findEngine(); } catch { /* the test that needs it is skipped */ }
before(() => { dir = mkdtempSync(join(tmpdir(), "meltor-docs-")); });
after(() => rmSync(dir, { recursive: true, force: true }));

test("the example of a plugin counts from its number to 1, a second each", { skip: engine ? false : "needs the engine of meltor setup" }, async () => {
  const code = /```ts\n(.*?)```/s.exec(readFileSync(join(ROOT, "docs/plugins.md"), "utf8"))![1]!, file = join(dir, "countdown.ts"), out = join(dir, "countdown.mkv");
  writeFileSync(file, code.replaceAll("@danielxir96/meltor", new URL("../dist/index.js", import.meta.url).href));
  const { countdown } = await import(file) as { countdown(from: number): Clip };
  await countdown(3).render(out, { engine: engine!, output: { width: 160, height: 90 } } as unknown as RenderContext);
  const pictures = execFileSync(engine!.ffmpeg, ["-v", "error", "-i", out, "-f", "framemd5", "-"], { encoding: "utf8" }).split("\n").filter((l) => /^0,/.test(l)).map((l) => l.split(",").at(-1));
  assert.deepEqual([pictures.length, pictures.flatMap((p, i) => (p === pictures[i - 1] ? [] : [i]))], [90, [0, 30, 60]]);
});

interface Named { name: string; members: string[]; exported: boolean }

/** What the entry points export, and Meltor's own types those are made of, with the names of all members and options. */
function publicTypes(): Named[] {
  const api = new API({ cwd: ROOT }), found = new Map<string, Named>();
  try {
    const { program, checker } = api.createSnapshot({ openProjects: [join(PACKAGE, "tsconfig.json")] }).getProjects()[0]!;
    type Sym = ReturnType<typeof checker.getAliasedSymbol>;
    const visit = (symbol: Sym, exported: boolean): void => {
      for (const handle of symbol.declarations) {
        const node = handle.resolve() as Node, file = node.getSourceFile().fileName, key = `${file} ${symbol.name}`;
        if (!file.startsWith(join(PACKAGE, "src/")) || node.kind === K.TypeParameter || found.has(key)) continue;
        if (node.kind === K.SourceFile) { for (const s of symbol.getExports().values()) visit(alias(s), true); continue; } // export * as filters
        const members: string[] = [];
        found.set(key, { name: symbol.name, members, exported });
        const walk = (n: Node): void => {
          if (n.kind === K.Block || (n as { modifiers?: Node[] }).modifiers?.some((m) => m.kind === K.PrivateKeyword)) return;
          const name = (n as { name?: Node }).name;
          if (name && n !== node && [K.PropertySignature, K.MethodSignature, K.PropertyDeclaration, K.MethodDeclaration, K.GetAccessor, K.BindingElement].includes(n.kind)) {
            if (name.kind === K.PrivateIdentifier) return;
            members.push(name.getText().replace(/^"|"$/g, ""));
          }
          const type = n.kind === K.TypeReference ? (n as unknown as { typeName: Node }).typeName : n.kind === K.ExpressionWithTypeArguments ? (n as unknown as { expression: Node }).expression : undefined;
          const used = type && checker.getSymbolAtLocation(type);
          if (used) visit(alias(used), false);
          // Of a function or a constant only its signature: what is inside is nobody's business.
          n.forEachChild((c) => { if (!isBody(n, c)) walk(c); });
        };
        walk(node);
      }
    };
    const alias = (s: Sym): Sym => (s.declarations.some((d) => d.kind === K.ExportSpecifier || d.kind === K.ImportSpecifier || d.kind === K.NamespaceExport) ? checker.getAliasedSymbol(s) : s);
    const isBody = (parent: Node, child: Node): boolean => (parent.kind === K.ArrowFunction && (parent as unknown as { body: Node }).body === child)
      || ((parent.kind === K.VariableDeclaration || parent.kind === K.PropertyDeclaration || parent.kind === K.BindingElement || parent.kind === K.Parameter) && (parent as unknown as { initializer?: Node }).initializer === child && child.kind !== K.ArrowFunction);
    const { exports } = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8")) as { exports: Record<string, string | { types: string }> };
    for (const e of Object.values(exports)) if (typeof e === "object") {
      const source = program.getSourceFile(join(PACKAGE, e.types.replace("dist/", "src/").replace(".d.ts", ".ts")))!;
      for (const s of checker.getSymbolAtLocation(source)!.getExports().values()) visit(alias(s), true);
    }
  } finally { api.close(); }
  return [...found.values()];
}

/** The declaration of a name in the documentation, up to the next one. */
const declared = (text: string, name: string): string[] => [...text.matchAll(new RegExp(`^(?:interface|type|class|function|const) ${name}\\b[^]*?(?=^(?:interface|type|class|function|const|/\\*\\*|//|\`\`\`))`, "gm"))].map((m) => m[0]);
const missing = (types: Named[], text: string): string[] => types.flatMap(({ name, members }) => {
  const at = declared(text, name).join("\n");
  return at ? members.filter((m) => !new RegExp(`(?<![\\w$])${m}"?\\s*[?(:<,}]`).test(at)).map((m) => `${name}.${m}`) : [name];
});

test("every public export, method and option is in the documentation, once, and nothing private is", () => {
  const types = publicTypes(), text = docs(), exports = types.filter((t) => t.exported);
  assert.deepEqual(missing(types, text), []);
  // The list itself has to be real: these come from every corner of it.
  const has = (n: string, m?: string) => types.some((t) => t.name === n && (!m || t.members.includes(m)));
  for (const [n, m] of [["AddOptions", "hold"], ["Builder", "voice"], ["VoiceOptions", "fadeIn"], ["rect", "distort"], ["dropShadow", "radius"], ["Run", "stills"], ["Clip", "still"], ["SceneOptions", "publicDir"], ["measureSound"], ["TrackPlan", "items"]] as const) assert.ok(has(n, m), `${n}.${m}`);
  assert.deepEqual(exports.filter((t) => declared(text, t.name).length !== 1).map((t) => t.name), []);
  assert.doesNotMatch(text, /#private|^\s+(?:private|protected) |^\s*(?:export|declare) (?!default|function countdown)/m);
  // The check sees it when something is gone.
  assert.deepEqual(missing(types, text.replace(/^ {2}hold\?.*\n/m, "").replace(/^const saturation.*\n/m, "")), ["AddOptions.hold", "saturation"]);
});

test("reference.md alone has every option of a video file and of the command", () => {
  const text = readFileSync(join(ROOT, "docs/reference.md"), "utf8"), types = publicTypes(), code = [...text.replace(/^```[^]*?^```/gm, "").matchAll(/`([^`]+)`/g)].map((m) => m[1]).join("\n");
  const names = types.filter((t) => ["VideoSettings", "AddOptions", "Builder", "VoiceCut", "VoiceOptions"].includes(t.name)).flatMap((t) => t.members);
  assert.deepEqual([...names.filter((n) => !new RegExp(`(?:^|^v\\.|\\{ |, )${n}\\b`, "m").test(code)), ...Object.keys(filters).filter((n) => !new RegExp(`^${n}\\(`, "m").test(code))], []);
  const help = execFileSync("node", [CLI, "--help"], { encoding: "utf8" }).trimEnd();
  assert.ok(text.includes(`\`\`\`text\n${help}\n\`\`\``), "the block under Command in docs/reference.md is not what `meltor --help` prints: copy it");
  // Options the command takes and doesn't tell.
  const options = [.../^ {8}(help: \{[^]*?)^ {6}\},$/m.exec(readFileSync(join(PACKAGE, "src/cli.ts"), "utf8"))![1]!.matchAll(/"?([\w-]+)"?: \{ type/g)].map((m) => m[1]!);
  assert.ok(options.length > 25);
  assert.deepEqual(options.filter((o) => !new RegExp(`--${o}(?![\\w-])`).test(help)), []);
});

test("topics: each prints its part, together they are everything, a wrong one lists them", () => {
  const all = docs(), topics = [...all.matchAll(/^- ([\w-]+): (?!.*README)/gm)].map((m) => m[1]!);
  assert.deepEqual(topics, ["video", "filters", "render", "command", "sound", "files", "api", "plugins", "craft", "example"]);
  const parts = topics.map((t) => docs([t]));
  for (const line of all.slice(all.indexOf("\n## ")).split("\n")) assert.ok(parts.some((p) => p.includes(line)), line);
  assert.match(docs(["filters"]), /function rect\(/);
  assert.doesNotMatch(docs(["filters"]), /interface AddOptions/);
  assert.match(docs(["video"]), /Types from other topics: .*Filter.* \(filters\)/);
  assert.throws(() => docs(["filter"]), /no topic "filter"[^]*- filters: /);
  assert.ok(docs().startsWith(`# Meltor ${(JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8")) as { version: string }).version}`));
});

test("the example passes --check", { skip: engine ? false : "the engine is not installed (meltor setup)" }, () => {
  const media = join(dir, "example/media"), ffmpeg = (...args: string[]) => execFileSync(engine!.ffmpeg, ["-v", "error", "-nostdin", ...args], { stdio: "pipe" });
  mkdirSync(media, { recursive: true });
  mkdirSync(join(dir, "example/node_modules/@danielxir96"), { recursive: true });
  symlinkSync(PACKAGE, join(dir, "example/node_modules/@danielxir96/meltor"));
  cpSync(join(ROOT, "docs/example.ts"), join(dir, "example/video.ts"));
  for (const name of ["camera.mp4", "screen.mp4"]) ffmpeg("-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=11", "-f", "lavfi", "-i", "sine=d=11:r=48000", "-c:v", "libsvtav1", "-preset", "12", "-pix_fmt", "yuv420p", "-c:a", "libopus", join(media, name));
  ffmpeg("-f", "lavfi", "-i", "color=red:s=320x180", "-frames:v", "1", join(media, "end.png"));
  ffmpeg("-f", "lavfi", "-i", "sine=d=13:r=48000", join(media, "music.wav"));
  const { status, stdout, stderr } = spawnSync("node", [CLI, "video.ts", "--check"], { cwd: join(dir, "example"), encoding: "utf8" });
  assert.equal(status, 0, stdout + stderr);
  assert.match(stdout, /no errors/);
});

test("the npm package: installed in an empty folder, `meltor docs` is complete, without network, and its links work", () => {
  const npm = (cwd: string, ...args: string[]) => execFileSync("npm", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, npm_config_cache: join(dir, "cache"), npm_config_update_notifier: "false" } });
  npm(PACKAGE, "pack", "--silent", "--pack-destination", dir);
  const tarball = readdirSync(dir).find((f) => f.endsWith(".tgz"))!, app = join(dir, "app");
  // The two dependencies are empty here: the registry isn't needed, and neither are they for this.
  const empty = Object.fromEntries(["esbuild", "yaml"].map((name) => {
    mkdirSync(join(dir, "empty", name), { recursive: true });
    writeFileSync(join(dir, "empty", name, "package.json"), JSON.stringify({ name, version: "99.0.0" }));
    return [name, `file:${join(dir, "empty", name)}`];
  }));
  mkdirSync(app);
  writeFileSync(join(app, "package.json"), JSON.stringify({ private: true, dependencies: empty, overrides: Object.fromEntries(Object.keys(empty).map((n) => [n, `$${n}`])) }));
  npm(app, "install", "--offline", "--no-audit", "--no-fund", join(dir, tarball));

  // Any connection or name lookup fails, and says so.
  const guard = join(dir, "no-network.mjs");
  writeFileSync(guard, `import net from "node:net"; import dns from "node:dns"; import dgram from "node:dgram"; import { syncBuiltinESMExports } from "node:module";
const no = () => { process.stderr.write("NETWORK\\n"); process.exit(9); };
net.Socket.prototype.connect = no; dns.lookup = no; dns.promises.lookup = no; dgram.createSocket = no; syncBuiltinESMExports();`);
  const run = (...args: string[]) => spawnSync(join(app, "node_modules/.bin/meltor"), args, { cwd: app, encoding: "utf8", maxBuffer: 1e8, env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: join(dir, "home"), NODE_OPTIONS: `--import=${guard}` } });
  const control = spawnSync(process.execPath, ["-e", "fetch('http://127.0.0.1:8123')"], { encoding: "utf8", env: { NODE_OPTIONS: `--import=${guard}` } });
  assert.equal(control.status, 9, "the guard against network calls doesn't work");
  const { status, stdout, stderr } = run("docs");
  assert.equal(status, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(missing(publicTypes(), stdout), []);
  assert.match(stdout, /No plugins \(meltor-plugin-\*\) are installed here/);
  assert.ok(stdout.trimEnd().endsWith("```"), "cut off");
  const body = (s: string) => s.slice(s.indexOf("\n## ")).replace(/\]\([^)]*\)/g, "]"); // the links differ
  assert.equal(body(stdout), body(docs()));
  assert.equal(run("docs", "nothing").status, 1);

  // A plugin's README, and a pipe whose reader is slow or leaves early.
  mkdirSync(join(app, "node_modules/meltor-plugin-x"));
  writeFileSync(join(app, "node_modules/meltor-plugin-x/package.json"), JSON.stringify({ version: "1.2.3" }));
  writeFileSync(join(app, "node_modules/meltor-plugin-x/README.md"), "# x\n");
  assert.match(run("docs").stdout, /^- meltor-plugin-x 1\.2\.3: node_modules\/meltor-plugin-x\/README\.md$/m);
  const pipe = (command: string) => spawnSync("bash", ["-o", "pipefail", "-c", command], { cwd: app, encoding: "utf8" });
  assert.equal(pipe("node_modules/.bin/meltor docs video | (sleep 0.3; wc -c)").stdout.trim(), String(Buffer.byteLength(run("docs", "video").stdout)));
  assert.deepEqual([pipe("node_modules/.bin/meltor docs | head -1").status, pipe("node_modules/.bin/meltor docs | head -1").stderr], [0, ""]);

  const installed = join(app, "node_modules/@danielxir96/meltor"), slug = (h: string) => h.toLowerCase().replace(/[^\w\- ]/g, "").replaceAll(" ", "-");
  const anchors = (file: string) => [...readFileSync(file, "utf8").matchAll(/^#+ (.+)$/gm)].map((m) => slug(m[1]!));
  let checked = 0;
  for (const name of ["README.md", "docs/reference.md", "docs/plugins.md", "docs/craft.md"]) for (const m of readFileSync(join(installed, name), "utf8").matchAll(/\]\(([^)]+)\)|(?:href|src)="([^"]+)"/g)) {
    const link = (m[1] ?? m[2])!, own = /^https:\/\/(?:raw\.githubusercontent\.com\/illescasDaniel\/meltor\/main|github\.com\/illescasDaniel\/meltor\/(?:blob|tree)\/main)\/([^#]*)(?:#(.*))?$/.exec(link);
    if (/^https?:/.test(link) && !own) continue;
    const [path = "", hash] = own ? [own[1], own[2]] : link.split("#"), file = own ? join(ROOT, path) : path ? join(installed, dirname(name), path) : join(installed, name);
    assert.ok(existsSync(file), `${name}: ${link}`);
    if (hash) assert.ok(anchors(file).includes(hash), `${name}: ${link}`);
    checked++;
  }
  assert.ok(checked > 15);
});
