"""Items of the bench: whole camera clips ("raw") and the kept takes in them ("take").

$SPEECH_BENCH is the folder with the private data and all results; nothing of it belongs in git:
data/<set>/audio/<clip>.wav (16 kHz mono), data/meta/<set>.ranges.txt (row name clip start end), data/meta/<set>.spoken.json (row-name: true text)
"""
import json, os, time, wave
from pathlib import Path
import numpy as np
ROOT = Path(os.environ["SPEECH_BENCH"])
SETS = os.environ.get("SPEECH_SETS", "news-2 aise ai-subs").split()


def wav(path, a=0.0, b=None):
    with wave.open(str(path)) as w:
        n = w.getnframes()
        i, j = int(a * 16000), n if b is None else min(n, int(b * 16000))
        w.setpos(min(i, n))
        return np.frombuffer(w.readframes(max(0, j - i)), np.int16).astype(np.float32) / 32768


def rows(s):
    out = []
    for line in (ROOT / f"data/meta/{s}.ranges.txt").read_text().splitlines():
        if line and line[0] != "#":
            r, name, clip, a, b = line.split()
            out.append((f"{r}-{name}", clip, int(a), int(b)))
    return out


def truth(s):
    f = ROOT / f"data/meta/{s}.spoken.json"
    return json.loads(f.read_text()) if f.exists() else {}


def items(kind):
    """(id, audio, true text or None)"""
    for s in SETS:
        if kind == "raw":
            for f in sorted((ROOT / f"data/{s}/audio").glob("*.wav")):
                yield f"raw/{s}/{f.stem}", wav(f), None
        else:
            t = truth(s)
            for name, clip, a, b in rows(s):
                if name in t:
                    yield f"take/{s}/{name}", wav(ROOT / f"data/{s}/audio/{clip}.wav", a, b + 1), t[name]


def run(system, kind, fn, load=0.0, known=False):
    """fn(audio) -> [{w, s, e}]; with `known`, fn(audio, text)"""
    t0, n, sec = time.time(), 0, 0.0
    for id, x, text in items(kind):
        out = ROOT / "results/words" / system / f"{id}.json"
        if out.exists():
            continue
        out.parent.mkdir(parents=True, exist_ok=True)
        ws = fn(x, text) if known else fn(x)
        out.write_text(json.dumps(ws, ensure_ascii=False))
        n += 1
        sec += len(x) / 16000
    print(f"{system} {kind}: {n} items, {sec:.0f} s of sound in {time.time() - t0:.0f} s (load {load:.1f} s)", flush=True)
