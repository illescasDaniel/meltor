# Status (2026-12-23)

Version 0.2.1 (2026-12-23): keyframes look as good as the frames around them, and the default memory cap counts the RAM that is available. New: `meltor-plugin-blender` 0.1.0. The other plugins stay at 0.1.1.

- [x] Phase 1: library, `.mlt` writer, three plugins, change detection, command, setup.
- [x] Phase 2: validate, verify, render and HDR10.
- [x] Publish to npm.
- [x] HDR10 in one encode, on the graphics card. YouTube makes the right SDR version from it.
- [x] Blender plugin (`meltor-plugin-blender` 0.1.0).
- [ ] Use it in a real video. A 16-second piece of a finished one, made with the published packages, matches its export (PSNR 53.7 dB on average).

What was tested, with numbers: [evaluation.md](evaluation.md).

## Known limits

- Blender clips are SDR; an HLG video converts them like the others. Tried only with Blender 5.3, on one machine.
- VHS needs an FFmpeg with x264 on `PATH`, which the engine's is not. Everything else uses the engine's.
- SVG images are read by MLT itself: at the bottom of an HLG video they shift the colours of the layers above.
- Saturated colours in transparent clips are up to about 2.5 % off in an HLG video (pure red 670 instead of 689 of 1023).
- Not tried: other NVIDIA cards than an RTX 4070 laptop, other distributions than CachyOS, a machine without systemd.
