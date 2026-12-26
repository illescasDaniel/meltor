#!/usr/bin/env node
import { pythonCommand } from "@danielxir96/meltor/python";
import { tools } from "./setup.ts";

const HELP = `meltor-plugin-talking-head: a real take of you, whose mouth says another sound

  npx meltor-plugin-talking-head setup     install the models and their Python: about 18 GB to download, 15 GB on disk.
                                           With the voice plugin installed, 4 GB less to download and 7 GB less on disk.
                                           Shows the sizes and asks first. Run it again after an interruption: it goes on
  npx meltor-plugin-talking-head remove    delete all of that

  --yes    don't ask
`;

await pythonCommand(tools, HELP);
