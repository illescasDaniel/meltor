# Write a plugin

A plugin is a function that returns a `Clip`. Meltor does the rest: change detection, the GPU queue, colour conversion, the checks and the timeline.

```ts
import type { Clip } from "@danielxir96/meltor";
import { must } from "@danielxir96/meltor";

export function countdown(from: number): Clip {
  return {
    name: "countdown",
    plugin: "my-countdown 1",              // another version renders again, unless there is a `recipe`
    file: "countdown.ts",                  // for messages
    options: { from },                     // so do other options
    inputs: () => [import.meta.filename],  // and changes in these files
    output: (ctx) => ({ width: ctx.video.width, height: ctx.video.height, fps: 30, frames: from * 30, color: "sdr", intermediate: true }),
    gpu: false,                            // drawn and encoded on the processor
    async render(out, ctx) {
      const { width, height } = ctx.output;
      await must("countdown", ctx.engine.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i",
        `color=black:s=${width}x${height}:r=30:d=${from},drawtext=text='%{eif\\:ceil(${from}-t)\\:d}':fontcolor=white:fontsize=${height / 2}:x=(w-tw)/2:y=(h-th)/2`,
        "-c:v", "ffv1", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-f", "matroska", out]);
    },
    tiles: false,                          // not browser screenshots: skip the check for black blocks
  };
}
```

`intermediate: true` in `output` says that the file is only a step on the way: lossless, large and quick to write. Meltor then always encodes the clip that it keeps, when it is the turn of this video on the graphics card. Without it, a file that has the size, rate and colour of the video is kept as it is, and others are converted.

The file has exactly the size and the number of frames that `output` said, or the render stops. So does a picture of `still`.

Clips with `gpu: true` render one at a time. An encoder on the graphics card (NVENC) uses it too: a plugin that writes with one needs `gpu: true`. With `parallel: true` too, one may render next to another such clip, but never two whose `file` has the same name. So keep temporary files in a folder of the scene's name, and don't change anything of the whole process, such as its folder.

A plugin that gets updates can set `recipe: "my-countdown 1"` too: the version that last changed how clips look. Finished clips are then kept until the recipe changes.

A clip that is only sound, such as a spoken sentence, is a `SoundClip`: `kind: "sound"`, the same `name`, `plugin`, `options`, `inputs` and `gpu`, an `estimate` of its length for `--check`, and a `maker`. Meltor gives the maker all clips it has to make at once, so a large model is loaded once. It writes each as a WAV to `part.out` and calls `part.done(words)`, with the times of the words if it knows them.

A clip with a picture can be made from such sounds, as a talking face is from a sentence. List them in `sounds`: Meltor makes them first. `ctx.sound(clip)` then has the length, the words and the finished `file`; put that file into `inputs`, so that a changed sentence draws the clip again. Before the sound is made, as with `--check`, there is no `file`, and the times are the estimate.

A plugin whose work is done by a model in Python finds its setup in `@danielxir96/meltor/python`: `PythonSetup` installs a fixed Python, packages and models after it showed the sizes and asked, checks every file by its sha256, and stores packages that several plugins use once. `pythonCommand` is its command with `setup` and `remove`, and `runPython` runs a script on a job. [The talking-head plugin](../packages/meltor-plugin-talking-head/src) uses all three.

Add `still(second, out, ctx)`, which writes one PNG, to make `--stills` quick. `@danielxir96/meltor/browser` has the parts for plugins that draw in a browser: bundling, the page, the check that the graphics card is used.

A scene can hang, for example in an endless loop. `ctx.stallSeconds` is how long Meltor's user wants to wait for a sign of life (`--stall-seconds`; 0: for ever). `Browser.launch(file, { stallSeconds: ctx.stallSeconds })` watches the pages: when none of them answers for that long, all calls that wait for one fail. If frames arrive on another way than as answers, call `browser.progress()` for each. Older versions of Meltor have neither, and wait for ever.

Two more, for clips that are made from something slow or stand still:

- `prepare(ctx, gpu)` makes files the clip needs, such as the words of a recording, before Meltor looks at its inputs. It is not called with `--check`.
- `render` of a clip with `alpha` can write each different picture once and answer with `{ holds: [12, 30, ...] }`, the frames each one stays. At 4K60 in HLG, a second of transparent pictures otherwise costs several seconds of conversion.

The plugins in [packages](../packages) are complete examples; [the VHS one](../packages/meltor-plugin-vhs/src/index.ts) is the shortest.
