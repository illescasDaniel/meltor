"""Could meltor-plugin-speech do what the voice plugin's own recogniser (Whisper small on the processor) does: find wrong words
in sentences that were made from a text, and say when each word is? Runs with the voice plugin's Python, with its own comparison.
voice.py <items.json> <whisper folder>   items: [{"file", "text", "right": true if the text is what is said}]"""
import json
import re
import statistics
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace as NS
import numpy as np
import soundfile
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "../../meltor-plugin-voice/python"))
import meltor_voice as V

items = json.load(open(sys.argv[1]))
sounds = {i["file"]: soundfile.read(i["file"], dtype="float32")[0] for i in items}


def pauses(x):
    """Silences of 0.15 s and more, from the loudness alone, with speech on both sides."""
    n = V.RATE // 200
    db = 20 * np.log10(np.sqrt((x[: len(x) // n * n].reshape(-1, n) ** 2).mean(1)) + 1e-9)
    on, out, last = db > db.max() - 38, [], None
    for k in np.flatnonzero(on):
        if last is not None and k - last > 30:
            out.append(((last + 1) / 200, k / 200))
        last = k
    return out


def whisper():
    from faster_whisper import WhisperModel
    m, kept = WhisperModel(sys.argv[2], device="cpu", compute_type="int8"), {}
    def hear(file):
        import librosa
        s, _ = m.transcribe(librosa.resample(sounds[file], orig_sr=V.RATE, target_sr=16000), word_timestamps=True, beam_size=5)
        return [w for x in s for w in x.words]
    return hear


def speech(*options):
    p = subprocess.Popen(["node", str(HERE / "../dist/cli.js"), "listen", "--quiet", "--processor", *options, "-"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    def hear(file):
        p.stdin.write(file + "\n"); p.stdin.flush()
        return [NS(word=w["text"], start=w["start"], end=w["end"]) for w in json.loads(p.stdout.readline())["words"]]
    return hear


for name, make in {"whisper small": whisper, "speech small": lambda: speech("--small"), "speech small en": lambda: speech("--small", "--language", "en"), "speech large": speech}.items():
    hear, took, heard = make(), [], {}
    hear(items[0]["file"])  # loads it
    for f in sounds:
        t = time.time(); heard[f] = hear(f); took.append(time.time() - t)
    false, missed, starts, ends = [], [], [], []
    for i in items:
        words, wrong, count = V.listen(NS(transcribe=lambda *a, **k: ([NS(words=heard[i["file"]])], None)), sounds[i["file"]], i["text"])
        if i["right"] and wrong:
            false.append((i["file"].split("/")[-1], wrong))
        if not i["right"] and not wrong:
            missed.append((i["file"].split("/")[-1], i["text"]))
        if i["right"]:
            for a, b in pauses(sounds[i["file"]]):
                ends.append(min(abs(w["end"] - a) for w in words)); starts.append(min(abs(w["start"] - b) for w in words))
    right = sum(i["right"] for i in items)
    ms = lambda e: f"median {1000 * statistics.median(e):.0f} ms, worst tenth from {1000 * sorted(e)[int(len(e) * .9)]:.0f} ms"
    print(f"\n{name}: {sum(took) / len(took):.2f} s a sentence; warns for {len(false)} of {right} right ones, misses {len(missed)} of {len(items) - right} wrong ones; {len(starts)} pauses: start after {ms(starts)}; end before {ms(ends)}")
    for x in false[:12]: print("   warns:", *x)
    for x in missed[:12]: print("   misses:", *x)
