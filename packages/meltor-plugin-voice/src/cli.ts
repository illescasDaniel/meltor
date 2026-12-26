#!/usr/bin/env node
import { pythonCommand } from "@danielxir96/meltor/python";
import { tools } from "./setup.ts";

const HELP = `meltor-plugin-voice: narration from text, in a voice cloned from a recording

  npx meltor-plugin-voice setup     install the model and its Python: about 10 GB to download, 13 GB on disk.
                                    Shows the sizes and asks first. Run it again after an interruption: it goes on
  npx meltor-plugin-voice remove    delete all of that

  --yes    don't ask
`;

await pythonCommand(tools, HELP);
