# meltor-plugin-captions

Word-by-word captions for a [Meltor](https://www.npmjs.com/package/@danielxir96/meltor) video, from its voice. The words are heard on your computer: no account, no cloud.

```bash
npm install meltor-plugin-captions
npx meltor-plugin-captions setup      # the speech model, 2.4 GB: shows the size and asks first
```

```ts
import { video } from "@danielxir96/meltor";
import { captions } from "meltor-plugin-captions";

export default video({ size: "4k" }, (v) => {
  const cuts = [{ path: "./takes/hello.mov", from: 2.1, duration: 14 }, { path: "./takes/demo.mov", from: 0.8, duration: 31 }];
  for (const c of cuts) v.track("camera").add(c.path, { from: c.from, duration: c.duration });
  v.voice("voice", cuts);
  v.track("captions").add(captions(cuts, { names: { "cloud code": "Claude Code" }, srt: "video.en.srt" }));
});
```

`captions()` gets the same cuts as `v.voice()`, or one file that starts at second 0. Each recording is heard once and whole, so a cut can move without listening again, and a word that a cut leaves out is not shown.

## A voice that Meltor made

A sentence of [meltor-plugin-voice](../meltor-plugin-voice/README.md) comes with the times of its words. `captions()` takes them from `v.timing()`: nothing listens, and no speech model is needed.

```ts
const line = me.say("Prices fell in May, and stayed low.");
v.audio("voice").add(line, { start: 2 });
v.track("captions").add(captions(v.timing(line)), { start: 2 });
```

Here `names` still changes words, and there is no word file to correct. An `srt` file would count from the start of the sentence.

## Correct the words

The words of `takes/hello.mov` are in `captions/hello.words.json`, one line for each phrase:

```json
[2.31, 2.52, "This"], [2.52, 2.61, "is"], [2.61, 2.98, "Melder."],
```

Correct a word there and render: only the captions are drawn again, nothing is heard again. A name that is wrong everywhere is shorter in `names`. To listen again, delete the file. Keep the folder in git: with it, another computer doesn't need the speech model.

`--check` never listens. It says that the captions still have to be rendered.

## Options

| | |
|---|---|
| `style` | `"pop"`: few large words, the spoken one in colour (default in a vertical video). `"box"`: calm lines on a dark plate (default in a wide one). Or an `.html` file of your own |
| `color`, `size`, `position` | of the spoken word; 1 = the style's size; 0 = top, 1 = bottom. In a vertical video the default stays clear of the buttons and texts of Shorts |
| `words` | most words on screen at once |
| `names` | heard → right |
| `language` | `en`, `fr`, `de`, `it`, `es`, `pt`, `el`, `nl`, `pl`, `zh`, `ja`, `ko`, `vi` or `ar`. Say it if it isn't English |
| `srt` | also write the captions to this file, for YouTube |
| `folder` | of the word files (`captions`, next to the video file) |
| `model` | `"large"` (default, the most precise) or `"small"` |

A style of your own is a page of [meltor-plugin-html](../meltor-plugin-html/README.md) that gets `meltor.props.cards`: `[{ start, end, words: [{ text, start, end }] }]`, in seconds of the clip. [The built-in one](page/captions.html) is a good start.

## The words alone

```ts
import { listen } from "meltor-plugin-captions/listen";
const { words } = await listen(["takes/hello.mov"]);   // [[{ text, start, end }, ...]]
```

## The speech model

[Cohere Transcribe 2](https://huggingface.co/CohereLabs/cohere-transcribe-2.0) (Apache-2.0), run by [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) (MIT) with Vulkan or on the processor; no Python. `setup` downloads the large one from Hugging Face into Meltor's data folder and checks its sha256, `setup --small` the small one, and `npx meltor-plugin-captions remove` deletes them. For a script or an AI agent, `--yes` answers the question; ask the owner of the computer first.

| | Download | Memory | A minute of sound on an RTX 4070 laptop | without its graphics card |
|---|---|---|---|---|
| `large` | 2.4 GB | 3.2 GB | 0.9 s | 6 s |
| `small` | 0.5 GB | 1.6 GB | 0.4 s | 2 s |

It uses the graphics card if 3.5 GB of its memory are free, and the processor if not.

MIT. The font of the styles is [Archivo](https://github.com/Omnibus-Type/Archivo) (OFL-1.1).
