# meltor-plugin-voice

Narration for a [Meltor](https://www.npmjs.com/package/@danielxir96/meltor) video: you write the text, and a voice cloned from a short recording says it. Pictures can wait for its words. It runs on your own graphics card with [VoxCPM2](https://github.com/OpenBMB/VoxCPM), and no recording leaves your computer.

> **Clone only your own voice, or one you have permission for, and tell people that the speech is made by AI.** The model's authors [ask for that label](https://huggingface.co/openbmb/VoxCPM2) and forbid impersonation, fraud and disinformation. [More, in plain words](https://github.com/illescasDaniel/meltor/blob/main/docs/legal.md#cloned-voices).

```bash
npm install meltor-plugin-voice
npx meltor-plugin-voice setup      # shows the sizes and asks before it downloads
```

```ts
import { video } from "@danielxir96/meltor";
import { voice } from "meltor-plugin-voice";

const me = voice({ reference: "me.wav", transcript: "Exactly what I say in that recording." });

export default video({ size: "4k", fps: 60 }, (v) => {
  const line = me.say("Prices fell in May, and stayed low."), t = v.timing(line);
  v.audio("voice").add(line);
  v.track("main").add("chart.png", { duration: t.duration });
  v.track("over").add("arrow.png", { start: t.at("fell"), duration: 1 });   // when the word is said
});
```

`voice()` takes:

| Option | |
|---|---|
| `reference` | the recording: 12 to 16 seconds of clean speech in whole sentences |
| `transcript` | what is said in it, word for word |
| `seed` | another number gives another take of every sentence (default 1) |
| `pause` | seconds of silence after each text (default 0.35) |

`say(text, options)` returns a clip for `v.audio(...).add()` or a cut of [`v.voice`](https://github.com/illescasDaniel/meltor/blob/main/docs/reference.md). It has its own `seed` and `pause`, and a `name` for messages and `--force`. [`v.timing(clip)`](https://github.com/illescasDaniel/meltor/blob/main/docs/reference.md#pictures-that-follow-a-voice) tells its length and when each word is said.

Two voices in one video are two calls of `voice()`.

## How it works

- **Only what changed is spoken again**: a sentence, its options, or the recording. All missing sentences are made in one go, so the model loads once. If the run is stopped, the finished ones are kept.
- **Every sentence is checked.** A second model, from [meltor-plugin-speech](../meltor-plugin-speech/README.md), writes down what it hears. When words are missing or different, Meltor tries again, up to three times, keeps the best take and warns if it still differs. It can't hear a strange tone, so listen before you publish: `meltor video.ts --force <name>` and another `seed` give another take.
- `meltor video.ts --check` speaks nothing. It guesses the times and says so.
- After a render, `--replace-sound` puts changed sentences into the finished file, as long as no picture moves with them.

## The recording decides how it sounds

- **Pace.** The narration is as fast as the recording, and there is no setting for it: record yourself at the pace you want. From a recording with 192 words a minute, sentences came out at 155 to 237.
- **Sound.** Room, noise and microphone are cloned too. Use a quiet room and no music.
- **Transcript.** It has to match the recording word for word.
- **Length.** Long texts get faster and faster, so a text has at most 60 words. Split it into sentences or short paragraphs.

## What it needs

| | Download | On disk |
|---|---|---|
| Python 3.12 with PyTorch and CUDA | 4.3 GB | 7.2 GB |
| VoxCPM2 | 5.0 GB | 5.0 GB |
| Cohere Transcribe 2, small, which checks the sentences | 0.5 GB | 0.5 GB |

If the large speech model of the captions is there already, it checks the sentences, and the small one is not downloaded.

- An NVIDIA card with about 4 GB of free memory, and about 11 GB of free RAM while it speaks. Without a card it runs on the processor, more than ten times slower than the speech.
- Linux on x86-64. No Python of your own is needed: `setup` brings one and changes nothing else on your computer.

All versions are fixed and every file is checked by its sha256. If `setup` is interrupted, run it again: it goes on. Finished packages and all parts of the models are kept; only a package that was half downloaded starts again. Everything is in `~/.local/share/meltor/voice` and, shared with other plugins that use Python, `~/.local/share/meltor/python` (with `MELTOR_HOME` in another folder, together with Meltor's engine), and `npx meltor-plugin-voice remove` deletes what no other plugin needs. A VoxCPM2 that is in Hugging Face's cache already is used from there and stays there, and so does the speech model, which captions can use too (`npx meltor-plugin-speech remove`). For a script or an AI agent, `--yes` answers the question; ask the owner of the computer first.

On a laptop with an RTX 4070, the model loads in 14 to 22 seconds, and a sentence of 4 to 5 seconds takes 8 to 16 with its check.

## Licence

MIT. VoxCPM2 and Cohere Transcribe 2 are under the Apache 2.0 licence. Neither is included: `setup` downloads them. [More, in plain words](https://github.com/illescasDaniel/meltor/blob/main/docs/legal.md).
