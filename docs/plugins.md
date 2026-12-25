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
    output: (ctx) => ({ width: ctx.video.width, height: ctx.video.height, fps: 30, frames: from * 30, color: "sdr" }),
    gpu: false,
    async render(out, ctx) {
      const { width, height } = ctx.output;
      await must("countdown", ctx.engine.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i",
        `color=black:s=${width}x${height}:r=30:d=${from},drawtext=text='%{eif\\:${from}-t\\:d}':fontcolor=white:fontsize=${height / 2}:x=(w-tw)/2:y=(h-th)/2`,
        "-c:v", "av1_nvenc", "-cq", "18", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", out]);
    },
    tiles: false,                          // not browser screenshots: skip the check for black blocks
  };
}
```

Clips with `gpu: true` render one at a time. With `parallel: true` too, one may render next to another such clip, but never two whose `file` has the same name. So keep temporary files in a folder of the scene's name, and don't change anything of the whole process, such as its folder.

A plugin that gets updates can set `recipe: "my-countdown 1"` too: the version that last changed how clips look. Finished clips are then kept until the recipe changes.

Add `still(second, out, ctx)`, which writes one PNG, to make `--stills` quick. `@danielxir96/meltor/browser` has the parts for plugins that draw in a browser: bundling, the page, the check that the graphics card is used.

Two more, for clips that are made from something slow or stand still:

- `prepare(ctx, gpu)` makes files the clip needs, such as the words of a recording, before Meltor looks at its inputs. It is not called with `--check`.
- `render` of a clip with `alpha` can write each different picture once and answer with `{ holds: [12, 30, ...] }`, the frames each one stays. At 4K60 in HLG, a second of transparent pictures otherwise costs several seconds of conversion.

The five plugins in [packages](../packages) are complete examples; [the VHS one](../packages/meltor-plugin-vhs/src/index.ts) is the shortest.
