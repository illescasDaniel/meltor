#!/usr/bin/env node
import { parseArgs } from "node:util";
import { MeltorError } from "@danielxir96/meltor";
import { remove, setup, stop } from "./setup.ts";

const HELP = `meltor-plugin-voice: narration from text, in a voice cloned from a recording

  npx meltor-plugin-voice setup     install the model and its Python: about 10 GB to download, 13 GB on disk.
                                    Shows the sizes and asks first. Run it again after an interruption: it goes on
  npx meltor-plugin-voice remove    delete all of that

  --yes    don't ask
`;

for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) process.once(signal, () => {
  stop();
  console.error("\nstopped. Run it again to go on");
  process.exit(code);
});

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { yes: { type: "boolean" }, help: { type: "boolean", short: "h" } } }), [what, ...rest] = positionals;
  if (values.help || !what) { console.log(HELP); process.exitCode = values.help ? 0 : 2; }
  else if (rest.length || (what !== "setup" && what !== "remove")) throw new MeltorError(`${positionals.join(" ")}: expected setup or remove`);
  else await (what === "setup" ? setup : remove)({ yes: !!values.yes });
} catch (e) {
  const known = e instanceof MeltorError || (e as { code?: string }).code?.startsWith("ERR_PARSE_ARGS");
  console.error(`error: ${known ? (e as Error).message : e instanceof Error ? e.stack : String(e)}`);
  process.exitCode = 1;
}
