"""Speech that a system left out: gaps between its words that are as loud as its words. holes.py [-v] <system> ... (camera clips)"""
import json, sys
import numpy as np
from common import ROOT, items
systems = [a for a in sys.argv[1:] if a != "-v"]
level = lambda x: 20 * np.log10(np.sqrt(np.mean(x[: len(x) // 320 * 320].reshape(-1, 320) ** 2, axis=1)) + 1e-6)  # 20 ms
found = {s: [] for s in systems}
for id, x, _ in items("raw"):
    db = level(x)
    for s in systems:
        f = ROOT / "results/words" / s / f"{id}.json"
        if not f.exists():
            continue
        ws = json.loads(f.read_text())
        if not ws:
            continue
        said = np.zeros(len(db), bool)
        for w in ws:
            said[int(w["s"] * 50):int(w["e"] * 50) + 1] = True
        loud = np.median(db[said]) - 12
        ends = [0.0] + [w["e"] for w in ws]
        starts = [w["s"] for w in ws] + [len(x) / 16000]
        for a, b in zip(ends, starts):
            if b - a >= 1 and (t := np.sum(db[int(a * 50) + 5:int(b * 50) - 5] > loud) / 50) >= 0.5:
                found[s].append((id, a, b, t))
for s, h in found.items():
    print(f"{s}: {len(h)} gaps with {sum(t for *_, t in h):.0f} s of loud sound")
    if "-v" in sys.argv:
        for id, a, b, t in h:
            print(f"   {id:24s} {a:7.1f} to {b:7.1f}, loud for {t:.1f} s")
