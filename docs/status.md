# Status (2026-12-23)

Version 0.1.1 (2026-12-23), on npm: engine melty v0.2.1, which shows clips held past their end correctly. The plugins stay at 0.1.0.

- [x] Phase 1: library, `.mlt` writer, three plugins, change detection, command, setup.
- [x] Phase 2: validate, verify, render and HDR10.
- [x] Publish to npm.
- [x] HDR10 in one encode, on the graphics card (not released; to do: a test on YouTube).
- [ ] Use it in a real video. A 16-second piece of a finished one, made with the published packages, matches its export (PSNR 53.7 dB on average).

What was tested, with numbers: [evaluation.md](evaluation.md).

## Known limits

- VHS needs an FFmpeg with x264 on `PATH`, which the engine's is not. Everything else uses the engine's.
- SVG images are read by MLT itself: at the bottom of an HLG video they shift the colours of the layers above.
- Saturated colours in transparent clips are up to about 2.5 % off in an HLG video (pure red 670 instead of 689 of 1023).
- Not tried: other NVIDIA cards than an RTX 4070 laptop, other distributions than CachyOS, a machine without systemd.
