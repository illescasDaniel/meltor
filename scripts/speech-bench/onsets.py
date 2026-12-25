"""Word starts after a pause and word ends before one, from the loudness alone: a truth that no aligner had a part in.
onsets.py <system> ...   MFA only says which word it is. Good to about 20 ms; a soft first or last sound is found late or early."""
import sys
import numpy as np
from common import items
from times import load, pairs

STEP = 80   # 5 ms


def loud(x):
    n = len(x) // STEP
    e = (np.convolve(x.astype(np.float64) ** 2, np.ones(160) / 160, "same")[: n * STEP]).reshape(n, STEP).mean(1)
    return 10 * np.log10(e + 1e-12)


def truth(id, x):
    """[(index in MFA's words, "start" | "end", second)]"""
    ws, db, out = load("mfa", id), loud(x), []
    if not ws:
        return [], []
    floor, top = np.percentile(db, 5), np.percentile(db, 95)
    on = db > max(floor + 10, top - 32)
    for i, (_, a, b) in enumerate(ws):
        k = int(a * 200)
        if (i == 0 or a - ws[i - 1][2] > 0.2) and k > 30:
            # the first loud moment near the start, with 150 ms of quiet before it
            for j in range(max(30, k - 24), min(len(on), k + 24)):
                if on[j:j + 6].all() and not on[j - 30:j].any():
                    out.append((i, "start", j / 200)); break
        k = int(b * 200)
        if (i == len(ws) - 1 or ws[i + 1][1] - b > 0.2) and k < len(on) - 60:
            for j in range(min(len(on) - 31, k + 24), max(6, k - 24), -1):
                if on[j - 6:j].all() and not on[j:j + 30].any():
                    out.append((i, "end", j / 200)); break
    return ws, out


if __name__ == "__main__":
    T = {id: truth(id, x) for id, x, _ in items("take")}
    print(f"{'':24s} starts after a pause: n  bias median p95 >50 >100 ms | ends before a pause: n  bias median p95 >50 >100 ms")
    for s in sys.argv[1:]:
        err = {"start": [], "end": []}
        for id, (ws, marks) in T.items():
            h = load(s, id)
            if h is None or not ws:
                continue
            same = {id_: b for a, b in pairs([(w[0], i, 0) for i, w in enumerate(ws)], h) for id_ in [a[1]]}
            for i, what, t in marks:
                if i in same:
                    err[what].append(1000 * (same[i][1 if what == "start" else 2] - t))
        line = lambda e: f"{len(e):4d} {np.median(e):+5.0f} {np.median(np.abs(e)):5.0f} {np.percentile(np.abs(e), 95):5.0f} {100 * np.mean(np.abs(e) > 50):4.0f}% {100 * np.mean(np.abs(e) > 100):4.0f}%" if len(e) else "nothing"
        print(f"{s:24s} {line(np.array(err['start']))} | {line(np.array(err['end']))}")
