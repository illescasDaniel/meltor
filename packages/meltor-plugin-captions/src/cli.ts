#!/usr/bin/env node
import { parseArgs } from "node:util";
import { MeltorError, stoppable } from "@danielxir96/meltor";
import { remove, setup } from "meltor-plugin-speech";

const HELP = `meltor-plugin-captions: word-by-word captions from the voice of a video

  npx meltor-plugin-captions setup     install the speech model: 2.4 GB. Shows the size and asks first
  npx meltor-plugin-captions remove    delete it

  --small  the small model: 0.5 GB, a little less precise. Use it with captions(..., { model: "small" })
  --yes    don't ask

Captions of a voice that meltor-plugin-voice made need no speech model.
`;

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { small: { type: "boolean" }, yes: { type: "boolean" }, help: { type: "boolean", short: "h" } } }), [what, ...rest] = positionals;
  if (values.help || !what) { console.log(HELP); process.exitCode = values.help ? 0 : 2; }
  else if (rest.length || (what !== "setup" && what !== "remove")) throw new MeltorError(`${positionals.join(" ")}: expected setup or remove`);
  else if (what === "remove") await remove({ yes: !!values.yes });
  else {
    stoppable();
    await setup({ command: "meltor-plugin-captions", yes: !!values.yes, model: values.small ? "small" : "large" });
  }
} catch (e) {
  const known = e instanceof MeltorError || (e as { code?: string }).code?.startsWith("ERR_PARSE_ARGS");
  console.error(`error: ${known ? (e as Error).message : e instanceof Error ? e.stack : String(e)}`);
  process.exitCode = 1;
}
