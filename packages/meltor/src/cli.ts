#!/usr/bin/env node
import { parseArgs } from "node:util";

const NODE = [22, 18] as const, HELP = `meltor: videos as code

  meltor <video.ts>                     render it (HLG or SDR, AV1, next to the file)
  meltor <video.ts> --preset youtube    HDR10 with an SDR look for normal screens (.mkv, needs color: "hlg")
  meltor <video.ts> --stills 2,8.5      PNGs of these seconds, no full render
  meltor <video.ts> --check             find errors and list what would run
  meltor setup                          install the video engine and the browser (fixed versions)

Output
  -o, --out <file>         default: the video file's name with .mp4, or .mkv with --preset youtube
  --overwrite              replace the output file
  --cq <n>                 quality, lower is better (default 18)
  --lufs <n>               loudness (default -14), "off" to leave it alone
  --mlt <file>             render the clips and write only the Shotcut/MLT project

Clips
  --force [name,...]       render these clips again, or all of them
  --work <folder>          clips, logs and the project (default: .meltor next to the video file)

Programs
  --engine <folder>        a melty folder instead of the installed one
  --browser <file>         a chrome-headless-shell or Chrome instead of the installed one
  MELTOR_GPU_LOCK=<file>   the lock file GPU jobs take (default: in $XDG_RUNTIME_DIR; "none": no lock)
`;

async function main(argv: string[]): Promise<number> {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  if (major < NODE[0] || (major === NODE[0] && minor < NODE[1])) {
    console.error(`meltor needs Node ${NODE.join(".")} or newer, which runs .ts files by itself; this is ${process.versions.node}`);
    return 1;
  }
  const { MeltorError, message } = await import("./errors.ts");
  try {
    // --force takes an optional value, which parseArgs doesn't know.
    const args = argv.map((a, i) => (a === "--force" && (argv[i + 1] === undefined || argv[i + 1]!.startsWith("-") || /\.[cm]?[jt]s$/.test(argv[i + 1]!)) ? "--force=" : a));
    const { values: o, positionals } = parseArgs({
      args, allowPositionals: true, options: {
        help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" }, out: { type: "string", short: "o" }, overwrite: { type: "boolean" },
        preset: { type: "string" }, stills: { type: "string" }, check: { type: "boolean" }, cq: { type: "string" }, lufs: { type: "string" }, mlt: { type: "string" },
        force: { type: "string" }, work: { type: "string" }, engine: { type: "string" }, browser: { type: "string" },
      },
    });
    if (o.help || (!positionals.length && !o.version)) { console.log(HELP); return o.help ? 0 : 2; }
    if (o.version) { console.log((await import("./version.ts")).VERSION); return 0; }
    if (positionals.length > 1) throw new MeltorError(`one video file at a time (got ${positionals.join(", ")})`);
    if (positionals[0] === "setup") {
      const { setupBrowser, setupEngine } = await import("./setup.ts"), { setupPymlt } = await import("./pymlt.ts");
      await setupEngine(console.log);
      await setupBrowser(console.log);
      await setupPymlt(console.log);
      return 0;
    }
    if (o.preset !== undefined && o.preset !== "youtube") throw new MeltorError(`--preset ${o.preset}: the only preset is youtube`);
    const number = (name: string, v: string): string => { if (!v.trim() || !Number.isFinite(Number(v))) throw new MeltorError(`--${name} ${v}: expected a number`); return v; };
    const { Run } = await import("./run.ts");
    const run = new Run(positionals[0]!, {
      ...(o.out ? { out: o.out } : {}), ...(o.work ? { work: o.work } : {}), ...(o.engine ? { engine: o.engine } : {}), ...(o.browser ? { browser: o.browser } : {}),
      ...(o.force === undefined ? {} : { force: o.force ? o.force.split(",") : true as const }), overwrite: !!o.overwrite,
      render: { youtube: o.preset === "youtube", args: [...(o.cq ? ["--cq", number("cq", o.cq)] : []), ...(o.lufs ? ["--lufs", o.lufs === "off" ? "nan" : number("lufs", o.lufs)] : [])] },
    });
    if (o.check) await run.check();
    else if (o.stills !== undefined) await run.stills(o.stills.split(/[\s,]+/).filter(Boolean).map((s) => Number(number("stills", s))));
    else if (o.mlt) await run.project(o.mlt);
    else await run.render();
    return 0;
  } catch (e) {
    const known = e instanceof MeltorError || (e as { code?: string })?.code?.startsWith("ERR_PARSE_ARGS");
    console.error(`error: ${known ? message(e) : e instanceof Error ? e.stack : String(e)}`);
    return 1;
  }
}

process.exit(await main(process.argv.slice(2)));
