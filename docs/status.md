# Status (2026-12-22)

Version 0.1.0, not published yet.

- [x] Phase 1: library, `.mlt` writer, three plugins, change detection, command, setup.
- [x] Phase 2: validate, verify, render and HDR10 in TypeScript, without Python.
- [ ] Publish to npm.
- [ ] Use it in a real video.

## Checked

- 50 unit tests, with Node 22.18 and 24; type check.
- The project of a real 15-minute video, written with `video()`, equals the one its Python builder writes: 15 tracks, 232 entries, 393 filters, 21 transitions, no differences.
- `examples/demo` (20 s, 4K60, all plugins, a voice), rendered by Meltor and by `pymlt-gpu` 0.8.0, as HLG and as HDR10: all 1200 decoded frames and the decoded sound are identical, and so are the tags, the HDR metadata and the SDR table (apart from its title).
- A 4-minute video (4K60, `--preset youtube`) with real footage, voice, music and new clips of all three plugins: 14400 frames and the sound identical to `pymlt-gpu`'s, verified, and the voice in sync (0.0 ms) at 20 places.
- Validation finds the same as `pymlt-gpu` in 11 broken and good projects, and reads the limits of all 531 parameters of MLT's services the same way.
- Change detection with real scenes: unchanged, edited scene, changed asset, unused asset, interrupted render, deleted clip, missing scene.
- Stopping Meltor (SIGINT, SIGTERM) during the final render and during a clip of every plugin leaves no process, lock or memory slice behind.
- A clean install from the packed tarballs, with `meltor setup` and an HDR10 video, on a `PATH` without Python and FFmpeg.

## Known limits

- VHS needs an FFmpeg with x264 on `PATH`, which the engine's is not. Everything else uses the engine's.
- SVG images are read by MLT itself: at the bottom of an HLG video they shift the colours of the layers above.
- Saturated colours in transparent clips are up to about 2.5 % off in an HLG video (pure red 670 instead of 689 of 1023).
- Not tried: other NVIDIA cards than an RTX 4070 laptop, other distributions than CachyOS, a machine without systemd.
