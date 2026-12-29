#!/usr/bin/env node
import { parseArgs } from "node:util";
import type { SoundReport } from "./sound.ts";

const NODE = [22, 18] as const, HELP = `meltor: videos as code

  meltor <video.ts>                     render it (HLG or SDR, AV1, next to the file)
  meltor <video.ts> --preset youtube    HDR10 with an SDR look for normal screens (.mkv, needs color: "hlg")
  meltor <video.ts> --stills 2,8.5      PNGs of these seconds, no full render
  meltor <video.ts> --sheet             one labelled picture from every part between two cuts, 24 on a PNG
  meltor <video.ts> --check             find errors and list what would run
  meltor <video.ts> --clean             list finished clips it no longer uses; with --delete, delete them
  meltor <project.mlt>                  render an MLT/Shotcut project
  meltor <video.ts|project.mlt> --replace-sound <file> --out <new file>
                                        the picture of a finished render, copied, with the sound as it is now
  meltor setup                          install the video engine and the browser (fixed versions)
  meltor docs [topic...]                the documentation of this version, with all types; made for AI agents

  meltor sound <video.ts|project.mlt>   mix only the sound: loudness, peaks and the loudest moments; no file
  meltor verify <file>                  check a finished file: HDR tags and metadata, frames, sound, black, still and
                                        flashing parts
      [--project <file.mlt>] [--transfer hlg|pq|sdr] [--sdr-lut] [--hdr-metadata none] [--no-look]
  meltor sync <source> <file> <seconds> where in <source> the file's sound at that moment comes from
      [--expect <seconds>]
  meltor compare <seconds> <out.png> <file...>   the same moment of several files side by side

Output
  -o, --out <file>         default: the video file's name with .mp4, or .mkv with --preset youtube
  --overwrite              replace the output file, also the one of --mlt
  --cq <n>                 quality from 0 to 63 (hevc_nvenc: 51), lower is better (default 18, HDR10 24)
  --lufs <n>               loudness, -70 to 0 (default -14), "off" to leave it alone
  --peak <dBFS>            limit the sound's peaks where they would go higher (default -1), "off" for no limit;
                           with --lufs off there is none unless you give one
  --range <from>,<to>      render only this part, in seconds; not with --stills, --sheet and --mlt
  --mlt <file>             render the clips and write only the Shotcut/MLT project, under this name; not with --out
  --json                   with --check, sound and verify: the result as JSON; everything else goes to stderr

Clips
  --force [name,...]       render these clips again, or all of them
  --scenes <n>             scenes drawn at the same time (default: 2, or 1 when there is less memory free)
  --work <folder>          clips, logs and the project (default: .meltor next to the video file)

Final render
  --transfer hlg|pq        pq: HDR10 (--preset youtube is --transfer pq --sdr-lut default)
  --sdr-lut <what>         HDR10 in .mkv: "default", a .cube file (PQ BT.2020 to Rec.709) or "none"
  --hdr-metadata <what>    HDR10: "auto" (measured), "none" or PEAK,MAXCLL,MAXFALL in nits
  --vcodec <name>          av1_nvenc (default) or hevc_nvenc
  --hlg-vcodec, --hlg-cq   HDR10: encoder and quality (14) of the HLG file in between, where one is needed
  --abitrate <rate>        Opus, 6k to 512k (default 320k)
  --fresh                  render all of the picture again, also the pieces that didn't change since the last time
  --jobs <n>               renderers at the same time (default: as many as fit in the memory, at most 3)
  --memory-max <size>      for all of them together, and for the scenes (default 70 % of the available RAM, at most 20G);
                           at least 1G
  --decoder-threads <n>    per source file (default 2; 0: one per core, faster, more memory)
  --stall-seconds <n>      run a renderer again that makes no progress for this long, and stop at a scene in the
                           browser that gives no frame and no answer (default 180, 0: never)
  --retries <n>            how often (default 2)
  --no-look                don't look through the finished picture for black, still and flashing parts, which takes a while

Programs
  --engine <folder>        a melty folder instead of the installed one
  --browser <file>         a chrome-headless-shell or Chrome instead of the installed one
  MELTOR_GPU_LOCK=<file>   the lock file GPU jobs take (default: in $XDG_RUNTIME_DIR; "none": no lock)

  -h, --help and -v, --version
`;

/** Options that go with `meltor sound`, and the ones --replace-sound takes besides. The others are about the picture. */
const SOUND_OPTIONS = new Set(["json", "lufs", "peak", "range", "work", "engine", "memory-max", "decoder-threads"]), REPLACE_OPTIONS = new Set(["replace-sound", "out", "overwrite", "abitrate"]);

/** Something Meltor was asked to print could not be written, so the exit code is not 0. */
let unwritten = false;
const write = process.stdout.write.bind(process.stdout) as (text: string, done: (e?: NodeJS.ErrnoException | null) => void) => boolean;
/** Prints what the command is for, and waits until it is written. A reader that stops early, like head, is no error. */
const show = (text: string): Promise<void> => new Promise((done) => { write(text, (e) => { if (e && e.code !== "EPIPE") unwritten = true; done(); }); });

// A render goes on without its messages when nobody can read them any more: the terminal is closed, the pipe has ended, the disk is full.
let warned = false;
process.stdout.on("error", (e: NodeJS.ErrnoException) => {
  if (!warned && e.code === "ENOSPC") console.error("warning: the disk is full, so what Meltor prints is lost");
  warned = true;
});
process.stderr.on("error", () => {});

async function main(argv: string[]): Promise<number> {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  if (major < NODE[0] || (major === NODE[0] && minor < NODE[1])) {
    console.error(`meltor needs Node ${NODE.join(".")} or newer, which runs .ts files by itself; this is ${process.versions.node}`);
    return 1;
  }
  const { isSystemError, MeltorError, message } = await import("./errors.ts");
  // What a video file or a plugin prints doesn't belong to the result.
  if (argv.includes("--json")) process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
  try {
    // --force takes an optional value, which parseArgs doesn't know.
    // Nor does it take a negative number (--peak -1) without "=".
    const joined: string[] = [];
    for (const a of argv) if (/^-[\d.]/.test(a) && /^--[a-z-]+$/.test(joined.at(-1) ?? "")) joined.push(`${joined.pop()}=${a}`); else joined.push(a);
    const args = joined.map((a, i) => (a === "--force" && (joined[i + 1] === undefined || joined[i + 1]!.startsWith("-") || /\.[cm]?[jt]s$/.test(joined[i + 1]!)) ? "--force="
      : a === "--sdr-lut" && joined[0] === "verify" ? "--sdr-lut=default" : a)); // for `verify` it has no value
    const { values: o, positionals } = parseArgs({
      args, allowPositionals: true, options: {
        help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" }, out: { type: "string", short: "o" }, overwrite: { type: "boolean" },
        preset: { type: "string" }, stills: { type: "string" }, check: { type: "boolean" }, clean: { type: "boolean" }, delete: { type: "boolean" }, cq: { type: "string" }, lufs: { type: "string" }, mlt: { type: "string" },
        sheet: { type: "boolean" }, json: { type: "boolean" }, range: { type: "string" }, transfer: { type: "string" }, "sdr-lut": { type: "string" }, "hdr-metadata": { type: "string" }, vcodec: { type: "string" },
        "hlg-vcodec": { type: "string" }, "hlg-cq": { type: "string" }, abitrate: { type: "string" }, jobs: { type: "string" }, scenes: { type: "string" }, "memory-max": { type: "string" },
        "decoder-threads": { type: "string" }, peak: { type: "string" }, "replace-sound": { type: "string" }, "stall-seconds": { type: "string" }, retries: { type: "string" }, project: { type: "string" }, expect: { type: "string" },
        fresh: { type: "boolean" }, "no-look": { type: "boolean" }, force: { type: "string" }, work: { type: "string" }, engine: { type: "string" }, browser: { type: "string" },
      },
    });
    if (o.help || (!positionals.length && !o.version)) { await show(`${HELP}\n`); return o.help ? 0 : 2; }
    if (o.version) { console.log((await import("./version.ts")).VERSION); return 0; }
    const [first, ...rest] = positionals as [string, ...string[]], log = (l: string) => (o.json ? console.error(l) : console.log(l)), result = (x: object) => void show(`${JSON.stringify(x, undefined, 2)}\n`);
    if (o.json && !(first === "sound" || first === "verify" || (o.check && !o.stills && !o.sheet))) throw new MeltorError("--json goes with --check, meltor sound and meltor verify");
    const number = (name: string, v: string): number => { if (!v.trim() || !Number.isFinite(Number(v))) throw new MeltorError(`--${name} ${v}: expected a number`); return Number(v); };
    const optional = (name: "cq" | "hlg-cq" | "jobs" | "scenes" | "decoder-threads" | "stall-seconds" | "retries" | "expect"): number | undefined => (o[name] === undefined ? undefined : number(name, o[name]));
    const orOff = (name: "lufs" | "peak"): number | null | undefined => (o[name] === undefined ? undefined : o[name] === "off" ? null : number(name, o[name]));
    if (first === "docs") {
      await show((await import("./docs.ts")).docs(rest));
      return 0;
    }
    if (first === "verify" || first === "sync" || first === "compare") {
      const { findEngine } = await import("./engine.ts"), { compare, soundSource, verify } = await import("./verify.ts"), engine = findEngine(o.engine);
      if (first === "verify") {
        if (rest.length !== 1) throw new MeltorError("meltor verify <file>");
        const transfer = o.transfer as "hlg" | "pq" | "sdr" | undefined, info = o.project ? (await (await import("./render.ts")).readProject(o.project)).info : undefined;
        if (transfer !== undefined && !["hlg", "pq", "sdr"].includes(transfer)) throw new MeltorError(`--transfer ${transfer}: expected hlg, pq or sdr`);
        const { found, problems, warnings, look } = await verify(engine, rest[0]!, { look: !o["no-look"], transfer, project: info, lut: o["sdr-lut"] !== undefined, metadata: o["hdr-metadata"] !== "none" });
        if (o.json) { result({ ok: !problems.length, found, problems, warnings, ...(look ? { look } : {}) }); return problems.length ? 1 : 0; }
        for (const f of found) log(f);
        for (const w of warnings) log(`warning: ${w}`);
        for (const p of problems) log(`PROBLEM: ${p}`);
        log(problems.length ? `${problems.length} problem${problems.length > 1 ? "s" : ""}` : "OK");
        return problems.length ? 1 : 0;
      }
      if (first === "sync") {
        if (rest.length !== 3) throw new MeltorError("meltor sync <source> <file> <seconds> [--expect <seconds>]");
        const at = number("seconds", rest[2]!), expect = optional("expect"), { time, likeness, others } = await soundSource(engine, rest[0]!, rest[1]!, at, undefined, expect), off = expect === undefined ? 0 : (time - expect) * 1000;
        log(`${at} s in the file is ${time.toFixed(4)} s in the source (likeness ${likeness.toFixed(3)})${expect === undefined ? "" : `, ${off >= 0 ? "+" : ""}${off.toFixed(1)} ms: ${Math.abs(off) < 5 ? "OK" : "OUT OF SYNC"}`}`);
        if (others.length) log(`warning: it is as much like ${others.length} other place${others.length > 1 ? "s" : ""}, such as ${others[0]!.toFixed(4)} s${expect === undefined ? ". --expect chooses the closest one" : "; this is the closest one to --expect"}`);
        return Math.abs(off) < 5 ? 0 : 1;
      }
      if (rest.length < 3) throw new MeltorError("meltor compare <seconds> <out.png> <file...>");
      await compare(engine, rest.slice(2), number("seconds", rest[0]!), rest[1]!);
      log(rest[1]!);
      return 0;
    }
    const sound = first === "sound", input = sound ? rest.shift() : first;
    if (!input) throw new MeltorError("meltor sound <video.ts | project.mlt>");
    if (rest.length) throw new MeltorError(`one video file at a time (got ${[input, ...rest].join(", ")})`);
    if (sound || o["replace-sound"] !== undefined) {
      const wrong = Object.keys(o).filter((k) => !SOUND_OPTIONS.has(k) && (sound || !REPLACE_OPTIONS.has(k)));
      if (wrong.length) throw new MeltorError(`${wrong.map((k) => `--${k}`).join(", ")}: not for ${sound ? "meltor sound, which only measures" : "--replace-sound, which copies the picture as it is"}`);
    }
    if (first === "setup") {
      const { setupBrowser, setupEngine } = await import("./setup.ts");
      await setupEngine(console.log);
      await setupBrowser(console.log);
      return 0;
    }
    if (o.preset !== undefined && o.preset !== "youtube") throw new MeltorError(`--preset ${o.preset}: the only preset is youtube`);
    const { checkInput, checkProject, outputFile, renderProject, replacementFile, Run, spareProject, withRange } = await import("./run.ts"), { describeReport, measureSound, replaceSound } = await import("./sound.ts"), { checkSettings, YOUTUBE } = await import("./render.ts");
    const range = o.range?.split(",").map((s) => number("range", s));
    if (range && !(range.length === 2 && range[0]! >= 0 && range[1]! > range[0]!)) throw new MeltorError(`--range ${o.range}: expected two moments in seconds, such as 10,20`);
    const scenes = optional("scenes");
    if (scenes !== undefined && !(Number.isInteger(scenes) && scenes > 0)) throw new MeltorError(`--scenes ${scenes}: expected a whole number above 0`);
    const options = {
      ...(o.out ? { out: o.out } : {}), ...(o.work ? { work: o.work } : {}), ...(o.engine ? { engine: o.engine } : {}), ...(o.browser ? { browser: o.browser } : {}),
      ...(o.force === undefined ? {} : { force: o.force ? o.force.split(",") : true as const }), overwrite: !!o.overwrite, look: !o["no-look"], scenes, capMemory: true, ...(range ? { range: [range[0]!, range[1]!] as const } : {}),
      render: {
        ...(o.preset ? YOUTUBE : {}), ...(o.transfer ? { transfer: o.transfer as "hlg" | "pq" } : {}), ...(o["sdr-lut"] ? { sdrLut: o["sdr-lut"] } : {}), hdrMetadata: o["hdr-metadata"], vcodec: o.vcodec, cq: optional("cq"),
        hlgVcodec: o["hlg-vcodec"], hlgCq: optional("hlg-cq"), abitrate: o.abitrate, lufs: orOff("lufs"), peak: orOff("peak"), jobs: optional("jobs"),
        memoryMax: o["memory-max"], decoderThreads: optional("decoder-threads"), stallSeconds: optional("stall-seconds"), retries: optional("retries"), reuse: !o.fresh,
      },
    };
    checkSettings(options.render);
    if (range && (o.stills !== undefined || o.sheet)) throw new MeltorError(o.sheet ? "--sheet shows the whole video, so it takes no --range" : "--stills has its own moments, so it takes no --range");
    if (o.mlt !== undefined && o.out !== undefined) throw new MeltorError("--mlt writes only the project, under the name after it. Leave out --out, or leave out --mlt to render the video");
    if (o.mlt !== undefined && range) throw new MeltorError("--mlt writes the project of the whole video, so it takes no --range");
    if (o.mlt === "") throw new MeltorError("--mlt: give the project a name, such as video.mlt");
    if (o.delete && !o.clean) throw new MeltorError("--delete goes with --clean");
    if (o.clean && (o.check || o.stills !== undefined || o.sheet || o.mlt || o.force !== undefined)) throw new MeltorError("--clean goes with --delete and --work only");
    const old = o["replace-sound"], print = (r: SoundReport) => { if (o.json) result(r); else for (const l of describeReport(r)) log(l); };
    if (/\.mlt$/i.test(input)) {
      if (o.clean) throw new MeltorError("--clean is for video files, not for an .mlt project");
      const [{ findEngine }, { folderLock, gpuLock }, path] = [await import("./engine.ts"), await import("./lock.ts"), await import("node:path")], engine = findEngine(o.engine);
      if (o.stills !== undefined || o.sheet || o.mlt || o.force !== undefined) throw new MeltorError("--stills, --sheet, --mlt and --force are for video files, not for an .mlt project");
      const file = path.resolve(input), work = o.work ? path.resolve(o.work) : path.join(path.dirname(file), ".meltor");
      checkInput(file);
      const warnings: string[] = [], warn = (w: string) => { warnings.push(w.replace(/^warning: /, "")); log(w); };
      await checkProject(engine, file, warn, sound || old !== undefined ? { files: "heard" } : {});
      if (o.check) await withRange(file, options.render, options.range, warn);
      if (o.check) { if (o.json) result({ warnings }); else log("no errors"); return 0; }
      if (sound) { print(await measureSound(engine, file, await withRange(file, options.render, options.range, log), work)); return 0; }
      if (old !== undefined) {
        const from = path.resolve(old), out = await replacementFile(file, from, options);
        await spareProject(file, out);
        await replaceSound(engine, file, from, out, await withRange(file, options.render, options.range, log), work, log);
        log(`done: ${out}`);
        return 0;
      }
      const out = outputFile(file, options);
      await spareProject(file, out);
      const folder = await folderLock(work, log), lock = await gpuLock(log);
      try { log(`done: ${await renderProject(engine, file, out, path.join(work, "render", path.basename(file, ".mlt")), options.render, options.range, log, options.look, options.overwrite)}`); } finally { await lock.release(); await folder.release(); }
      return 0;
    }
    const run = new Run(input, { ...options, log });
    if (sound) print(await run.sound());
    else if (old !== undefined) await run.replaceSound(old);
    else if (o.clean) await run.clean(!!o.delete);
    else if (o.check) { const report = await run.check(); if (o.json) result(report); }
    else if (o.sheet) await run.sheet();
    else if (o.stills !== undefined) await run.stills(o.stills.split(/[\s,]+/).filter(Boolean).map((s) => number("stills", s)));
    else if (o.mlt) await run.project(o.mlt);
    else await run.render();
    return 0;
  } catch (e) {
    const known = (e as Error)?.name === "MeltorError" || isSystemError(e) || (e as { code?: string })?.code?.startsWith("ERR_PARSE_ARGS");
    if (argv.includes("--json")) await show(`${JSON.stringify({ error: message(e) }, undefined, 2)}\n`);
    console.error(`error: ${known ? message(e) : e instanceof Error ? e.stack : String(e)}`);
    return 1;
  }
}

// Stopping Meltor stops what it started; it then ends by itself, with the GPU lock freed last.
let stopped = 0;
for (const [signal, n] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) process.on(signal, () => {
  stopped ||= n;
  void import("./process.ts").then(({ isStopping, stopAll }) => {
    if (isStopping()) process.exit(stopped);
    console.error("stopping (once more to stop at once)");
    stopAll();
    setTimeout(() => process.exit(stopped), 15_000).unref();
  });
});
const code = await main(process.argv.slice(2));
await new Promise((done) => { setImmediate(done); }); // the last write may still have an error
process.exit(code ? stopped || code : Number(unwritten));
