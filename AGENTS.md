# Meltor: notes for whoever works on it

A code-only video editor: a TypeScript library plus the `meltor` command. Read [README.md](README.md) for what it does, [docs/reference.md](docs/reference.md) for all options and [docs/status.md](docs/status.md) for where it stands.

## Map

- `packages/meltor/src/`
  - `video.ts` what users write → `timeline.ts` seconds, sources, colour → `project.ts` the `.mlt` in frames (`filters.ts`, `xml.ts`).
  - `clip.ts` the plugin interface; `clips.ts` change detection, rendering and checking clips; `media.ts` ffprobe/ffmpeg work and colour conversion.
  - `render.ts` the final render: copies for melt, pieces, the watchdog, loudness, mux; `melt.ts` starting melt and its memory; `shadows.ts` shadows on the GPU; `hdr10.ts` PQ, metadata, the SDR table; `validate.ts` checks a project; `verify.ts` checks a file.
  - `run.ts` what the command does with a video file; `cli.ts` its options; `setup.ts`/`engine.ts` the fixed engine and browser; `lock.ts` the GPU lock.
  - `browser/` shared by the plugins that draw scenes (`@danielxir96/meltor/browser`): bundling, Chrome over its debugging pipe, the graphics-card check, `SceneFile`.
- `packages/meltor-plugin-{remotion,threejs,vhs}/` one function each.
- `docs/` options, plugins, tests; `assets/` pictures of the README; `scripts/npm-readme.mjs` the README for npm.
- `examples/demo/` all plugins in one video, with generated media (`node make-media.ts`).

## Work on it

```bash
npm install
npm run typecheck   # builds, then checks tests and examples too
npm test            # needs `npm run meltor -- setup` for half of them; no graphics card
npm run meltor -- examples/demo/video.ts --check
```

- Tests import `src/*.ts` directly; the plugins and examples use `dist`, so build first.
- Raise `RECIPE` in `clips.ts` when finished clips would look different (codec, colour).
- `work/` and `docs/brief.md` are git-ignored: private footage and paths stay there. Never commit camera takes, voices or absolute paths. Tests and examples use generated media.
- The render code is a port of Daniel's `pymlt-gpu` 0.8.0 (MIT) and gives bit-identical files. Compare with it when you change the render.
- MLT, movit and melty are GPL: run them as programs, never copy their code or files here.
- On npm the core is `@danielxir96/meltor` (npm refuses `meltor`: too close to `multer`). The project, repository, command and plugins keep the short name.

## The render, what cost time to find

- `0.mlt_image_format=yuv420p10` is required: without it movit turns BT.2020 into Rec.709 primaries. Never set `colorspace=2020` on the consumer.
- After an NVENC error melt goes on printing frames and never ends, so the watchdog reads its log.
- `autoclose` on every playlist of the copy that is rendered, never in the project itself (it breaks Shotcut).
- MLT's `mlt-xml.dtd` has a mistake (`<!ELEMENT properties property >`), which `parseDtd` accepts.
- `av1_nvenc` writes no HDR metadata into the stream: HDR10 is encoded by SVT-AV1 or `hevc_nvenc`.

## Colour, the part that is easy to break

- An HLG video: every layer must reach movit as BT.2020 HLG YUV, or as a ProRes 4444 with Rec.709 primaries when it has transparency (`MOVIT_ALPHA` in `media.ts` says why).
- An image read by MLT itself (`qimage`) at the bottom switches the whole frame to Rec.709 primaries, while the file still says BT.2020. So in HLG videos images become one-frame clips.
- A producer must end on its source's last frame (`sourceFrames`): before melty v0.2.1, a render piece that starts on a held frame after the end is white or crashes melt, and `--engine` can be an older one.
