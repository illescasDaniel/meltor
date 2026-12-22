# Meltor

A video editor without a window: you describe the video in TypeScript, the `meltor` command renders it on the graphics card. Made for AI coding assistants and for developers.

```ts
// video.ts
import { video } from "meltor";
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
meltor video.ts                      # render: video.mp4
meltor video.ts --preset youtube     # HDR10 with an SDR look for normal screens: video.mkv
```

- **Clips from code.** Plugins turn [Remotion](https://www.npmjs.com/package/meltor-plugin-remotion) scenes, plain [Three.js](https://www.npmjs.com/package/meltor-plugin-threejs) scenes and [VHS](https://www.npmjs.com/package/meltor-plugin-vhs) terminal recordings into clips. A plugin is one function, so [writing your own](#write-a-plugin) is easy.
- **Only what changed is rendered.** A clip renders again when its code, an imported file, an asset, its options or a package it uses changes. An outdated or half-written clip is never used.
- **HDR done right.** 10-bit HLG or SDR in, AV1 out. SDR scenes, images and footage are converted for an HLG video, transparency included.
- **It checks its work.** Frame count, colour tags, HDR metadata, loudness, and black blocks that a browser sometimes leaves in a scene. Errors name the clip, the file and the second.
- **It finishes.** Several renderers share the work and the memory. One that crashes, hangs or loses the encoder is stopped and runs again, only for its part of the video.
- **Not a dead end.** The project is an ordinary `.mlt` file that opens in [Shotcut](https://shotcut.org).

## Requirements

- Linux x86-64 and an NVIDIA card that encodes AV1 (RTX 40 or newer), with its driver.
- Node 22.18 or newer (it runs `.ts` files by itself). `tar` and `flock` (util-linux), which every distribution has.
- An X server, or XWayland under Wayland: the engine needs it for the graphics card.
- With systemd, all renderers together get a memory limit, so a big video can't take the desktop down.

No Python and no FFmpeg of your own: the engine brings what it needs.

## Install

```bash
npm install meltor
npx meltor setup
```

`setup` downloads two programs in fixed versions, checks their sha256 and puts them in `~/.local/share/meltor`: the video engine [melty](https://github.com/illescasDaniel/melty) (36 MB) and `chrome-headless-shell` (132 MB), which draws the scenes. Add the plugins you need:

```bash
npm install meltor-plugin-remotion remotion @remotion/bundler @remotion/renderer react react-dom
npm install meltor-plugin-threejs three
npm install meltor-plugin-vhs
```

## Describe a video

`video(settings, build)` takes the format: `size` ("4k", "1440p", "1080p", "720p" or `[width, height]`), `fps` (60, 59.94, 30...), `color` ("sdr" or "hlg") and a `title`. All times are seconds.

| In `build(v)` | |
|---|---|
| `v.track(name).add(source, options)` | A media file, an image or a plugin's clip on a video track. The first track is at the bottom |
| `v.audio(name).add(file, options)` | Only the sound of a file |
| `v.voice(name, cuts, options)` | A voice cut from one or more files: noise reduction, and a short crossfade at every cut |
| `v.gain(dB)` | Gain of the whole mix. The render sets the loudness by itself (-14 LUFS) |

| Option of `add` | Default | |
|---|---|---|
| `start` | after the clip before | second on the timeline |
| `duration` | the whole source | an image needs one |
| `from` | 0 | first second taken from the source |
| `rect` | fit the frame | `[x, y, width, height]` in pixels |
| `fade` | none | seconds, or `{ in, out }` |
| `volume` | 0 | dB |
| `audio` | on | off by itself for a file that a voice or audio track uses |
| `filters` | none | see below |
| `hold` | false | stay on the last frame when the source is too short; without it that is an error |
| `color` | "auto" | `"as-is"`: no colour conversion |

Filters come from `import { filters } from "meltor"`: `rect` and `opacity` (both with keyframes), `fade`, `crop`, `roundedCorners`, `dropShadow`, `liftGammaGain`, `saturation`, `volume`, `denoise`, and `custom(service, props)` for any other MLT filter. Keyframes are `[second, value]` pairs, counted from the start of the clip:

```ts
v.track("small").add("cam.mov", { start: 10, duration: 5, filters: [
  filters.rect([[0, [0, 0, 3840, 2160]], [0.6, [2600, 1400, 1120, 630]]]),
] });
```

## Render

The picture is rendered by several `melt` processes at once, each encoding its part with NVENC, and joined without encoding again. The sound is brought to -14 LUFS (`--lufs`). The result is checked before it gets its name.

`--preset youtube` makes the HDR10 file that YouTube shows best on both kinds of screens: PQ, measured light levels, and a table for its SDR version, which YouTube otherwise makes too dark. The video must have `color: "hlg"`.

`meltor --help` lists every option. Clips, logs and the project go to `.meltor` next to the video file; you can delete it at any time. `--force` renders clips again, `--force price,demo` only these.

GPU work runs one job at a time. Meltor takes a lock file for it (`$XDG_RUNTIME_DIR/meltor-gpu.lock`); set `MELTOR_GPU_LOCK` to share a lock with other programs, or to `none`.

### Projects and finished files

```bash
meltor project.mlt                              # render an MLT or Shotcut project
meltor verify video.mkv --project project.mlt   # tags, HDR metadata, frames, sound
meltor sync cam.mov video.mkv 65 --expect 67    # is the sound where it should be?
meltor compare 65 look.png old.mkv video.mkv    # two files side by side, tone-mapped
```

The same as functions: `render`, `validate`, `verify`, `soundSource` and `compare` from `"meltor"`.

## Write a plugin

A plugin is a function that returns a `Clip`. Meltor does the rest: change detection, the GPU queue, colour conversion, the checks and the timeline.

```ts
import type { Clip } from "meltor";
import { must } from "meltor";

export function countdown(from: number): Clip {
  return {
    name: "countdown",
    plugin: "my-countdown 1",              // another version renders again
    file: "countdown.ts",                  // for messages
    options: { from },                     // so do other options
    inputs: () => [import.meta.filename],  // and changes in these files
    output: (ctx) => ({ width: ctx.video.width, height: ctx.video.height, fps: 30, frames: from * 30, color: "sdr" }),
    gpu: false,
    async render(out, ctx) {
      const { width, height } = ctx.output;
      await must("countdown", ctx.engine.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i",
        `color=black:s=${width}x${height}:r=30:d=${from},drawtext=text='%{eif\\:${from}-t\\:d}':fontcolor=white:fontsize=${height / 2}:x=(w-tw)/2:y=(h-th)/2`,
        "-c:v", "av1_nvenc", "-cq", "18", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", out]);
    },
    tiles: false,                          // not browser screenshots: skip the check for black blocks
  };
}
```

Add `still(second, out, ctx)`, which writes one PNG, to make `--stills` quick. `meltor/browser` has the parts for plugins that draw in a browser: bundling, the page, the check that the graphics card is used.

## Licences

Meltor is MIT. The engine, melty, is GPL (it is MLT, movit, Qt and FFmpeg); Meltor downloads it as a separate program and runs it as one. Remotion has [its own licence](https://remotion.dev/license): free for individuals and small teams, larger companies may have to pay. You install it yourself; nothing of it is in Meltor. `meltor-plugin-threejs` does not need it.
