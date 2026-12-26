// Builds the website into _site: `node site/build.mjs`, or `node site/build.mjs --serve` to look at it on port 4173.
// The code panel and the timeline come from film/video.ts itself, llms.txt from the documentation. Run `npm run build` first.
import { cpSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { plugins } from "./plugins.mjs";
import film from "./film/video.ts";

const HERE = import.meta.dirname, ROOT = join(HERE, ".."), OUT = join(ROOT, "_site");
const read = (f) => readFileSync(join(ROOT, f), "utf8"), { version } = JSON.parse(read("packages/meltor/package.json"));
const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Colours for one language each: enough for the short pieces of code on the page. */
const LANGUAGES = {
  ts: [["c", /\/\/.*|\/\*\*?[^]*?\*\//], ["s", /"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/], ["k", /\bfrom(?=\s+["'])|\b(?:import|export|default|const|function|return|as|async|await|new|type)\b/], ["n", /\b\d[\d_.]*\b/], ["f", /\b[a-zA-Z]\w*(?=\()/]],
  py: [["c", /#.*/], ["s", /"(?:[^"\\]|\\.)*"/], ["k", /\b(?:from|import|class|def|return|for|in|with|as|self)\b/], ["n", /\b\d[\d_.]*\b/], ["f", /\b[a-zA-Z]\w*(?=\()/]],
  html: [["c", /<!--[^]*?-->/], ["s", /"[^"]*"/], ["k", /<\/?[a-z][\w-]*|@[a-z-]+/], ["n", /\b\d[\d.]*(?:px|s|%)?/], ["f", /\b[a-z-]+(?=: )/]],
  tape: [["s", /"[^"]*"/], ["k", /\b(?:Set|Type|Enter|Sleep|Hide|Show)\b/], ["n", /\b\d+(?:ms|s)?\b/]],
  sh: [["c", /(?<!\S)#.*/], ["k", /^(?:npm|npx|meltor)\b/m]],
};
function highlight(code, lang = "ts") {
  const rules = LANGUAGES[lang], all = new RegExp(rules.map(([, r]) => `(${r.source})`).join("|"), "gm");
  let out = "", at = 0;
  for (const m of code.matchAll(all)) {
    const kind = rules[m.slice(1).findIndex((x) => x !== undefined)][0];
    // Every line is closed by itself, so that a comment over several lines can be split later.
    out += escape(code.slice(at, m.index)) + m[0].split("\n").map((l) => `<i class="${kind}">${escape(l)}</i>`).join("\n");
    at = m.index + m[0].length;
  }
  return out + escape(code.slice(at));
}

// The film: every clip with its place on the timeline and its line in video.ts.
const { tracks } = await film.load(), source = read("site/film/video.ts").trimEnd(), lines = source.split("\n");
const lineOf = new Map();
{
  let track;
  const count = new Map();
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/v\.(?:track|audio)\("(\w+)"\)|\.add\(/g)) {
      if (m[1]) { track = m[1]; continue; }
      const n = count.get(track) ?? 0;
      count.set(track, n + 1);
      lineOf.set(`${track} ${n}`, i);
    }
  });
}
const clips = [];
for (const t of tracks) {
  let end = 0;
  t.items.forEach((item, i) => {
    const start = item.options.start ?? end, media = typeof item.source === "string", line = lineOf.get(`${t.name} ${i}`);
    if (line === undefined) throw new Error(`no line in video.ts for clip ${i + 1} of track "${t.name}": write every .add( by itself, on a line of its own`);
    end = +(start + (item.options.duration ?? item.source.estimate?.duration ?? NaN)).toFixed(2); // a sentence lasts about as long as guessed
    const plugin = media ? undefined : plugins.find((p) => item.source.plugin.startsWith(`${p.package} `));
    if (!media && !plugin) throw new Error(`${item.source.plugin} is not in plugins.mjs`);
    clips.push({ track: t.name, name: media ? item.source.replace(/^.*\//, "") : item.source.name, start, end, line, color: plugin?.color ?? "sound", kind: plugin?.name ?? "Sound" });
  });
}
const total = Math.max(...clips.map((c) => c.end || 0));
for (const c of clips) c.end ||= total;

const byLine = new Map(clips.map((c, i) => [c.line, i]));
const filmCode = highlight(source).split("\n").map((l, i) => {
  const id = byLine.get(i), c = clips[id];
  return c ? `<button type="button" class="line shot" data-clip="${id}" style="--c:var(--${c.color})" title="Go to second ${c.start}">${l}</button>` : `<span class="line">${l || " "}</span>`;
}).join("");

const peaks = JSON.parse(read("site/public/media/peaks.json")), wave = `M0 50 ${peaks.map((p, i) => `L${((i / (peaks.length - 1)) * 1000).toFixed(1)} ${(50 - p * 46).toFixed(1)}`).join(" ")} ${peaks.map((p, i) => [i, p]).reverse().map(([i, p]) => `L${((i / (peaks.length - 1)) * 1000).toFixed(1)} ${(50 + p * 46).toFixed(1)}`).join(" ")} Z`;
const rows = [...tracks.filter((t) => t.kind === "video").reverse(), ...tracks.filter((t) => t.kind !== "video")];
const timeline = rows.map((t) => `<div class="track"><span class="track-name">${t.name}</span><div class="lane">${clips.map((c, i) => [c, i]).filter(([c]) => c.track === t.name).map(([c, i]) =>
  `<button type="button" class="clip" data-clip="${i}" data-start="${c.start}" data-end="${c.end}" style="--c:var(--${c.color});left:${((c.start / total) * 100).toFixed(3)}%;width:${(((c.end - c.start) / total) * 100).toFixed(3)}%" aria-label="${c.name}, ${c.kind}, from second ${c.start} to ${c.end}">${c.color === "sound" ? `<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true"><path d="${wave}"/></svg>` : `<span>${c.name}</span>`}</button>`).join("")}</div></div>`).join("\n");
const legend = plugins.filter((p) => clips.some((c) => c.kind === p.name)).map((p) => `<li style="--c:var(--${p.color})">${p.name}</li>`).join("");

const loop = (p) => `<video class="loop" muted loop playsinline preload="none" poster="media/${p.clip}.webp" width="1280" height="720" aria-label="A clip made with ${p.name}"><source src="media/${p.clip}-av1.mp4" type='video/mp4; codecs="av01.0.08M.10"'><source src="media/${p.clip}.mp4" type="video/mp4"></video>`;
/** Sentences with a button each. Their words, and a picture after the last one, show up when they are said. */
const speech = () => {
  const samples = JSON.parse(read("site/voice/samples.json"));
  return `<div class="speech"><ol>${samples.map((s, i) => `
    <li><button type="button" class="round" data-speak="media/${s.file}" aria-label="Play sentence ${i + 1}">${ICON}</button><p>${s.words.map(([w, at], k) => { const word = `<span data-at="${at}">${escape(w)}</span>`; return i === samples.length - 1 && k === s.words.length - 1 ? `<b>${word} <img data-at="${at}" src="icon.svg" alt="" width="64" height="64"></b>` : word; }).join(" ")}</p></li>`).join("")}
  </ol><p class="made">AI-made speech in Daniel’s voice, with Daniel’s permission. Daniel is the author of Meltor.</p></div>`;
};
const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="i-play" d="M7 4.5v15l12.5-7.5z"/><path class="i-pause" d="M6 6h12v12H6z"/></svg>';

const pluginRows = plugins.map((p) => `<article class="plugin" style="--c:var(--${p.color})">
  ${p.sound ? speech() : loop(p)}
  <div class="plugin-text"><h3>${p.name}</h3><p>${escape(p.text)}</p>
  <pre class="code" tabindex="0" aria-label="${p.file}"><code>${highlight(p.code, p.lang)}</code></pre>
  <p class="more"><a href="https://www.npmjs.com/package/${p.package}">${p.package}</a></p></div>
</article>`).join("\n");

const blocks = { version, film: filmCode, timeline, total, legend, plugins: pluginRows };
const html = readFileSync(join(HERE, "index.html"), "utf8")
  .replace(/<pre data-lang="(\w+)">([^]*?)<\/pre>/g, (_, lang, code) => `<pre class="code" tabindex="0"><code>${highlight(code.trim().replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"), lang)}</code></pre>`)
  .replace(/\{\{(\w+)\}\}/g, (_, k) => { if (!(k in blocks)) throw new Error(`index.html: unknown {{${k}}}`); return blocks[k]; });

mkdirSync(OUT, { recursive: true });
cpSync(join(HERE, "public"), OUT, { recursive: true });
cpSync(join(ROOT, "assets/icon.svg"), join(OUT, "icon.svg"));
writeFileSync(join(OUT, "index.html"), html);

// Everything an agent needs in one file, with links that work from anywhere.
const GITHUB = "https://github.com/illescasDaniel/meltor/blob/main/";
const absolute = (md, dir) => md.replace(/\]\((?!https?:|#)([^)]+)\)/g, (_, p) => `](${new URL(p, `${GITHUB}${dir}`)})`);
const readme = read("README.md").replace(/<p align="center">[^]*?<\/p>\n+/g, "").replace(/<h1[^>]*>(.*?)<\/h1>/, "# $1");
writeFileSync(join(OUT, "llms.txt"), [absolute(readme, ""), ...["reference.md", "plugins.md"].map((f) => absolute(read(`docs/${f}`), "docs/")), `# A complete video.ts\n\nThe film on https://illescasdaniel.github.io/meltor/, ${total} seconds. Its scenes: ${GITHUB.replace("blob", "tree")}site/film/scenes\n\n\`\`\`ts\n${source}\n\`\`\`\n`].join("\n\n"));
console.log(`_site: ${clips.length} clips, ${total} s`);

if (process.argv.includes("--serve")) {
  const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".mp4": "video/mp4", ".m4a": "audio/mp4", ".webp": "image/webp", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };
  createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname), f = join(OUT, path.endsWith("/") ? `${path}index.html` : path); // join() keeps ".." inside _site
    if (!f.startsWith(OUT) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404).end("not found"); return; }
    // Seeking in a video needs byte ranges.
    const { size } = statSync(f), range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? ""), start = range ? Number(range[1]) : 0, end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(range ? 206 : 200, { "content-type": TYPES[extname(f)] ?? "application/octet-stream", "accept-ranges": "bytes", "cache-control": "no-store", "content-length": end - start + 1, ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}) });
    createReadStream(f, { start, end }).pipe(res);
  }).listen(4173, "127.0.0.1", () => console.log("http://localhost:4173"));
}
