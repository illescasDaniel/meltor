"""Word times against a reference (default: MFA, which knew the text): times.py [-r <reference>] [-v] <system> ...
Only words that both have, matched in order. Errors in milliseconds; + is later than the reference."""
import difflib, json, re, sys
import numpy as np
from common import ROOT, items
args = sys.argv[1:]
verbose = "-v" in args and not args.remove("-v")
ref = "mfa"
if "-r" in args:
    i = args.index("-r"); ref = args[i + 1]; del args[i:i + 2]
key = lambda w: re.sub(r"[^a-z0-9]", "", w.lower())


def load(system, id):
    if system == "mfa":
        _, s, name = id.split("/")
        f = ROOT / f"results/mfa/daniel/{s}_{name}.json"
        return [(key(w), a, b) for a, b, w in json.loads(f.read_text())["tiers"]["words"]["entries"] if key(w)] if f.exists() else None
    f = ROOT / "results/words" / system / f"{id}.json"
    return [(key(w["w"]), w["s"], w["e"]) for w in json.loads(f.read_text()) if key(w["w"])] if f.exists() else None


def pairs(a, b):
    for i, j, n in difflib.SequenceMatcher(None, [w[0] for w in a], [w[0] for w in b], autojunk=False).get_matching_blocks():
        for k in range(n):
            yield a[i + k], b[j + k]


if __name__ == "__main__":
    print(f"against {ref}: {'':10s} words | start: bias median  mean  p95  >100  >200 ms | end: bias median  mean  p95  >100  >200 ms")
    ids = [id for id, _, _ in items("take")]
    for s in args:
        S, E = [], []
        for id in ids:
            a, b = load(ref, id), load(s, id)
            if a is None or b is None:
                continue
            for r, h in pairs(a, b):
                S.append(1000 * (h[1] - r[1])); E.append(1000 * (h[2] - r[2]))
                if verbose and max(abs(S[-1]), abs(E[-1])) > 150:
                    print(f"  {id:26s} {r[0]:14s} {r[1]:6.2f}-{r[2]:6.2f}  {s} {h[1]:6.2f}-{h[2]:6.2f}")
        if not S:
            print(s, "nothing"); continue
        line = lambda x: f"{np.median(x):+5.0f} {np.median(np.abs(x)):6.0f} {np.mean(np.abs(x)):5.0f} {np.percentile(np.abs(x), 95):4.0f} {100 * np.mean(np.abs(x) > 100):4.1f}% {100 * np.mean(np.abs(x) > 200):4.1f}%"
        print(f"{s:24s} {len(S):5d} | {line(np.array(S))} | {line(np.array(E))}")
