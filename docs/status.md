# Status (2026-12-22)

Version 0.1.0, not published yet.

- [x] Phase 1: library, `.mlt` writer, three plugins, change detection, command, setup. The final render runs the `pymlt-gpu` command.
- [ ] Phase 2: validate, verify, render and HDR10 in TypeScript, without Python.
- [ ] Publish to npm.
- [ ] Use it in a real video.

## Checked for phase 1

- Unit tests and type check pass.
- The project of a real 15-minute video, written with `video()`, equals the one its `pymlt-gpu` builder writes: 15 tracks, 232 entries, 393 filters, 21 transitions, no differences.
- `examples/demo` (20 s, 4K60 HLG, all plugins, a voice): passes `pymlt-gpu verify`, and all 1200 decoded frames are bit-identical to the same project built with `pymlt-gpu`.
- Change detection with real scenes: unchanged, edited scene, changed asset, unused asset, interrupted render, deleted clip, missing scene.

## Known limits

- SVG images are read by MLT itself: at the bottom of an HLG video they shift the colours of the layers above.
- Saturated colours in transparent clips are up to about 2.5 % off in an HLG video (pure red 670 instead of 689 of 1023).
