# meltor-plugin-vhs

Terminal recordings as clips in a [Meltor](https://www.npmjs.com/package/@danielxir96/meltor) video, made by [VHS](https://github.com/charmbracelet/vhs) from `.tape` files.

```bash
npm install meltor-plugin-vhs
```

VHS itself must be [installed](https://github.com/charmbracelet/vhs#installation) and on `PATH`, with what it needs (`ffmpeg`; older versions also `ttyd`).

```ts
import { vhs } from "meltor-plugin-vhs";
v.track("main").add(vhs("./demo.tape", { inputs: ["./my-cli.js"] }), { start: 15 });
```

The recording gets the video's size and frame rate, unless the tape sets its own. `Output` lines in the tape are ignored.

The tape decides when Meltor records again, but **the commands in it can print something new while the tape is the same**. List the files they depend on in `inputs`, or record by hand with `meltor video.ts --force demo`.

| Option | |
|---|---|
| `inputs` | files and folders the commands depend on |
| `cwd` | folder the commands run in (default: the tape's) |
| `env` | extra environment variables |
| `name` | short name for messages and `--force` |

The length is known only after the recording: `--stills` leaves out a tape that was never recorded.

MIT.
