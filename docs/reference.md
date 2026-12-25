# Reference

How to [install Meltor](../README.md#quick-start) is in the README.

## Describe a video

`video(settings, build)` takes the format: `size` ("4k", "1440p", "1080p", "720p" or `[width, height]`), `fps` (60, 59.94, 30...), `color` ("sdr" or "hlg") and a `title`. All times are seconds.

| In `build(v)` | |
|---|---|
| `v.track(name).add(source, options)` | A media file, an image or a plugin's clip on a video track. The first track is at the bottom |
| `v.audio(name).add(file, options)` | Only the sound of a file |
| `v.voice(name, cuts, options)` | A voice cut from one or more files: noise reduction, and a short crossfade at every cut |
| `v.gain(dB)` | Gain of the whole mix. The render sets the loudness by itself (-14 LUFS, see [Sound](#sound)) |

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

Filters come from `import { filters } from "@danielxir96/meltor"`: `rect` and `opacity` (both with keyframes), `fade`, `crop`, `roundedCorners`, `dropShadow`, `liftGammaGain`, `saturation`, `volume`, `denoise`, and `custom(service, props)` for any other MLT filter. Keyframes are `[second, value]` pairs, counted from the start of the clip:

```ts
v.track("small").add("cam.mov", { start: 10, duration: 5, filters: [
  filters.rect([[0, [0, 0, 3840, 2160]], [0.6, [2600, 1400, 1120, 630]]]),
] });
```

## Render

The picture is rendered by several `melt` processes at once, each encoding its part with NVENC, and joined without encoding again. The sound is brought to -14 LUFS (`--lufs`), and its peaks are kept to -1 dBFS (`--peak`): see [Sound](#sound). The result is checked before it gets its name.

`--preset youtube` makes the HDR10 file that YouTube shows best on both kinds of screens: PQ, measured light levels, and a table for its SDR version, which YouTube otherwise makes too dark. The video must have `color: "hlg"`.

The picture is encoded once, by `av1_nvenc` (`--cq`, default 24): the graphics card converts it from HLG to PQ while it renders, and the HDR metadata goes into the finished stream. Two cases need an HLG file in between (`--hlg-cq`) and a second NVENC encode, and are slower: `--vcodec hevc_nvenc`, and MLT filters or transitions outside Meltor's own that run on the processor. Meltor says so when it starts.

`meltor --help` lists every option. Clips, logs and the project go to `.meltor` next to the video file; you can delete it at any time. `--force` renders clips again, `--force price,demo` only these.

Older versions of a scene stay there, so going back to one is free, until no render has used them for two weeks. A transparent 4K scene can be gigabytes: `meltor video.ts --clean` lists the clips this video doesn't use, and `--clean --delete` deletes them for good. Of a scene that changed and isn't rendered again yet, the newest version stays.

Two scenes are drawn at a time (`--scenes`), while finished ones are converted and checked. With less than about 17 GB of RAM or 4.5 GB of graphics memory free, or a memory cap below 12 GB, it is one. Remotion scenes with Three.js, `threejs` and `blender` scenes are always drawn alone. A scene that fails next to another one is drawn once more by itself. Together they stay under the memory cap (`--memory-max`).

Only one Meltor at a time uses the graphics card. It takes a lock file for it (`$XDG_RUNTIME_DIR/meltor-gpu.lock`); set `MELTOR_GPU_LOCK` to share a lock with other programs, or to `none`.

### Sound

| Option | Default | |
|---|---|---|
| `--lufs <n>`, `off` | -14 | the loudness; a gain on the whole mix |
| `--peak <dBFS>`, `off` | -1 | the highest true peak, -24 to 0. With `--lufs off` there is no limit unless you give one: the sound stays as it is |
| `--abitrate <rate>` | 320k | Opus |

A limiter acts only when the gain would lift a peak above `--peak`; other sound gets the gain and nothing else. It moves nothing in time. Limited sound is measured again as Opus, which can raise peaks by up to 2 dB (test sounds with much noise; the others 0.1 to 0.2), and limited lower until it fits, at most three times. Sound that didn't need the limiter can still end above the limit because of Opus. So the number is a goal, not a promise: the render prints the loudness and peak of the finished file, and warns when the peak is above the limit. A mix with much to limit ends quieter than `--lufs`; if that happens, lower the loud moments instead.

```bash
meltor sound video.ts                                      # loudness, peaks, the ten loudest moments
meltor video.ts --replace-sound video.mkv --out new.mkv    # the finished picture, with the sound as it is now
```

Both also take an `.mlt` project, `--range`, `--lufs` and `--peak`.

`meltor sound` mixes only the sound and writes no video. It prints the gain a render would apply, the peak after it, whether the limiter would act, and the loudest moments, at least a second apart. It needs no graphics card, and scenes don't have to be rendered: plugin clips have no sound. Meltor only asks a scene that isn't rendered for its length, like `--check`. If only a render can tell that (a terminal recording without a `duration`), render it first.

`--replace-sound` copies the picture of a finished render, with its HDR metadata and SDR table, and gives it new sound: seconds or minutes instead of a whole render. It writes a new file of the same kind (`.mkv` or `.mp4`), never the old one. It stops when the number of frames differs, but it can't see other changes: if you changed the picture, render again. A render of a `--range` needs the same `--range` here.

### Projects and finished files

```bash
meltor project.mlt                              # render an MLT or Shotcut project
meltor verify video.mkv --project project.mlt   # tags, HDR metadata, frames, sound
meltor sync cam.mov video.mkv 65 --expect 67    # is the sound where it should be?
meltor compare 65 look.png old.mkv video.mkv    # two files side by side, tone-mapped
```

`meltor verify` also finds a file whose sound is stored more than a second away from its picture. Such a file has everything in it, but players go silent.

The same as functions from `"@danielxir96/meltor"`: `render`, `validate`, `verify`, `soundSource` (`meltor sync`), `compare`, `measureSound` (`meltor sound`), `replaceSound`, `loudness` and `interleaving`.
