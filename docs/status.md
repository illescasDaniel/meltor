# Status (2026-12-26)

Not released yet: only the pieces of the picture that changed are rendered again (`--fresh`: all). Keyframes have easing. `duck` lowers music while someone speaks. `speed` plays clips faster or slower, with their pitch. `filters.lut` takes `.cube` tables; they stay on the graphics card with a melty newer than v0.3.1, and with older ones HDR10 needs a second encode for them. A render and `meltor verify` warn about black, still and flashing parts. `--json`, `--sheet` and `meltor docs craft` are for AI agents. Projects saved by Shotcut, whose times are clock times, render, also with dissolves and markers. `--check` finds missing files and filters that melty is built without, `meltor verify --project` compares size, frame rate and colours, and `meltor sync` says when the sound is not in the source. A fade on the lowest track, or over a gap, goes to black, and every JPG and transparent picture is right in an HLG video. `roundedCorners` takes its radius in pixels, twice as round as before. Voices are in time at every frame rate. A scene in the browser that hangs, opens a dialog or leaves its page ends the render, and a plugin that writes another size than it said is an error. Tested without a graphics card so far: pieces and colour tables with the real melt and movit on the processor, without NVENC. To do on a real one: a 4K render with these, and how long the look through its picture takes.

Version 0.2.7 (2026-12-26): five new plugins, all 0.1.0. [HTML pages](../packages/meltor-plugin-html) as clips, opaque or transparent; a [voice](../packages/meltor-plugin-voice) that says text, cloned from a recording; [captions](../packages/meltor-plugin-captions) that show each word when it is said; their [speech recognition](../packages/meltor-plugin-speech), also a command for scripts; and a [talking head](../packages/meltor-plugin-talking-head), a recording of you whose mouth says another sound. Clips can be only sound, and pictures can follow their words (`v.timing`). `--replace-sound` stops when the picture was rendered from something else, not only when its length differs. With melty v0.3.1, sound cut from Opus, MP3 and AAC files starts exactly on time, and the text of SVG files uses the system's fonts. Remotion and Three.js 0.1.4 keep nothing that was drawn with too little graphics memory.

Version 0.2.6 (2026-12-25): the Manim plugin 0.1.0, for maths and explainer scenes in Python. The sound's peaks are limited to -1 dBFS (`--peak`). `meltor sound` measures the sound without a render, and `--replace-sound` gives a finished file the sound as it is now, with its picture copied. The sound of a cut is exact, also from an MKV. `meltor docs` shows the documentation of the installed version, offline. A plugin can say that its file is only a step on the way (`intermediate`), and Meltor then encodes the clip that it keeps.

Version 0.2.5 (2026-12-25): transparent clips take a fraction of the space (1.7 GB instead of 9.6 in a real video), with the same picture. Very detailed scenes and videos keep their quality: NVENC held them to 40 Mbit/s. Scenes are drawn faster: Three.js about twice as fast and with a third of the memory, Remotion up to twice, with Remotion's own browser, which is installed by itself, Cycles up to 1.35 times. Every clip is rendered once more. Plugins: Remotion and Three.js 0.1.3, Blender 0.1.2.

Version 0.2.4 (2026-12-24): a scene that is on the timeline with different lengths is drawn once, unless its picture depends on the length. A render with `--force` that is stopped or fails keeps the clip that was finished before.

Version 0.2.3 (2026-12-24): the final render is up to about twice as fast, with the same picture, and more renderers fit under a memory cap. With melty v0.3.0 frames go from the graphics card straight to its encoder, and a render that fails ends at once.

Version 0.2.2 (2026-12-23): scenes are drawn faster, two at a time, while finished ones are converted and checked. A plugin's update doesn't render clips again unless its pictures change. `--clean` lists and deletes clips that a video no longer uses. Plugins: Remotion, Three.js and VHS 0.1.2, Blender 0.1.1.

- [x] Phase 1: library, `.mlt` writer, three plugins, change detection, command, setup.
- [x] Phase 2: validate, verify, render and HDR10.
- [x] Publish to npm.
- [x] HDR10 in one encode, on the graphics card. YouTube makes the right SDR version from it.
- [x] Blender plugin (`meltor-plugin-blender`).
- [x] Manim plugin (`meltor-plugin-manim`).
- [ ] Voice plugin (`meltor-plugin-voice`): done, not published yet.
- [ ] Talking-head plugin (`meltor-plugin-talking-head`): done, not published yet.
- [x] Use it in real videos: a long 4K60 HDR10 one and three vertical Shorts.
- [x] Draw scenes faster.
- [x] Render without copying frames through the RAM.

What was tested, with numbers: [evaluation.md](evaluation.md).

## Known limits

- Blender clips are SDR; an HLG video converts them like the others. Tried only with Blender 5.3, on one machine.
- HTML pages: two renders of a frame can differ by up to 2 of 255 in a few pixels of text that changes its size (seen in 4K, depending on what the tab drew before).
- Scenes drawn in a browser (HTML, Remotion, Three.js) are drawn again or refused when the graphics memory runs short, because Chrome then leaves out parts of the picture and says nothing. This needs `nvidia-smi`, looks at the first graphics card, and keeps a reserve: a 4K clip of a page full of effects needs about 3.6 GB free, though it may come out right with less.
- Manim clips are SDR and drawn on the processor. Tried with Manim 0.18.1, 0.19.0, 0.20.1 and 0.22.1; 0.30, an alpha now, is refused.
- The voice plugin follows the pace of its recording and can't be told to speak slower. It was tried in English, with one graphics card. Its check hears wrong or missing words, not a strange tone: listen before you publish.
- The talking-head plugin draws a face with 512 x 512 pixels, so a large face is soft. Very fast speech fits the lips less well, and the inside of the mouth is its weak spot. It takes 5 minutes for a minute. It was tried with one person, in English, with one graphics card. HLG takes in an SDR video, or next to SDR takes, are converted by the plugin's own formulas, whose saturated colours differ a little from Meltor's.
- VHS needs an FFmpeg with x264 on `PATH`, which the engine's is not. Everything else uses the engine's.
- Text in an SVG image needs fontconfig (`fc-match`, `fc-list`) and a font on the system; without them there is a warning. The engine's Qt has no fontconfig, so a render reads a copy of the file with the fonts that Meltor chose (`svg-text.ts`). A letter that no font has is an empty box, with a warning. Emoji are drawn in colour, but the engine leaves them out in rotated or skewed text; Meltor warns when a file has both.
- Saturated colours in transparent clips are up to about 2.5 % off in an HLG video (pure red 670 instead of 689 of 1023).
- Not tried: other NVIDIA cards than an RTX 4070 laptop, other distributions than CachyOS, a machine without systemd.
