"""Places where most systems hear the same thing and the "true" text says another: to check by hand. doubt.py <at least> <system> ..."""
import json, sys
from collections import defaultdict
from common import ROOT, items
from words import compare, norm
least, systems = int(sys.argv[1]), sys.argv[2:]
for id, _, t in items("take"):
    ref, found = norm(t), defaultdict(list)
    for s in systems:
        f = ROOT / "results/words" / s / f"{id}.json"
        if f.exists():
            for a, b, at in compare(ref, norm(" ".join(w["w"] for w in json.loads(f.read_text())))):
                found[(at, " ".join(a), " ".join(b))].append(s)
    for (at, a, b), who in sorted(found.items()):
        if len(who) >= least:
            print(f"{id[5:]:22s} [{' '.join(ref[max(0, at - 3):at])}] {a!r} heard {b!r} by {len(who)}")
