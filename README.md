<p align="center"><img src="assets/icon.svg" width="112" alt="Meltor icon: a melting play button between two code brackets"></p>

<h1 align="center">Meltor</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/@danielxir96/meltor"><img src="https://img.shields.io/npm/v/@danielxir96/meltor" alt="npm version"></a>
  <a href="https://github.com/illescasDaniel/meltor/actions/workflows/ci.yml"><img src="https://github.com/illescasDaniel/meltor/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

A video editor without a window: you describe the video in TypeScript, the `meltor` command renders it on an NVIDIA graphics card, in 4K and HDR if you want. Made for AI coding assistants and for developers. Linux only.

**[See what it can do](https://illescasdaniel.github.io/meltor/)**: a film made with Meltor, next to the code that made it.

> **Your videos are yours**, also to sell. Meltor is free. One optional plugin uses Remotion, which businesses with 4 or more people have to pay for. [All of it in plain words](docs/legal.md).

```ts
// video.ts
import { video } from "@danielxir96/meltor";
import { remotion } from "meltor-plugin-remotion";
import { vhs } from "meltor-plugin-vhs";

export default video({ size: "4k", fps: 60, color: "hlg" }, (v) => {
  v.track("camera").add("cam.mov", { start: 0, from: 2, duration: 7 });
  v.track("main").add(remotion("./scenes/price.tsx"), { start: 7, duration: 8 });
  v.track("main").add(vhs("./demo.tape"), { start: 15 });
});
```

```bash
meltor video.ts --check              # find mistakes, list what would run
meltor video.ts --stills 2,8.5       # look at two frames, without a full render
meltor sound video.ts                # loudness, peaks and the loudest moments, without a render
meltor video.ts                      # render: video.mp4
meltor video.ts --preset youtube     # HDR10 with an SDR look for normal screens: video.mkv
```

<p align="center"><img src="assets/clips.webp" width="800" alt="Four clips made from code: an animated bar chart (Remotion), a 3D knot with a caption (Three.js in Remotion), a ring of cubes with shadows (plain Three.js) and a terminal recording (VHS)"></p>

<p align="center"><i>Four clips of <a href="examples/demo/video.ts">examples/demo</a>: Remotion, Three.js inside Remotion, plain Three.js, and VHS.</i></p>

## How it works

<p align="center"><img src="assets/workflow.svg" alt="From video.ts to the finished file, in five steps; the text below says the same"></p>

`video.ts` names media files, scenes and times → plugins render the clips that changed → Meltor writes an MLT project and checks it → picture (on the graphics card, in pieces) and sound (to -14 LUFS, peaks to -1 dBFS) are rendered at the same time → they are joined, and the file is checked.

- **Clips from code.** Plugins turn [Remotion](https://www.npmjs.com/package/meltor-plugin-remotion) scenes, plain [Three.js](https://www.npmjs.com/package/meltor-plugin-threejs) scenes, [HTML](packages/meltor-plugin-html) pages, [Blender](packages/meltor-plugin-blender) scenes in TypeScript, [Manim](packages/meltor-plugin-manim) scenes in Python and [VHS](https://www.npmjs.com/package/meltor-plugin-vhs) terminal recordings into clips. The [voice](packages/meltor-plugin-voice) plugin speaks your text in a cloned voice, and pictures can wait for its words. The [captions](packages/meltor-plugin-captions) plugin shows each word of a voice while it is said, and the [talking-head](packages/meltor-plugin-talking-head) plugin moves your lips in a real recording to another sound. A plugin is one function, so [writing your own](docs/plugins.md) is easy.
- **Only what changed is rendered.** A clip renders again when its code, an imported file, an asset, its options or a package it uses changes. An outdated or half-written clip is never used. The finished pieces of the picture are kept too, so a small change doesn't render the whole video again.
- **HDR done right.** 10-bit HLG or SDR in, AV1 out. SDR scenes, images and footage are converted for an HLG video, transparency included.
- **It checks its work.** Frame count, colour tags, HDR metadata, loudness and peaks, black blocks that a browser sometimes leaves in a scene, and black, still or flashing parts of the whole picture. Errors name the clip, the file and the second.
- **New sound without a new render.** `meltor video.ts --replace-sound video.mkv --out new.mkv` copies the finished picture and mixes only the [sound](docs/reference.md#sound) again.
- **Made for AI agents too.** `--check --json` tells what is on screen when, `--sheet` shows a labelled picture from every part, and `meltor docs` has the types and [editing advice](docs/craft.md).
- **It finishes.** Several renderers share the work and the memory. One that crashes, hangs or loses the encoder is stopped and runs again, only for its part of the video.
- **Its own engine.** Meltor renders with [melty](https://github.com/illescasDaniel/melty), our own fork of melt, the engine that Shotcut uses. It is optimised for fast renders: rounded corners and shadows, for example, stay on the graphics card.
- **Not a dead end.** The project is an ordinary `.mlt` file with the layout [Shotcut](https://shotcut.org) uses, so you can go on there.

## Quick start

```bash
npm install @danielxir96/meltor
npx meltor setup
```

`setup` downloads two programs in fixed versions, checks their sha256 and puts them in `~/.local/share/meltor`: the video engine [melty](https://github.com/illescasDaniel/melty) (36 MB) and `chrome-headless-shell` (132 MB), which draws the scenes. Add the plugins you need:

```bash
npm install meltor-plugin-remotion remotion @remotion/bundler @remotion/renderer react react-dom
npm install meltor-plugin-threejs three
npm install meltor-plugin-html
npm install meltor-plugin-vhs
npm install meltor-plugin-blender
npm install meltor-plugin-manim
npm install meltor-plugin-voice && npx meltor-plugin-voice setup   # 10 GB: it shows the sizes and asks first
npm install meltor-plugin-speech && npx meltor-plugin-speech setup     # 2.4 GB, the same model as for the captions
npm install meltor-plugin-captions && npx meltor-plugin-captions setup   # 2.4 GB: it shows the size and asks first
npm install meltor-plugin-talking-head && npx meltor-plugin-talking-head setup   # 18 GB: it shows the sizes and asks first
```

| Package | Clips from | Code |
|---|---|---|
| [`@danielxir96/meltor`](https://www.npmjs.com/package/@danielxir96/meltor) | the library and the `meltor` command | [packages/meltor](packages/meltor) |
| [`meltor-plugin-remotion`](https://www.npmjs.com/package/meltor-plugin-remotion) | Remotion scenes, also with Three.js | [packages/meltor-plugin-remotion](packages/meltor-plugin-remotion) |
| [`meltor-plugin-threejs`](https://www.npmjs.com/package/meltor-plugin-threejs) | plain Three.js scenes | [packages/meltor-plugin-threejs](packages/meltor-plugin-threejs) |
| [`meltor-plugin-html`](packages/meltor-plugin-html) | HTML, CSS and JavaScript: titles, lower thirds, charts | [packages/meltor-plugin-html](packages/meltor-plugin-html) |
| [`meltor-plugin-vhs`](https://www.npmjs.com/package/meltor-plugin-vhs) | VHS terminal recordings | [packages/meltor-plugin-vhs](packages/meltor-plugin-vhs) |
| [`meltor-plugin-blender`](https://www.npmjs.com/package/meltor-plugin-blender) | Blender scenes in TypeScript or Python, `.blend` files | [packages/meltor-plugin-blender](packages/meltor-plugin-blender) |
| [`meltor-plugin-manim`](https://www.npmjs.com/package/meltor-plugin-manim) | Manim scenes: maths and explainers in Python | [packages/meltor-plugin-manim](packages/meltor-plugin-manim) |
| [`meltor-plugin-voice`](https://www.npmjs.com/package/meltor-plugin-voice) | text, spoken in a voice cloned from a recording | [packages/meltor-plugin-voice](packages/meltor-plugin-voice) |
| [`meltor-plugin-captions`](packages/meltor-plugin-captions) | the words of a voice, each shown while it is said | [packages/meltor-plugin-captions](packages/meltor-plugin-captions) |
| [`meltor-plugin-talking-head`](packages/meltor-plugin-talking-head) | a recording of you, whose mouth says another sound | [packages/meltor-plugin-talking-head](packages/meltor-plugin-talking-head) |
| [`meltor-plugin-speech`](packages/meltor-plugin-speech) | what was said, and when: no clips, but words for the captions and for scripts | [packages/meltor-plugin-speech](packages/meltor-plugin-speech) |

### With an AI assistant

Put this into the `AGENTS.md` or `CLAUDE.md` of your project:

```md
## Videos (Meltor)

- Before you write or change a video, run `npx meltor docs`: all methods, options and types of the installed version, with an example, offline.
  It is long: `npx meltor docs video filters example` is enough for most videos, and `npx meltor docs <topic>` prints one part.
- The options of a plugin are in `node_modules/meltor-plugin-*/README.md`.
- After each edit, run `npx meltor <video.ts> --check`. To look at frames without a full render: `--stills 2,8.5`.
```

## Requirements

- Linux x86-64 and an NVIDIA card that encodes AV1 (RTX 40 or newer), with its driver.
- Node 22.18 or newer (it runs `.ts` files by itself). `tar`, and `flock` and `setpriv` (util-linux), which every distribution has.
- An X server, or XWayland under Wayland: the engine needs it for the graphics card.
- With systemd, all renderers together get a memory limit, so a big video can't take the desktop down.

No Python and no FFmpeg of your own: the engine brings what it needs. Three plugins need more: VHS recordings need VHS itself and an FFmpeg with x264 on `PATH`, Blender scenes need Blender, Manim scenes need Manim (and LaTeX for formulas). The voice plugin installs its own Python and model (13 GB on disk). The speech and captions plugins share a speech model (2.4 GB). The talking-head plugin installs a Python and models (15 GB, or 8 next to the voice plugin).

Tested on one machine: an RTX 4070 laptop with CachyOS. Other limits are in [docs/status.md](docs/status.md#known-limits).

## Documentation

- `npx meltor docs`: the reference, all types and an example, for the version you installed. The texts are also in `node_modules/@danielxir96/meltor/docs`; the links below show the newest state.
- [Describe a video](docs/reference.md): tracks, options, filters, keyframes, and the render's options.
- [Write a plugin](docs/plugins.md).
- [Your videos and the law](docs/legal.md).
- [What was tested](docs/evaluation.md), with numbers and limits. In short: a 4-minute 4K60 HDR10 video with all its 14,400 frames, and the voice in sync at the 20 places that were measured.
- [Status](docs/status.md), and [AGENTS.md](AGENTS.md) for working on Meltor itself.

## Tests

```bash
npm install && npm run typecheck
npm run meltor -- setup   # half of the tests use the engine's FFmpeg
npm test                  # no graphics card needed
```

CI runs them on Node 22.18 and 24. It has no graphics card, so full renders are only tested by hand.

## Licences

**[Your videos and the law, in plain words](docs/legal.md)**: what you may do with your videos, who has to pay for Remotion, what to know before you share Blender scenes, and whose voice and face you may use.

Meltor and its plugins are [MIT](LICENSE), except the files that use Blender's API, which are [GPL-2.0-or-later](packages/meltor-plugin-blender/python/LICENSE), and one of the talking-head plugin that comes from TBDub, which is [Apache 2.0](packages/meltor-plugin-talking-head/LICENSE-APACHE). The tools they use have their own licences: melty and Blender are GPL and run as separate programs, and [Remotion's licence](https://www.remotion.dev/docs/license) is free for individuals, non-profits and businesses with up to 3 people. You install Blender and Remotion yourself; nothing of them is in Meltor.
