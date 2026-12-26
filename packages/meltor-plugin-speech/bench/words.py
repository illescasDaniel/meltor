"""Word errors and names on the kept takes: words.py [-v] <system> ..."""
import difflib, json, re, sys
from common import ROOT, items
from whisper_normalizer.english import EnglishTextNormalizer
N = EnglishTextNormalizer()


def norm(text):
    text = re.sub(r"\b([A-Z])(?:-([A-Z]))+\b", lambda m: m.group(0).replace("-", ""), text)   # A-P-I -> API
    return N(text.replace("-", " ")).split()


def names(text):
    """Words with a capital inside a sentence, or with one inside the word"""
    out = set()
    for sentence in re.split(r"(?<=[.?!:])\s+", text):
        for i, w in enumerate(sentence.split()):
            w = re.sub(r"['’]s$", "", w.strip(".,;:!?\"'()“”"))
            if (i and w[:1].isupper() or re.search(r"[a-z][A-Z]", w)) and w not in ("I", "I'm", "I'd", "I'll", "I've", "AI", "December", "November", "October"):
                out.update(norm(w))
    return out


def compare(ref, hyp):
    """[(true words, heard words)] that differ; a different way to write the same is no difference"""
    out, sm = [], difflib.SequenceMatcher(None, ref, hyp, autojunk=False)
    for op, a, b, c, d in sm.get_opcodes():
        if op != "equal" and "".join(ref[a:b]) != "".join(hyp[c:d]):
            out.append((ref[a:b], hyp[c:d], a))
    return out


if __name__ == "__main__":
    verbose = "-v" in sys.argv
    systems = [a for a in sys.argv[1:] if a != "-v"]
    truth = {id: t for id, _, t in items("take")}
    print(f"{'system':28s} {'errors':>7s} {'sub':>4s} {'left out':>8s} {'added':>5s}   names wrong")
    for s in systems:
        sub = left = add = total = nn = nw = 0
        wrong = {}
        for id, t in truth.items():
            f = ROOT / "results/words" / s / f"{id}.json"
            if not f.exists():
                continue
            ref, hyp, known = norm(t), norm(" ".join(w["w"] for w in json.loads(f.read_text()))), names(t)
            total += len(ref)
            nn += sum(w in known for w in ref)
            for a, b, at in compare(ref, hyp):
                sub += min(len(a), len(b)); left += max(0, len(a) - len(b)); add += max(0, len(b) - len(a))
                for w in a:
                    if w in known:
                        nw += 1
                        wrong[f"{w}->{' '.join(b)}"] = wrong.get(f"{w}->{' '.join(b)}", 0) + 1
                if verbose:
                    print(f"   {id[5:]:24s} [{' '.join(ref[max(0, at - 2):at])}] {' '.join(a)!r} heard {' '.join(b)!r}")
        print(f"{s:28s} {100 * (sub + left + add) / max(1, total):6.2f}% {sub:4d} {left:8d} {add:5d}   {nw} of {nn}: " + ", ".join(sorted(wrong)[:14]))
