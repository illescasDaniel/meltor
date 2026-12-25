"""Start and End of the good take of every camera clip, found by clip_times from each system's words, against the final notes.
startend.py [-v] <system> ...   needs private/fill_clip_times.py, results/words/<system>/raw/"""
import contextlib, io, json, sys
import openpyxl
from common import ROOT, SETS
sys.path.insert(0, str(ROOT / "private"))
import fill_clip_times as T
NOTES = {"news-2": "news-2", "aise": "ai-in-software-engineering", "ai-subs": "ai-subscriptions-dec-2026"}
sec = lambda v: sum(int(p) * 60 ** i for i, p in enumerate(reversed(v.split(":"))))
verbose = "-v" in sys.argv
print(f"{'system':26s} rows  both right  start right  end right  no take   wrong rows")
for system in [a for a in sys.argv[1:] if a != "-v"]:
    n = both = st = en = none = 0
    bad = []
    for s in SETS:
        words = ROOT / "results/words" / system / "raw" / s
        if not words.exists():
            continue
        work = ROOT / "results/startend" / system / s
        work.mkdir(parents=True, exist_ok=True)
        for name, to in (("words", words), ("audio", ROOT / f"data/{s}/audio")):
            if not (work / name).is_symlink():
                (work / name).symlink_to(to)
        notes = ROOT / f"data/meta/{NOTES[s]}.xlsx"
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            T.match(notes, work)
        (work / "match.txt").write_text(log.getvalue())
        ws = openpyxl.load_workbook(notes)["Notes"]
        h = [c.value for c in ws[1]]
        for x in json.loads((work / "report.json").read_text()):
            a, b = (sec(ws.cell(x["row"], h.index(k) + 1).value) for k in ("Start (m:ss)", "End (m:ss)"))
            n += 1
            if "start" not in x:
                none += 1; bad.append(f"{s}:{x['file']} none"); continue
            da, db = sec(x["start"]) - a, sec(x["end"]) - b
            st += abs(da) <= 1; en += abs(db) <= 1; both += abs(da) <= 1 and abs(db) <= 1
            if abs(da) > 1 or abs(db) > 1:
                bad.append(f"{s}:{x['file']} {da:+d}/{db:+d}")
    print(f"{system:26s} {n:4d} {both:11d} {st:12d} {en:10d} {none:8d}   {', '.join(bad)}")
