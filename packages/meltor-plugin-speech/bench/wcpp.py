"""whisper.cpp on the kept takes: wcpp.py <whisper-cli> <model.bin> <dtw preset> <name> [more options]. Writes <name> (times of its tokens) and <name>-dtw."""
import json, os, subprocess, sys, tempfile, time, wave
from pathlib import Path
import numpy as np
from common import ROOT, items
cli, model, preset, name, *more = sys.argv[1:]


def words(tokens, start, end):
    out = []
    for t in tokens:
        if t["text"].startswith("[_") or not t["text"].strip():
            continue
        a, b = start(t), end(t)
        if t["text"][0] == " " or not out:
            out.append({"w": t["text"].strip(), "s": a, "e": b})
        else:
            out[-1]["w"] += t["text"].strip(); out[-1]["e"] = b
    return out


with tempfile.TemporaryDirectory(dir=os.environ.get("TMPDIR")) as d:
    ids, sec = [], 0.0
    for id, x, _ in items("take"):
        with wave.open(f"{d}/{len(ids)}.wav", "wb") as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes((x * 32767).astype(np.int16).tobytes())
        ids.append(id); sec += len(x) / 16000
    t0 = time.time()
    subprocess.run([cli, "-m", model, "-l", "en", "-ojf", "-np", "-bs", "5", "-nfa", "-dtw", preset, *more, *[f"{d}/{i}.wav" for i in range(len(ids))]], check=True, stdout=subprocess.DEVNULL)
    took = time.time() - t0
    for i, id in enumerate(ids):
        tokens = [t for s in json.loads(Path(f"{d}/{i}.wav.json").read_text(errors="replace"))["transcription"] for t in s["tokens"]]
        tokens = [t for t in tokens if not t["text"].startswith("[_")]
        for k, t in enumerate(tokens):
            t["next"] = tokens[k + 1]["t_dtw"] / 100 if k + 1 < len(tokens) else t["offsets"]["to"] / 1000
        for system, ws in ((name, words(tokens, lambda t: t["offsets"]["from"] / 1000, lambda t: t["offsets"]["to"] / 1000)),
                           (name + "-dtw", words(tokens, lambda t: t["t_dtw"] / 100, lambda t: t["next"]))):
            out = ROOT / "results/words" / system / f"{id}.json"
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(ws, ensure_ascii=False))
print(f"{name} take: {len(ids)} items, {sec:.0f} s of sound in {took:.0f} s with loading")
