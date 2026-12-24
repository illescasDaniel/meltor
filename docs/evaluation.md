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

One run of the 4-minute video (14400 frames, 4K60): picture 399 s (36 frames per second, with at most 8.4 GB of memory), HDR10 encoding 373 s, about 20 minutes with all its new clips. That second encode is gone since then, see below.

## HDR10 in one encode (version 0.2.0, 2026-12-23)

Compared with version 0.1.1, which rendered HLG and encoded it again on the processor (SVT-AV1, preset 8, CRF 18). Same laptop, engine melty v0.2.1, parts of a real 4K60 video.

| | 0.1.1 | One encode |
|---|---|---|
| 30 s with 3 renderers, all steps | 121 s | 80 s |
| Processor time for it | 24 min | 7 min |
| Size of those 30 s | 25.4 MB | 30.9 MB |

Four 2-second pieces, each against its own lossless render (the first and last with a large camera picture, the others mostly graphics). `av1_nvenc` at `--cq 24` is the default because it is the smallest one tried that is not clearly behind anywhere:

| | 0.1.1: Mbit/s | PSNR | XPSNR | VMAF | `--cq 24`: Mbit/s | PSNR | XPSNR | VMAF |
|---|---|---|---|---|---|---|---|---|
| camera 1 | 15.5 | 49.2 | 43.5 | 96.8 | 32.7 | 51.7 | 45.9 | 97.0 |
| graphics 1 | 8.2 | 53.8 | 49.1 | 97.1 | 10.2 | 56.8 | 50.8 | 97.3 |
| graphics 2 | 4.4 | 56.8 | 51.6 | 97.5 | 5.4 | 57.1 | 51.4 | 97.4 |
| camera 2 | 18.1 | 49.9 | 44.0 | 97.3 | 28.8 | 52.3 | 46.3 | 97.7 |

- Colours: on lossless renders the shader differs from zscale's conversion by 0.2 to 0.4 of 1023 on average, with no shift (0.01). Version 0.1.1 was 1 to 2 steps too dark in the light parts, because swscale made the RGB.
- Banding (CAMBI for PQ, lower is better; visible from about 5): 1.3 to 2.4, and 1.2 to 2.1 with 0.1.1.
- HLG output is bit-identical to 0.1.1 (120 frames).
- The way over an HLG file, for what melt can't write as PQ: converting and encoding at 77 frames per second, against 41 with SVT-AV1. Tried with `av1_nvenc` and `hevc_nvenc`.
- YouTube, with a 15 s upload: its SDR version used the attached table. Flat areas of its thumbnails are within 5 of 255 of the table applied by ffmpeg (light card 234/231/223, expected 234/233/225).
- Not tested: a whole long video, and the HDR version that YouTube makes.

Version 0.2.0 with melty v0.2.2: the demo as HDR10, all 1200 frames and verified. 30 clips of 2 to 3 frames with gaps, `--retries 0`: 6 of 6 renders, against 1 of 3 with v0.2.1.

Two looks at each frame (`-multipass qres`, version 0.2.1): with one look, the keyframe every 2 seconds was visibly worse than the frames around it. Four seconds of a Blender scene in 4K HDR10 at `--cq 24`, against the same render at `--cq 1`: the keyframes went from 60.1 and 59.6 dB (PSNR) to 65.6 and 65.0, the average from 63.1 to 64.5, and the file grew by 3 %.

## Drawing scenes (0.2.2, 2026-12-23)

Six 4K60 scenes in an HLG video, 1380 frames, on an otherwise idle machine, one run each:

| | Time | RAM | Graphics memory |
|---|---|---|---|
| 0.2.1: draw, convert and check, one scene after the other | 132 s | | |
| the next scene is drawn while the last one is converted and checked | 106 s | 10.6 GB | 3.2 GB |
| the same with two scenes at a time | 74 s | 12.8 GB | 4.1 GB |
| three at a time | 65 s | 17.3 GB | 5.4 GB |

Six scenes of a real video, 6458 frames, up to 4K60, one of them mostly Three.js and one transparent, with a memory cap of 12 GB:

| | Time | RAM |
|---|---|---|
| 0.2.1 | 367 s | 9.4 GB |
| one scene at a time, converting and checking meanwhile | 299 s | 11.9 GB |
| two at a time, those with Three.js alone (default) | 230 s | 8.9 GB |

They found what the first six don't show:

- Two scenes with much Three.js fill 8 GB of graphics memory. The browser then loses the 3D picture without an error, and four such scenes took 245 s instead of 144 s. So they are drawn alone, and a lost picture is an error.
- Remotion's bundler changes the folder of the whole process while it runs. So scenes are bundled one at a time.
- FFmpeg held 7.2 GB for one transparent 4K scene, with a thread for each of 32 cores. With 16 it holds 4.9 GB, is as fast and writes the same frames.

The first table is from before Three.js scenes were drawn alone. In it, the Three.js scenes are bit-identical in all runs. Scenes with text differ a little from run to run, also when each is drawn alone (54 dB or more, PSNR of the worst frame).

## Drawing one scene (after 0.2.4, 2026-12-24)

Only the drawing, without converting and checking, 4K60, two runs each:

| | 0.2.4 | After |
|---|---|---|
| Three.js, the ring of the demo, 240 frames | 15.4, 14.7 s | 9.0, 8.9 s |
| Three.js, the cubes of the website's film, 240 frames | 23.7, 23.1 s | 9.6, 9.5 s |
| Three.js, the metal of the website's film, 240 frames | 20.1, 20.5 s | 9.3, 9.4 s |
| Remotion with Remotion's own browser, a bar chart, 240 frames | 11.4, 11.4 s | 6.3, 6.5 s |
| Blender, Cycles, 2 million faces, 32 samples, 12 frames with its start | 52.6, 51.3 s | 38.6, 38.6 s |

- Three.js: the cubes and the metal are bit-identical. In the ring 0 to 3 of 120 frames differ from run to run, in at most 395 pixels on thin edges (61 dB, PSNR of the worst frame).
- Three.js, memory: 0.2.4 takes up to 9.5 GB for one 4K scene of 240 frames, now it is 3.0 GB, and 2.9 GB with 720 frames. Chrome keeps every frame that was sent until JavaScript's garbage is collected, which nothing makes it do; now the worker that sends them is replaced every 16 frames.
- Remotion: the two browsers differ by 45 to 52 dB, because one hands over JPEGs. Both are about as far from a lossless picture (42 to 47 dB).
- Cycles: as far from 0.2.4 as two runs of 0.2.4 from each other (60 dB).
- Six scenes of a real video together, with converting and checking, take 79 s instead of 90 s: what is left is mostly the conversion to HLG and, for transparent scenes, writing ProRes.

## Frames that stay on the graphics card (0.2.3 with melty v0.3.0, 2026-12-24)

The same clips and projects, rendered by melty v0.2.2 and v0.3.0. All frames and the sound are identical.

| | v0.2.2 | v0.3.0 |
|---|---|---|
| 30 s of a real video in HDR10 | 73 s | 45 s |
| the demo (HLG) | 35 s | 24 s |
| the film of the website (SDR) | 54 s | 43 s |
| 15 s of a vertical Short | 24 s | 21 s |
| three stretches of 10 s of the real video at once, picture only | 57 s | 28 s |

The whole 15-minute video in HDR10, 55,420 frames with sound, `--preset youtube --memory-max 12G`, one run each:

| | Renderers | Picture | Frames per second | RAM of all melts |
|---|---|---|---|---|
| Meltor 0.2.2, melty v0.2.2 | 1 | 2213 s | 25 | 5.7 GB |
| Meltor 0.2.3, melty v0.3.0 | 3 | 759 s | 73 | 9.5 GB |

Both files pass every check, with the same sound and light levels. Their pictures are 60 dB (PSNR) or more apart in three stretches of 10 s, because the encoder starts anew at each piece.

- One renderer of a 4K60 video uses up to 2.7 GB of RAM, so Meltor counts 4 GB for each, not 6.5. With a cap of 12 GB that is three renderers instead of one.
- While other programs fill the graphics memory, the driver moves pictures into the RAM: up to 5 GB for each renderer, and 6.6 GB with v0.2.2. If one is killed for it, Meltor goes on with one less. Tried with a cap of 5.5 GB and 2 GB of graphics memory taken: 60 s of HDR10 complete, 3600 of 3600 frames.
- Three are faster than two: the demo 25 s against 29 s, a minute of HDR10 65 s against 71 s.
- An encoder that can't start, and a full disk, end melt with an error. Before, melt crashed, or went on and called it a success.
- Tried only on one graphics card, an RTX 4070 laptop with 8 GB.

## Not tested

The files were checked by numbers, and 12 frames of the long video by eye. Nobody has opened a project of this version in Shotcut's window, and no SVG image was tried in an HLG video. See also the [known limits](status.md#known-limits).
