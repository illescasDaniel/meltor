# Reference

How to [install Meltor](../README.md#quick-start) is in the README. `npx meltor docs` prints this page for the installed version, with all types and an example.

## Describe a video

`video(settings, build)` takes the format: `size` ("4k", "1440p", "1080p", "720p" or `[width, height]`), `fps` (60, 59.94, 30..., or a pair of whole numbers such as `[60000, 1001]`), `color` ("sdr" or "hlg") and a `title`. Without them it is 1080p, 60 fps and SDR. All times are seconds. What nothing covers is black, also behind a layer that fades or is transparent. The start and the end of a clip and `from` are rounded to whole frames, so clips of half a second at 25 fps have 12 or 13 frames, and a long row of them stays in time.

| In `build(v)` | |
|---|---|
| `v.track(name).add(source, options)` | A media file, an image or a plugin's clip on a video track. The first track is at the bottom |
| `v.audio(name).add(source, options)` | Only the sound of a file, or a plugin's clip that is only sound, such as a spoken sentence |
| `v.voice(name, cuts, options)` | A voice cut from one or more files: noise reduction, and a short crossfade at every cut |
| `v.timing(clip)` | When a sound clip of a plugin ends and when its words are said: see [Pictures that follow a voice](#pictures-that-follow-a-voice) |
| `v.gain(dB)` | Gain of the whole mix. The render sets the loudness by itself (-14 LUFS, see [Sound](#sound)) |
| `v.width`, `v.height`, `v.fps` | The format, as numbers |
| `v.seconds(frames)` | Seconds of a whole number of frames, for exact cuts and keyframes |

| Option of `add` | Default | |
|---|---|---|
| `start` | after the clip before | second on the timeline |
| `duration` | the whole source | an image needs one. A file whose sound is longer than its picture ends with the picture on a video track, and with the sound on an audio track |
| `from` | 0 | first second taken from the source |
| `speed` | 1 | 2 is twice as fast, 0.5 half as fast; 0.1 to 20, for media files. `duration` counts on the timeline, `from` in the source. The sound keeps its pitch, and slow motion shows pictures more than once |
| `rect` | fit the frame | `[x, y, width, height]` in pixels |
| `fade` | none | of the picture: seconds, or `{ in, out }`. In a clip that is too short for both, both get shorter |
| `volume` | 0 | dB |
| `audio` | on | off by itself for a file that a voice or audio track uses |
| `filters` | none | see [Filters](#filters) |
| `duck` | none | lower this sound while someone speaks: see [Music under a voice](#music-under-a-voice) |
| `hold` | false | stay on the last frame when the source is too short; its sound ends there. Without it, a clip more than two frames too long is an error |
| `color` | "auto" | `"as-is"`: no colour conversion |

Of a file with several sound tracks, the first one is used. A file that ends in the middle, such as a download that was stopped, gets a warning: its last part may stand still and be silent. Meltor sees that only in Matroska and WebM.

A cut of `v.voice` has a `path`, a `duration`, and like a clip `from` and `start`. The `path` can also be a plugin's sound clip: it needs no `duration` and gets no noise reduction. The options are for the whole voice:

| Option of `voice` | Default | |
|---|---|---|
| `denoise` | 0.3 | noise reduction, 0 (off) to 1 |
| `crossfade` | 4 | frames two cuts overlap; fewer where a cut or its source is too short |
| `fadeIn`, `fadeOut` | 4, 8 | frames, at the start and the end of the voice; fewer if it is too short |
| `filters` | none | for every cut |

In the project a voice is on the tracks `<name>-a` and `<name>-b` (and `-c` and so on for very short cuts), so no other track can have such a name.

### Filters

They come from `import { filters } from "@danielxir96/meltor"` and go into the option `filters`, in this order: colour, `rect`, corners, shadow.

| Filter | |
|---|---|
| `rect([x, y, width, height], { opacity, distort })` | size and position, also with keyframes; `opacity` is one number for the whole clip |
| `opacity(value)` | 0 to 1; also with keyframes |
| `fade(in, out)` | through transparency, in seconds; like the option `fade` |
| `crop({ left, right, top, bottom })` | pixels of the source, as it is shown. Something has to be left |
| `roundedCorners([x, y, width, height], radius)` | `radius` in pixels, at most half of the shorter side. Right after `rect`, with the same rectangle. Up to version 0.2.7 the corners had half the radius: halve the number to keep that look |
| `dropShadow({ color, radius, x, y })` | `color` is `#AARRGGBB` or `#RRGGBB` |
| `liftGammaGain({ lift, gamma, gain })` | a number or `[r, g, b]` each |
| `saturation(value)` | 1 changes nothing |
| `lut(path)` | a look from a 3D colour table: a `.cube` file, looked up like FFmpeg's `lut3d=interp=tetrahedral`. In an HLG video the table gets HLG |
| `graphicsWhite()` | the white of sRGB images in an HLG video. Images get it by themselves, unless they are `"as-is"`. In an SDR video it does nothing |
| `volume(dB)` | also with keyframes |
| `denoise(mix)` | for a voice, 0 to 1. Its sound comes 20 to 40 ms late, depending on the frame rate, which `v.voice` makes up for |
| `custom(service, properties)` | any other MLT filter |

Keyframes are `[second, value]` pairs, counted from the start of the clip. A third entry says how the value moves to the next one:

```ts
v.track("small").add("cam.mov", { start: 10, duration: 5, filters: [
  filters.rect([[0, [0, 0, 3840, 2160], "cubicInOut"], [0.6, [2600, 1400, 1120, 630]]]),
] });
```

It is `"linear"` without one. `"hold"` jumps at the next keyframe, and `"smooth"` draws a curve through all of them. The others are a name with `In` (starts slowly), `Out` (ends slowly) or `InOut`: `sine`, `quad`, `cubic`, `quart`, `quint`, `expo` and `circ`, from soft to strong, `back` (goes a little too far), `elastic` and `bounce`. For something that arrives, `cubicOut` looks natural; for something that leaves, `cubicIn`.

Keyframes can lie outside the clip, which then shows its part of the movement. Before the start of the clip that goes only with `"linear"` and `"hold"`; with another easing it is an error. Of two keyframes on one frame the later one counts.

### Music under a voice

```ts
v.voice("me", cuts);
v.audio("music").add("song.flac", { volume: -14, duck: "me" });
```

The music goes down by 8 dB while there is speech on the track `me`, and comes back when it is over. `duck` takes one name, a list of names, or an object with `under` (the names), `depth` (dB, -8), `attack` (seconds to go down, 0.25), `release` (seconds to come back, 0.6) and `gap` (it stays down in pauses up to this long, 1 second). Any track with sound can be the voice. What its volume turns down to -60 dB or less doesn't count.

Meltor listens to the voice before the render, so the music is already down at the first word. Speech is what is at most 22 dB quieter than the loud parts of its clip, so background noise doesn't count, but a noise as loud as the voice does. In the project it is a volume filter with a few keyframes, which you can move in Shotcut. `--check` doesn't listen.

### Pictures that follow a voice

`v.timing(clip)` tells how long a plugin's sound clip lasts (`duration`), the `words` with their `start` and `end`, and with `at("some words")` the second in which they start; `at("again", 2)` is the second time. All of it counts from the start of the clip.

```ts
const hello = me.say("One command renders it on your graphics card.");
const t = v.timing(hello);
v.audio("voice").add(hello, { start: 1 });
v.track("pictures").add("card.png", { start: 1 + t.at("graphics card"), duration: 2 });
```

The clip has to be made before its times are known. So Meltor runs the build function, makes the sounds that are missing, and runs it again with the real times: it must do the same each time. `--check` makes nothing. It goes by a guess (`exact` is false then) and says so.

## Render

The picture is rendered by several `melt` processes at once, each encoding its part with NVENC, and joined without encoding again. The sound is brought to -14 LUFS (`--lufs`), and its peaks are kept to -1 dBFS (`--peak`): see [Sound](#sound). The result is checked before it gets its name.

`--preset youtube` makes the HDR10 file that YouTube shows best on both kinds of screens: PQ, measured light levels, and a table for its SDR version, which YouTube otherwise makes too dark. The video must have `color: "hlg"`.

The picture is encoded once, by `av1_nvenc` (`--cq`, default 24): the graphics card converts it from HLG to PQ while it renders, and the HDR metadata goes into the finished stream. Two cases need an HLG file in between (`--hlg-cq`) and a second NVENC encode, and are slower: `--vcodec hevc_nvenc`, and MLT filters or transitions outside Meltor's own that run on the processor. A colour table (`filters.lut`) is one of them with melty v0.3.1 and older; newer versions have it on the graphics card. Meltor says so when it starts.

All options are under [Command](#command). Clips, logs and the project go to `.meltor` next to the video file; you can delete it at any time. `--force` renders clips again, `--force price,demo` only these.

Older versions of a scene stay there, so going back to one is free, until no render has used them for two weeks. A transparent 4K scene can be gigabytes: `meltor video.ts --clean` lists the clips that this video and the other projects (`.mlt`) in the same work folder don't use, and what stopped renders left; `--clean --delete` deletes them for good. Of a scene that changed and isn't rendered again yet, the newest version stays. Meltor deletes only clips it made itself, which it knows by their names and the record beside them: other files in a folder that you give with `--work` stay.

Finished pieces of the picture stay as well. The next render makes only the pieces that look different now, for a new title a few seconds instead of the whole video, and one that was stopped goes on where it was. A piece is used again only when everything in it is the same: scenes, files, filters, places and times, the quality, and the versions of Meltor and melty. So a clip that moves everything after it means new pieces from there on. Pieces with an SVG file that is used `"as-is"`, or with MLT's own text filters, are always made again, because fonts and other files can change them. With `--jobs 1`, or where only one renderer fits, the picture is one piece. The pieces need about as much space as the finished picture; those that no longer fit, or whose frames are all in newer ones, are deleted after each render, and `--clean --delete` deletes all of this video. A `--range` uses the pieces of the whole video that lie in it, and the other way round. `--fresh` makes everything again.

Two scenes are drawn at a time (`--scenes`), while finished ones are converted and checked. With less than about 17 GB of RAM or 4.5 GB of graphics memory free, or a memory cap below 12 GB, it is one. Remotion scenes with Three.js, `threejs` and `blender` scenes are always drawn alone. A scene that fails next to another one is drawn once more by itself. Browser scenes (HTML, Remotion, Three.js) use fewer tabs when graphics memory is short, and wait up to 30 seconds for it. If it ran short while they were drawn, they are drawn once more, and after that it is an error: Chrome would leave out parts of the picture without a word. Together they stay under the memory cap (`--memory-max`).

Only one Meltor at a time uses the graphics card. It takes a lock file for it (`$XDG_RUNTIME_DIR/meltor-gpu.lock`); set `MELTOR_GPU_LOCK` to share a lock with other programs, or to `none`. In one work folder there is only one render at a time, also with `none`: another one waits, or gets a folder of its own with `--work`.

The output needs a folder that exists, and it is never one of the files that the video is made from. A file with its name is replaced only with `--overwrite`. One that appears while the render runs stays too: the new file then gets a number, and Meltor says so. `--mlt <file>` writes the project under another name, by the same rules, and makes the folder for it. A `--range` that goes on after the end of the video stops there, with a warning; `--check` checks it too.

### Sound

| Option | Default | |
|---|---|---|
| `--lufs <n>`, `off` | -14 | the loudness, -70 to 0; a gain on the whole mix |
| `--peak <dBFS>`, `off` | -1 | the highest true peak, -24 to 0. With `--lufs off` there is no limit unless you give one: the sound stays as it is |
| `--abitrate <rate>` | 320k | Opus, 6k to 512k |

A limiter acts only when the gain would lift a peak above `--peak`; other sound gets the gain and nothing else. It moves nothing in time. Limited sound is measured again as Opus, which can raise peaks by up to 2 dB (test sounds with much noise; the others 0.1 to 0.2), and limited lower until it fits, at most three times. Sound that didn't need the limiter can still end above the limit because of Opus. So the number is a goal, not a promise: the render prints the loudness and peak of the finished file, and warns when the peak is above the limit. A mix with much to limit ends quieter than `--lufs`; if that happens, lower the loud moments instead.

```bash
meltor sound video.ts                                      # loudness, peaks, the ten loudest moments
meltor video.ts --replace-sound video.mkv --out new.mkv    # the finished picture, with the sound as it is now
```

Both also take an `.mlt` project, `--range`, `--lufs` and `--peak`. The sound of a range is the same as in the whole video, before the gain: the mix begins some seconds earlier, and that part is cut off.

A clip with another `speed` keeps its pitch. FFmpeg writes its sound first (`atempo`), with any version of melty; it is about 5 ms early for faster clips and 15 ms at half the speed, where a sharp sound such as a click can be up to 40 ms early. The same goes for the speed filter of Shotcut projects with pitch compensation.

`meltor sound` mixes only the sound and writes no video. It prints the gain a render would apply, the peak after it, whether the limiter would act, and the loudest moments, at least a second apart. It needs no graphics card, and scenes don't have to be rendered: plugin clips with a picture have no sound. Sound clips of plugins are made if they are missing. Meltor only asks a scene that isn't rendered for its length, like `--check`. If only a render can tell that (a terminal recording without a `duration`), render it first.

`--replace-sound` copies the picture of a finished render, with its HDR metadata and SDR table, and gives it new sound: seconds or minutes instead of a whole render. It writes a new file of the same kind (`.mkv` or `.mp4`), never the old one. It stops when the picture would be another one now: another scene, file, filter, place or time, also when the length is the same. A new spoken sentence does that when [pictures follow it](#pictures-that-follow-a-voice). Then render the video again; finished clips are used again. Meltor knows this from a short hash that a render writes into its file (the comment of an MP4, the tag `MELTOR_PICTURE` of an MKV). The hash has the size of each media file and up to 3 MB of it, so a change of the same size in the middle of a larger file goes unnoticed. A file from Meltor 0.2.6 or older has none, so there it can only compare the number of frames, and says so. A render of a `--range` needs the same `--range` here.

### Projects and finished files

```bash
meltor project.mlt                              # render an MLT or Shotcut project
meltor verify video.mkv --project project.mlt   # tags, HDR metadata, frames, sound
meltor sync cam.mov video.mkv 65 --expect 67    # is the sound where it should be?
meltor compare 65 look.png old.mkv video.mkv    # two files side by side, tone-mapped
```

Before a project is rendered, and with `--check`, Meltor looks for what melt would leave out without a word: missing files, unknown filters and properties, a transition to a track that isn't there, a project that contains itself. A missing file that nothing on the timeline uses is a warning. A project without a `<profile>` is PAL with 25 fps, and one without an `out` is as long as its longest track, as in melt.

Projects are SDR, or HLG with BT.2020. Meltor refuses BT.2020 without HLG and projects in PQ: in Shotcut, choose BT.2020 and HLG in a custom video mode, and `--preset youtube` then makes HDR10.

melty is built without some of the filters of Shotcut, and `--check` names them and says what to use instead, if there is something. These can't be rendered:

| | Can't be rendered |
|---|---|
| Text | Text: Simple (use Text: Rich), Subtitle Burn In, Timer |
| Place and shape | Size, Position & Rotate (use Size & Position with GPU effects), Corner Pin, Stabilize, Motion Tracker, Lens Correction and the 360° filters |
| Colour | Color Grading, White Balance, Saturation and Vignette without GPU effects, Gradient Map, HSL Primaries, HSL Range, Invert Colors, Levels, Sepia Tone, Threshold, Posterize |
| Blur and noise | Glow, Sharpen and the older blurs without GPU effects, and Reduce Noise: Wavelet, Smart Blur, Quantization and HQDN3D |
| Transparency | Chroma Key, Key Spill, Alpha Channel, Alpha Strobe, Blend Mode without GPU effects, and the masks Simple Shape, From File and Draw |
| Effects | Old Film, Sketch, Halftone, Mosaic, Glitch, Wave, Fisheye, Distort, Outline, Spot Remover, Audio Dance Visualization, and all others of frei0r |
| Sound | all of LADSPA, such as Equalizer, Compressor, Reverb, Delay, High Pass and Low Pass; Pitch (with melty v0.3.1 and older), VST plugins, and Normalize, because Meltor sets the loudness of the whole video |

Both `meltor verify` and every render look through the whole picture and warn about what is often a mistake: black for a second or longer, or for a moment between two clips, the same picture for three seconds or longer, and more than three flashes a second on a quarter of the picture (the limit of ITU-R BT.1702; it is a check of the brightness, not a certificate). All of it can be meant, so it is never an error. It takes about as long as decoding the video; `--no-look` leaves it out.

`meltor verify` also finds a file whose sound is stored more than a second away from its picture. Such a file has everything in it, but players go silent. Sound that starts more than 0.1 seconds after the picture is a warning. With `--project`, the size, frame rate, number of frames and colours have to be those of the project; a video from an HLG project can be HLG or HDR10.

`meltor sync` compares 2 seconds of sound, at any volume. The likeness is 1 for the same sound, and stays above 0.8 after Opus, noise reduction, a limiter or quieter music. Below 0.3 the sound is not in the source, which is an error. In a loop or a steady tone several places are as good: it says so, and `--expect` chooses the closest one.

`meltor compare` gives all files the shape of the first one, with black around the others. A photo works too. A moment after the end of a file is an error.

The same as functions from `"@danielxir96/meltor"`: `render`, `validate`, `verify`, `soundSource` (`meltor sync`), `compare`, `measureSound` (`meltor sound`), `replaceSound`, `loudness`, `interleaving` and `look`.

### For programs and AI agents

`--json` prints the result of `--check`, `meltor sound` and `meltor verify` as JSON, alone on stdout; messages, and what the video file or a plugin prints, go to stderr. The exit code is 0 only when all is well. `--check` gives the clips (`render`: those that a render would make), and everything on the timeline with its start and end in seconds; the types are `CheckReport`, `SoundReport` and `Look`. `verify` gives `ok`, `found`, `problems`, `warnings` and `look`. After an error it is `{ "error": … }`.

`--sheet` puts one picture from every part between two cuts on one PNG, with the second and what is on screen below each. Long parts get one every 20 seconds, and there are at most 48 in all. It takes as long as that many `--stills`. [Editing advice](craft.md) says what to look for; `meltor docs craft` prints it.

## Command

What `meltor --help` prints:

```text
meltor: videos as code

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
```
