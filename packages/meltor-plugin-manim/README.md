# meltor-plugin-manim

[Manim](https://www.manim.community) scenes as clips in a [Meltor](https://www.npmjs.com/package/@danielxir96/meltor) video: maths and explainer animations, written in Python.

```bash
npm install meltor-plugin-manim
uv tool install manim     # or: uv add manim, pip install manim
```

This is Manim Community, version 0.18 to 0.22. Meltor takes the one in `MELTOR_MANIM` (the path of its `manim` command), then `.venv/bin/manim` in the project's folder or one above it, then the one on `PATH`. `MathTex` and `Tex` also need [LaTeX with dvisvgm](https://docs.manim.community/en/stable/installation.html); `Text`, shapes and graphs without numbers don't. FFmpeg is Meltor's (Manim 0.18 wants one on `PATH` too).

```python
# scenes/proof.py
from manim import *
import meltor

class Pythagoras(Scene):
    def construct(self):
        formula = MathTex("a^2 + b^2 = c^2", color=meltor.props["color"])
        self.play(Write(formula), run_time=2)
        self.wait(1)
```

```ts
import { manim } from "meltor-plugin-manim";
v.track("main").add(manim("./scenes/proof.py", { props: { color: "#19C3B1" } }));
v.track("front").add(manim("./scenes/labels.py", { scene: "Label", alpha: true }), { start: 2 });
```

| Option | |
|---|---|
| `scene` | the class to draw; needed when the file has more than one |
| `props` | values for the scene, in `meltor.props` |
| `alpha` | transparent background |
| `width`, `height` | default: the video's size |
| `inputs` | more files and folders that decide the picture |
| `cwd` | folder that relative paths and `manim.cfg` start from (default: the scene's) |
| `name` | short name for messages and `--force` (default: the scene's, or the file's) |
| `processes` | how many draw the scene together (default: 1 to 8, as many as help) |

## Length

A scene is as long as its animations and waits. A shorter `duration` on the timeline cuts it; a longer one is an error, unless `hold: true` keeps its last frame on screen. To make the scene itself fit, give it the seconds in `props`.

Manim rounds every wait down to whole frames, which at 59.94 fps loses almost one each time. Here a wait in which nothing moves ends on the frame that is right for the whole scene, so a voice stays in time with it.

## What decides that a scene is drawn again

The scene's file, the modules of yours that it imports, the images, SVGs, fonts and data that it opens, `manim.cfg`, the options and Manim's version. Meltor finds them by running the scene once and drawing only a few frames, when something changed: that takes about two seconds, and longer for formulas that LaTeX has not made yet. List what else it uses in `inputs`: files that LaTeX reads, or the output of other programs.

## Good to know

- `import meltor` also has `width`, `height` and `fps`. To try a scene with Manim's own command, put `props` behind a `try`.
- The size, the frame rate and the output are Meltor's, whatever `manim.cfg` or the scene say. The picture is 8 units high and as wide as the video's shape makes it, also in a vertical video; `config.frame_height` and `config.frame_width` in the scene's file change that.
- **The scene runs several times**, once in each process, so it must do the same every time. Random numbers do. If it uses the time of day or something from the network, set `processes: 1`, and read that from a file in `inputs`.
- `Text` finds the fonts of the system. For a file of yours use `register_font`, with a `.ttf` or `.otf`: a web font (`.woff2`) is not read.
- A clip has no sound: `add_sound` gives a warning with the second to use on an audio track.
- Manim's OpenGL renderer is not used. In a 4K60 scene it was not faster.
- Manim draws SDR. Meltor converts the clip for an HLG video, like those of the other plugins.

## Speed

Each process runs all of the scene's code but draws only its share of the frames. Meltor times a few frames first and starts more than one process only when that helps. At 4K60, on a laptop with 32 threads that also did other work:

| Scene | Manim's own command | Here |
|---|---|---|
| lines and text that move (378 frames) | 9 s | 7 to 9 s, 1 process |
| a 3D surface that turns (60 frames) | 15 s | 5 to 6 s, 8 processes |

Simple scenes end near 50 frames per second, which is what one FFmpeg takes in at that size. After that Meltor converts the clip once.

## Licence

MIT, and so is Manim, which is not included: the plugin starts the one you installed. Your scenes and videos are yours. [More, in plain words](https://github.com/illescasDaniel/meltor/blob/main/docs/legal.md).
