# meltor-plugin-speech

What was said in a video or a sound file, and when each word was. It is heard on your computer: no account, no cloud, no Python. [Meltor](https://www.npmjs.com/package/@danielxir96/meltor)'s [captions](../meltor-plugin-captions/README.md) use it, its [voice](../meltor-plugin-voice/README.md) checks its sentences with it, and so can scripts in any language.

```bash
npm install @danielxir96/meltor meltor-plugin-speech
npx meltor-plugin-speech setup          # the speech model, 2.4 GB: shows the size and asks first
npx meltor-plugin-speech listen take.mov
```

```json
{"version":1,"file":"take.mov","from":0,"duration":3.2,"model":"cohere-transcribe-2.0-Q8_0","words":[{"text":"Hello","start":0.31,"end":0.62},{"text":"everyone.","start":0.62,"end":1.05}]}
```

For subtitles or the plain text:

```bash
npx meltor-plugin-speech listen take.mov --format srt > take.srt
npx meltor-plugin-speech listen *.mov --format text --out texts
```

| Option of `listen` | |
|---|---|
| `--format` | `json` (default), `srt`, or `text`: a line for each sentence |
| `--out <folder>` | write a file for each into this folder, such as `take.json`, instead of the standard output |
| `--language` | `en`, `fr`, `de`, `it`, `es`, `pt`, `el`, `nl`, `pl`, `zh`, `ja`, `ko`, `vi` or `ar`. Default: the model finds out. Say it if you know it |
| `--processor` | leave the graphics card alone |
| `--small` | the small model, after `setup --small` |
| `--quiet` | no messages |

## For scripts

Give it many files in one run: the model is loaded once. Each file gives **one line of JSON** on the standard output, in the order of the files, as soon as it is heard. Messages go to the standard error.

| Field | |
|---|---|
| `version` | `1`. It changes if a field below goes or changes its meaning. New fields can come without that |
| `file` | the path as you gave it, without `#t=` |
| `from` | the second of the file where the part starts, 0 for a whole file |
| `duration` | seconds of sound that were heard |
| `model` | which model it was |
| `words` | in order: `text` with its punctuation, `start` and `end` in seconds **of the whole file**, also for a part. Empty if nobody speaks |
| `error` | only if this file could not be heard: why. Then `version` and `file` are the only other fields |

The command ends with 0 if every file was heard. With 1, at least one line has an `error`, or there are no lines and the standard error says why, for example because the model is not installed.

**Part of a file**: `take.mov#t=12.5,30` is second 12.5 to 30. `#t=12.5` goes to the end, `#t=,30` starts at the beginning. A word that is cut in two at an edge can be heard wrong, so leave a little room.

**Files that you know only later**: with `-` it reads one file or part from each line of the standard input and answers it at once. The model stays loaded until you close the input.

```python
import json, subprocess

LISTEN = ["npx", "meltor-plugin-speech", "listen", "--language", "en"]

def words_of(files):
    run = subprocess.run([*LISTEN, *files], stdout=subprocess.PIPE, text=True)
    return [json.loads(line) for line in run.stdout.splitlines()]

# Or one after another, with the same loaded model:
ears = subprocess.Popen([*LISTEN, "-"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
def words(part):                        # words("take.mov#t=12.5,30")
    ears.stdin.write(part + "\n"); ears.stdin.flush()
    return json.loads(ears.stdout.readline())
```

## In TypeScript

```ts
import { listen, listener, srt } from "meltor-plugin-speech";

const { words } = await listen(["a.mov", { path: "b.mov", from: 12.5, duration: 17.5 }], { language: "en" });
words[0];                               // [{ text: "Hello", start: 0.31, end: 0.62 }, ...]
srt(words[0]!);                         // subtitles

const ears = await listener();          // to decide what to hear next
const { words: more } = await ears.hear("c.mov");
ears.close();
```

`cards(words, options)` puts words on screens of a few words, as the captions do.

## How good it is

[Cohere Transcribe 2](https://huggingface.co/CohereLabs/cohere-transcribe-2.0) made the fewest mistakes of the models we compared: 49 takes to a camera, 31 minutes of English with many names, on an RTX 4070 laptop. The start of a word is compared with a separate alignment of the true text.

| | Wrong words | Word starts, median error | A minute of sound |
|---|---|---|---|
| **`large`** | **2.5 %** | **10 ms** | 0.9 s, or 6 s on the processor |
| `small` | 3.2 % | 10 ms | 0.4 s, or 2 s on the processor |
| Whisper large-v3-turbo | 4.0 % | 60 ms | 1.2 s |
| Whisper medium.en | 6.0 % | 40 ms | 2.1 s |

Two things are repaired on the way: a loud part without words is heard again by itself, because a sentence said twice can be left out, and where the model repeats itself without end, it hears shorter parts. Other languages are the model's own and were not measured here.

## What it needs

- Linux on x86-64, and Meltor's engine (`npx meltor setup`) or an FFmpeg on `PATH`.
- `large`: 2.4 GB on disk and 3.2 GB of memory. `small`: 0.5 GB and 1.6 GB. It uses the graphics card if 3.5 GB of its memory are free, and the processor if not.

[transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) (MIT) runs the model, with Vulkan or on the processor. `setup` downloads it from Hugging Face into `~/.local/share/meltor/speech` (with `MELTOR_HOME`, in that folder) and checks its sha256. If it is interrupted, run it again: it goes on where it was. `npx meltor-plugin-speech remove` deletes it. For a script or an AI agent, `--yes` answers the question; ask the owner of the computer first.

## Licence

MIT. The model is under Apache 2.0 and is not included. [More, in plain words](https://github.com/illescasDaniel/meltor/blob/main/docs/legal.md).
