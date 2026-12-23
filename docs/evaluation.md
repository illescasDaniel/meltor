# What was tested

The code of Meltor 0.1.0, on 2026-12-22, by hand on one machine: RTX 4070 laptop, CachyOS, Node 24.15, engine melty v0.2.0. The private footage is not in this repository. The long video was rendered with commit `9b50e55`; later commits only tidy up temporary files, reword an error and rename the package, and the HEVC and clean-install checks ran again after them.

- 50 unit tests, with Node 22.18 and 24; type check.
- The project of a real 15-minute video, written with `video()`, equals the project that video was made from: 15 tracks, 232 entries, 393 filters, 21 transitions, no differences.
- `examples/demo` (20 s, 4K60, all plugins, a voice), rendered as HLG and as HDR10: all 1200 frames, the sound, the tags, the HDR metadata and the SDR table are right.
- A 4-minute video (4K60, `--preset youtube`) with real footage, voice, music and new clips of all three plugins: all 14400 frames, verified, and the voice in sync (0.0 ms) at 20 places.
- Validation of 11 broken and good projects, with the limits of all 531 parameters of MLT's services.
- Change detection with real scenes: unchanged, edited scene, changed asset, unused asset, interrupted render, deleted clip, missing scene.
- Stopping Meltor (SIGINT, SIGTERM) during the final render and during a clip of every plugin leaves no process, lock or memory slice behind.
- A clean install from the packed tarballs, with `meltor setup` and an HDR10 video, on a `PATH` without Python and FFmpeg.
- HDR10 through `hevc_nvenc` with given light levels, 10 s: 600 of 600 frames, and the sound.

## Speed

One run of the 4-minute video (14400 frames, 4K60): picture 399 s (36 frames per second, with at most 8.4 GB of memory), HDR10 encoding 373 s, about 20 minutes with all its new clips.

## Not tested

The files were checked by numbers, and 12 frames of the long video by eye. Nobody has opened a project of this version in Shotcut's window, and no SVG image was tried in an HLG video. See also the [known limits](status.md#known-limits).
