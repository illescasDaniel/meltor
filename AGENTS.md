# Meltor: notes for whoever works on it

A code-only video editor: a TypeScript library plus the `meltor` command. Read [README.md](README.md) for what it does and [docs/status.md](docs/status.md) for where it stands.

## Map

- `packages/meltor/src/`
  - `video.ts` what users write → `timeline.ts` seconds, sources, colour → `project.ts` the `.mlt` in frames (`filters.ts`, `xml.ts`).
  - `clip.ts` the plugin interface; `clips.ts` change detection, rendering and checking clips; `media.ts` ffprobe/ffmpeg work and colour conversion.
  - `run.ts` what the command does with a video file; `cli.ts` its options; `setup.ts`/`engine.ts` the fixed engine and browser; `lock.ts` the GPU lock.
  - `browser/` shared by the plugins that draw scenes (`meltor/browser`): bundling, Chrome over its debugging pipe, the graphics-card check, `SceneFile`.
- `packages/meltor-plugin-{remotion,threejs,vhs}/` one function each.
- `examples/demo/` all plugins in one video, with generated media (`node make-media.ts`).

## Work on it

```bash
npm install
npm run typecheck   # builds, then checks tests and examples too
npm test            # needs `meltor setup` for half of them; no graphics card
npx meltor examples/demo/video.ts --check
```

- Tests import `src/*.ts` directly; the plugins and examples use `dist`, so build first.
- Raise `RECIPE` in `clips.ts` when finished clips would look different (codec, colour).
- `work/` and `docs/brief.md` are git-ignored: private footage and paths stay there. Never commit camera takes, voices or absolute paths. Tests and examples use generated media.
- MLT, movit and melty are GPL: run them as programs, never copy their code or files here.

## Colour, the part that is easy to break

- An HLG video: every layer must reach movit as BT.2020 HLG YUV, or as a ProRes 4444 with Rec.709 primaries when it has transparency (`MOVIT_ALPHA` in `media.ts` says why).
- An image read by MLT itself (`qimage`) at the bottom switches the whole frame to Rec.709 primaries, while the file still says BT.2020. So in HLG videos images become one-frame clips.
- A producer must end on its source's last frame (`sourceFrames`): melt crashes when a render piece starts on a held frame after the end.
