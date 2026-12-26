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

## Drawing one scene (0.2.5, 2026-12-24)

Only the drawing, without converting and checking, 4K60, two runs each:

| | 0.2.4 | 0.2.5 |
|---|---|---|
| Three.js, the ring of the demo, 240 frames | 14.5, 14.1 s | 9.4, 9.1 s |
| Three.js, the cubes of the website's film, 240 frames | 23.2, 23.0 s | 10.3, 10.4 s |
| Three.js, the metal of the website's film, 240 frames (before the change that saves memory) | 20.1, 20.5 s | 9.3, 9.4 s |
| Remotion with Remotion's own browser, a bar chart, 240 frames | 11.4, 11.4 s | 6.3, 6.5 s |
| Blender, Cycles, 2 million faces, 32 samples, 12 frames with its start | 52.6, 51.3 s | 38.6, 38.6 s |

- Three.js: the cubes and the metal are bit-identical. In the ring 0 to 3 of 120 frames differ from run to run, in at most 395 pixels on thin edges (61 dB, PSNR of the worst frame).
- Three.js, memory: 0.2.4 takes up to 9.5 GB for one 4K scene of 240 frames, now it is 3.0 GB, and 2.9 GB with 720 frames. Chrome keeps every frame that was sent until JavaScript's garbage is collected, which nothing makes it do; now the worker that sends them is replaced every 16 frames.
- Remotion: the two browsers differ by 45 to 52 dB, because one hands over JPEGs. Both are about as far from a lossless picture (42 to 47 dB).
- Cycles: as far from 0.2.4 as two runs of 0.2.4 from each other (60 dB).
- Six scenes of a real video together, with converting and checking, take 76 and 74 s instead of 93 and 101 s, measured before transparent clips became PNG. What is left is mostly converting them. They still need up to 10.6 GB of RAM.

## Transparent clips as PNG (0.2.5, 2026-12-24)

MLT gives movit every clip with transparency as RGBA of 8 bits, also a ProRes 4444. So Meltor stores just that, without loss, as PNG in a `.mov`.

| | ProRes 4444 | PNG |
|---|---|---|
| All transparent clips of a real 15-minute video | 9.6 GB | 1.7 GB |
| All clips of that video | 11.1 GB | 3.15 GB |
| Reading a full 4K frame, two threads | 28 to 29 ms | 16 to 19 ms |
| Final render in HLG, 2160 frames, three renderers | 31.5, 31.1 s | 30.7, 30.7 s |
| Final render in SDR, 1440 frames, three renderers | 23.4, 23.4 s | 22.6, 22.8 s |

- The frames of the final render are identical, for both. New conversions to HLG differ a little from the old ones, because they skip a step through YUV (62 dB on average in the final frames).
- An SDR video now converts its transparent clips too: about a minute more for 45 s in 4K60. Before, the plugin's file was used as it was.
- Not tried: opening such a project in Shotcut's window.

## The bitrate limit of NVENC (0.2.5, 2026-12-24)

Without a maximum of its own, NVENC keeps to the one of the video's level, whatever quality is asked for: 40 Mbit/s for HEVC in 4K60. Now it is 800 Mbit/s.

| | With the limit | Without |
|---|---|---|
| Converted clip, 3 s of very detailed picture | 12 MB, 38.7 dB | 89 MB, 47.4 dB |
| Converted clip, a real scene | 8.2 MB, 60.9 dB | 8.5 MB, 61.3 dB |
| Final render of the detailed picture, `av1_nvenc`, `--cq 18` | 121 Mbit/s | 197 Mbit/s |
| Final render of a real video, 3 times 10 s, `--cq 24` | 26.5, 33.0, 26.4 Mbit/s | 26.0, 32.0, 26.9 Mbit/s |

So only very detailed videos get larger. Some hardware players may not play those.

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

## HTML pages (not published yet, 2026-12-25)

RTX 4070 laptop, 4K, Meltor's browser. Other programs were using the computer (load 7 to 10 of 32 threads), so take these as rough numbers. "Tabs" draw at the same time.

| How the picture leaves the browser | 1 tab | More tabs |
|---|---|---|
| Screenshot, PNG | 8 fps | 12 (4 tabs) |
| Screenshot, JPEG at quality 100 | 17 | 24 (4 tabs) |
| Canvas, RGBA | 18 | 38 (4 tabs) |
| **Canvas, YUV 4:2:0 made by the graphics card** (the plugin, opaque) | 40 | **59** (3 tabs) |
| Transparent, screenshot PNG | 23 | 31 (4 tabs) |
| **Transparent, canvas** (the plugin, a lower third, encoder included) | 30 | **44** (3 tabs) |

The screenshot rows are the capture alone, with a simpler page than the plugin's rows. A whole clip, with the start of the browser and the encoder: 34 to 52 fps opaque, over several runs. For transparent clips a fast PNG replaces ProRes 4444 as the file in between: 104 instead of 16 fps in FFmpeg, and without loss.

- Colours: six patches, opaque and transparent, are within 2 of 1023 of Rec.709 in the finished SDR video.
- The same frames from one tab, from three and drawn alone are bit-identical in the tests (160x90) and in 158 runs of a page full of effects in 720p. In 4K there are [two exceptions](status.md#known-limits).

### Full graphics memory

Chrome leaves out parts of a page when the graphics memory is full, and reports nothing. Tried on purpose, with a program that takes the memory (8 GB card, 6.9 GB free; a page full of effects, every fifth frame compared without losses):

- Without a check, 140 runs with different amounts of memory left gave 1338 wrong pictures. One tab instead of three needs only 0.4 GB less. In 56 runs in 4K where the memory was taken for a while or for good at a random moment, 10 had wrong pictures, all with 620 MiB or less free at some moment.
- With the check (`packages/meltor/src/browser/memory.ts`), 49 runs, most at random moments: of 44 with HTML pages and Remotion scenes, 42 had only right pictures, and 2 ended with an error that says how much is free and needed. In 2 of 5 with a Three.js scene, one or two frames differed a little (up to 13 of 255); that scene does the same with all the memory free.
- What it costs: nvidia-smi uses 9 % of one processor core while a scene is drawn. The same clips take as long as before.
