"""Places where a model repeats itself without end: the same 1 to 6 words, five times or more. loops.py <system> ... (all its results)"""
import json, re, sys
from common import ROOT


def loops(words, least=5):
    out, i, w = [], 0, [re.sub(r"\W", "", x["w"]).lower() for x in words]
    while i < len(w):
        for n in range(1, 7):
            k = 1
            while w[i + k * n:i + (k + 1) * n] == w[i:i + n]:
                k += 1
            if k >= least:
                out.append((words[i]["s"], words[i + k * n - 1]["e"], k, " ".join(w[i:i + n])))
                i += k * n - 1
                break
        i += 1
    return out


if __name__ == "__main__":
    for s in sys.argv[1:]:
        for kind in ("take", "raw"):
            files = sorted((ROOT / "results/words" / s / kind).glob("*/*.json"))
            found = [(f.stem, *l) for f in files for l in loops(json.loads(f.read_text()))]
            print(f"{s} {kind}: {len(files)} files, {len(found)} loops " + "; ".join(f"{f} {a:.0f}-{b:.0f} s {k}x {t!r}" for f, a, b, k, t in found[:12]))
