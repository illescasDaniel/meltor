# What was tested

The code of Meltor 0.1.0, on 2026-12-22, by hand on one machine: RTX 4070 laptop, CachyOS, Node 24.15, engine melty v0.2.0. The older renderer it is compared with is [`pymlt-gpu`](https://github.com/illescasDaniel/pymlt-gpu) 0.8.0, in Python; the private footage is not in this repository. The long video was rendered with commit `9b50e55`; later commits only tidy up temporary files, reword an error and rename the package, and the HEVC and clean-install checks ran again after them.

- 50 unit tests, with Node 22.18 and 24; type check.
- The project of a real 15-minute video, written with `video()`, equals the one its Python builder writes: 15 tracks, 232 entries, 393 filters, 21 transitions, no differences.
- `examples/demo` (20 s, 4K60, all plugins, a voice), rendered by Meltor and by `pymlt-gpu` 0.8.0, as HLG and as HDR10: all 1200 decoded frames and the decoded sound are identical, and so are the tags, the HDR metadata and the SDR table (apart from its title).
- A 4-minute video (4K60, `--preset youtube`) with real footage, voice, music and new clips of all three plugins: 14400 frames and the sound identical to `pymlt-gpu`'s, verified, and the voice in sync (0.0 ms) at 20 places.
- Validation finds the same as `pymlt-gpu` in 11 broken and good projects, and reads the limits of all 531 parameters of MLT's services the same way.
- Change detection with real scenes: unchanged, edited scene, changed asset, unused asset, interrupted render, deleted clip, missing scene.
- Stopping Meltor (SIGINT, SIGTERM) during the final render and during a clip of every plugin leaves no process, lock or memory slice behind.
- A clean install from the packed tarballs, with `meltor setup` and an HDR10 video, on a `PATH` without Python and FFmpeg.
- HDR10 through `hevc_nvenc` with given light levels, 10 s: 600 of 600 frames and the sound identical to `pymlt-gpu`'s.

## Speed

One run of the 4-minute video (14400 frames, 4K60): picture 399 s (36 frames per second, with at most 8.4 GB of memory), HDR10 encoding 373 s, about 20 minutes with all its new clips. `pymlt-gpu` needed 399 s and 354 s for the same two steps.

## Not tested

The files were compared by numbers, and 12 frames of the long video by eye. Nobody has opened a project of this version in Shotcut's window, and no SVG image was tried in an HLG video. See also the [known limits](status.md#known-limits).
