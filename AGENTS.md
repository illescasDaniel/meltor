# Meltor: notes for whoever works on it

A code-only video editor: a TypeScript library plus the `meltor` command. Read [README.md](README.md) for what it does, [docs/reference.md](docs/reference.md) for all options and [docs/status.md](docs/status.md) for where it stands.

## Map

- `packages/meltor/src/`
  - `video.ts` what users write → `timeline.ts` seconds, sources, colour → `project.ts` the `.mlt` in frames (`filters.ts`, `xml.ts`).
  - `clip.ts` the plugin interface; `clips.ts` change detection, rendering and checking clips; `media.ts` ffprobe/ffmpeg work and colour conversion.
  - `render.ts` the final render: copies for melt, pieces, the watchdog; `mix.ts` the mix, gain, peak limit, Opus and mux, for the render and for `sound.ts` (`meltor sound`, `--replace-sound`); `melt.ts` starting melt and its memory; `background.ts` black below what is transparent; `links.ts` plain names for melt; `shadows.ts` shadows on the GPU; `cuts.ts` clips that are used twice, as in the dissolves of Shotcut; `svg-text.ts` fonts for text in SVG files; `pq.ts` HDR10 straight from melt; `hdr10.ts` light level, metadata, the SDR table; `validate.ts` checks a project; `verify.ts` checks a file.
  - `run.ts` what the command does with a video file; `cli.ts` its options; `setup.ts`/`engine.ts` the fixed engine and browser; `docs.ts` what `meltor docs` prints; `download.ts` asking and downloading, for the setup of plugins; `lock.ts` the GPU lock and the lock of a work folder.
  - `browser/` shared by the plugins that draw scenes (`@danielxir96/meltor/browser`): bundling, Chrome over its debugging pipe, the graphics-card check, `SceneFile`, `memory.ts` (nothing drawn with too little graphics memory is kept).
- `packages/meltor-plugin-{remotion,threejs,vhs}/` one function each.
- `packages/meltor-plugin-html/` `page.ts` finds the files a page uses and bundles its modules, `server.ts` gives them to the browser, `clock.ts` runs in the page (every clock, held), `stage.ts` around it (draws it into a canvas, converts to YUV, sends the frames), `capture.ts` starts it all and encodes.
- `packages/meltor-plugin-captions/` `words.ts` the word files and cuts, `page/captions.html` the styles, drawn with the HTML plugin.
- `packages/meltor-plugin-speech/` speech recognition, for the captions and for scripts. `listen.ts` hears and repairs, `cli.ts` the command, whose JSON other programs read: a change of it needs another `version` in it. `setup.ts` the models, `words.ts` cards and `.srt`. `bench/` compared the speech models. Its tests need no model.
- `packages/meltor-plugin-blender/` `render.ts` starts Blender with `python/meltor_blender.py` and, for a TypeScript scene, a Node process (`runner.ts`) whose `bpy` (`bridge.ts`) is a proxy that waits for Blender over two FIFOs. `src/bpy.ts` is generated: `scripts/bpy-types.py` says how. Its tests need Blender. Files that use Blender's API (`bpy`), scenes too, are GPL-2.0-or-later and say so in their first line; the rest is MIT ([why](docs/legal.md#blender)).
- `packages/meltor-plugin-manim/` `render.ts` starts `manim render python/meltor_manim.py`: once to learn a scene's length and files, then in several processes that take turns to write raw frames into one FIFO. The script replaces methods of Manim's Cairo renderer (0.18 to 0.22; 0.30 is built differently). Its tests need Manim (`MELTOR_MANIM`).
- `packages/meltor-plugin-voice/` narration as sound clips (`SoundClip` in `clip.ts`). `setup.ts` and `cli.ts`: the plugin's own `setup` and `remove` (with `python.ts` of the core). `python/meltor_voice.py` speaks all missing sentences in one run and waits after each take, while the speech plugin hears it on the processor and `check.ts` compares it with the text and gives its words their times. Its tests need no model.
- `packages/meltor-plugin-talking-head/` a real take whose mouth says another sound. `python/meltor_talking_head.py` runs it as a stream: faces, windows of 72 frames, colours, the frames in between; `tbdub.py` the model, `taehv.py` its small autoencoder, `rife.py` RIFE from ncnn's files. `test/worker.py` tests it without models, but needs its Python (`MELTOR_TALKING_HEAD_PYTHON`).
- `packages/meltor/src/python.ts` the setup of plugins with a model in Python (voice, talking head): uv, Python and packages in one place, models with sha256. `scripts/requirements.py` writes a plugin's list of packages.
- `docs/` options, plugins, tests; `assets/` pictures of the README; `scripts/npm-docs.mjs` copies the README and the documentation into the npm package.
- `examples/demo/` all plugins but Manim, HTML and the voice in one video, with generated media (`node make-media.ts`); `examples/manim/` Manim scenes, opaque and transparent; `examples/voice/` a video that speaks, in a made-up voice.
- `examples/html/` a title, a lower third and a chart as HTML pages; needs no media.
- `site/` the website, https://illescasdaniel.github.io/meltor/: `index.html` and `public/` by hand, `plugins.mjs` the plugins it shows, `film/` the film on it (made with Meltor), `build.mjs` puts it together in `_site/`.

## Work on it

```bash
npm install
npm run typecheck   # builds, then checks tests and examples too
npm test            # needs `npm run meltor -- setup` for half of them; no graphics card
CUDA_VISIBLE_DEVICES= npm test   # as in CI, which has no graphics card: do this before a push
npm run meltor -- examples/demo/video.ts --check
```

- Tests import `src/*.ts` directly; the plugins and examples use `dist`, so build first.
- Raise `RECIPE` in `clips.ts` when finished clips would look different (codec, colour). In a plugin it is `recipe`: set it to the new version when its pictures change, and leave it otherwise, or every scene is drawn again.
- `meltor docs` prints `docs/reference.md`, `docs/plugins.md` and `docs/example.ts` with the types from `dist/*.d.ts`, so a comment on a public type is documentation. A new option of a video file or a new filter also goes into `docs/reference.md`, and a changed `--help` into its last section: `docs.test.ts` fails otherwise.
- `work/` and `docs/brief.md` are git-ignored: private footage and paths stay there. Never commit camera takes, voices or absolute paths. Tests and examples use generated media.
- A change of the render keeps the decoded frames bit-identical, unless it is meant to change the picture. Compare them with a render of the version before it.
- The engine is [melty](https://github.com/illescasDaniel/melty), Daniel's optimised fork of melt. Projects stay compatible with Shotcut: what only melty can do goes into the copy that is rendered (`background.ts`, `links.ts`, `shadows.ts`, `svg-text.ts`, `extendHeld` in `render.ts`), not into the `.mlt`.
- MLT, movit and melty are GPL: run them as programs, never copy their code or files here.
- On npm the core is `@danielxir96/meltor` (npm refuses `meltor`: too close to `multer`). The project, repository, command and plugins keep the short name.

## The website

```bash
npm run build && npm run site          # http://localhost:4173
(cd site/film && node make-music.ts)   # once: the film's music
npm run meltor -- site/film/video.ts --overwrite && site/encode.sh   # after a change in site/film; needs an FFmpeg with x264 and SVT-AV1, and Blender, VHS and Manim for the shots
```

- The code panel, the timeline and `llms.txt` are made from `site/film/video.ts` and the documentation, so in `video.ts` every `.add(` stays on a line of its own, with a duration.
- A new plugin: an entry in `site/plugins.mjs`, a shot in the film, a loop in `site/encode.sh`. The voice plugin has sentences to play instead of a loop: `site/voice/video.ts`, and `node site/voice/make.ts` speaks them again after a change. This and the film need `MELTOR_VOICE_REFERENCE=<recording>`, with its transcript beside it as `.txt`; the page is built without it. The film's terminal shot shows the file name of the recording, so give it a neutral one. That shot (`check`) lists what is rendered already, so after a render that had to draw clips, render once more with `--force check`: then it says that every clip is current.
- The voice on the page is Daniel's, who agreed to it for the website and its film only (`site/voice/narrator.ts`). Never commit the recording, and never use that voice in tests, examples or packages.
- The face in the film is Daniel's, who agreed to it for the website and its film only. `site/film/take.ts` needs `MELTOR_TAKE=<a recording>` with a neutral file name; never commit it, or a picture of it.
- The encoded files in `site/public/media/` are in git, because CI has no graphics card. Each new film adds about their size to the repository: render when the film changes, not for every try.
- `.github/workflows/pages.yml` publishes it from `main`.

## The render, what cost time to find

- `0.mlt_image_format=yuv420p10` is required: without it movit turns BT.2020 into Rec.709 primaries. Never set `colorspace=2020` on the consumer.
- Before melty v0.3.0, melt goes on printing frames after an NVENC error and never ends, so the watchdog reads its log. `--engine` can be an older one.
- Shotcut's lowest track isn't put onto its background, so a fade there doesn't darken. The copy puts every layer onto the background instead; where that is blank MLT passes over it, and the frame is bit-identical.
- melt reads `?`, `%` and `=` in the name of a project as part of an address or a property, and `%d` in the name of a picture as a number to fill in. Give it paths from `links.ts`, and FFmpeg images with `input()` in `media.ts`.
- `-ss 0` before a JPG of more than 2 KB gives no picture: leave it out when it is 0.
- `autoclose` on every playlist of the copy that is rendered, never in the project itself (it breaks Shotcut).
- MLT's `mlt-xml.dtd` has a mistake (`<!ELEMENT properties property >`), which `parseDtd` accepts.
- Mux with `-max_interleave_delta 0` and with sound that is encoded already (`mux` in `mix.ts`). Without it, copying an attachment (`-map 0:t`) writes all the sound behind the picture: players go silent, while loudness and length are right. ffprobe hides it in an MP4 unless it gets `-interleaved_read 0`.
- A render writes a hash of what its picture was made from into the file (`picture.ts`), and `--replace-sound` compares it. A new property that changes the sound only has to be left out there, or it stops for nothing.
- `alimiter` puts the sound 2 ms late unless it gets `latency=true`.
- `av1_nvenc` writes no HDR metadata into the stream, so `finishAv1` puts it into the finished one. The container needs its own copy, which comes from the boxes of an MP4: a raw AV1 stream doesn't hand it on.
- HDR10 is one encode: melt starts from a copy of the engine's folder with another `ycbcr_conversion_effect.frag` (`pq.ts`). Every frame must leave movit exactly once, so filters and transitions that are not known there send the project the long way, over an HLG file.
- `movit.flip` twice changes nothing on a clip, but on the tractor it shifts the colours of a plain clip.
- Two Three.js scenes at once can fill the graphics memory: the 3D picture disappears and nothing fails. `parallel` in the Remotion plugin keeps them apart.
- With full graphics memory Chrome leaves out effects and layers, and nothing tells: no lost context, no message with any logging switch, no counter (UMA), no switch that makes it use less. A few milliseconds are enough, so `memory.ts` reads nvidia-smi every 2 ms; every 20 ms missed some.
- FFmpeg that waits for the rest of a raw frame doesn't end with SIGTERM, and keeps its NVENC session (there are 12, then "incompatible client key"): SIGKILL.
- Remotion's `bundle()` calls `process.chdir` while it runs: never read `process.cwd()` late, and bundle one scene at a time.
- FFmpeg converts raw YUV from Rec.601 when the output is tagged Rec.709 and the input isn't tagged: `setparams` first.
- Chrome opens six connections to one address. Tabs whose frames wait for their turn fill them, and the frame all wait for never arrives: each tab of the HTML plugin has a port of its own.
- An animation at speed 0 is not the same as a slow one: Chrome no longer lists it during its delay, and drops its effect when CSS pauses it. The HTML plugin holds them at 1e-12.
- swscale's YUV to RGB (`format=gbrpf32le` before `zscale`) makes the picture 0.4 % too dark. zscale reads the YUV itself.

## Colour, the part that is easy to break

- An HLG video: every layer must reach movit as BT.2020 HLG YUV, or as RGBA (PNG in a `.mov`) with Rec.709 primaries when it has transparency (`MOVIT_ALPHA` in `media.ts` says why).
- An image read by MLT itself (`qimage`) at the bottom switches the whole frame to Rec.709 primaries, while the file still says BT.2020. So in HLG videos images become one-frame clips; an SVG file is drawn as a PNG first (`drawSvg` in `svg-text.ts`). A transparent clip (RGBA) does the same where nothing is below it, so there the rendered copy has a black clip below (`background.ts`), which is HLG YUV itself, and exactly neutral.
- A producer must end on its source's last frame (`sourceFrames`): before melty v0.2.1, a render piece that starts on a held frame after the end is white or crashes melt, and `--engine` can be an older one.
