"""Time and memory of the finalists on the takes of one set, each in a process of its own: measure.py (alone on the computer: KIND=measure queue.sh ...)"""
import os, re, resource, subprocess, sys, threading, time
from common import ROOT
os.environ["SPEECH_SETS"] = "news-2"
used = lambda: int(subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], capture_output=True, text=True).stdout)
py, node, q8, nano = "./py.sh", "node", "cohere-transcribe-2.0-Q8_0.gguf", "cohere-transcribe-2.0-nano-Q8_0.gguf"
JOBS = [("medium.en float16", [py, "fw.py", "take", "medium.en"]), ("turbo float16", [py, "fw.py", "take", "turbo"]),
        ("cohere2 bf16, PyTorch", [py, "cohere.py", "take", "cohere2"]), ("cohere2 Q8, Vulkan", [node, "tcpp.mjs", "take", q8, "tcpp-cohere2-q8"]),
        ("nano Q8, Vulkan", [node, "tcpp.mjs", "take", nano, "tcpp-nano-q8"]), ("nano Q8, processor", [node, "tcpp.mjs", "take", nano, "tcpp-nano-q8", "backend=cpu"]),
        ("cohere2 Q8, processor", [node, "tcpp.mjs", "take", q8, "tcpp-cohere2-q8", "backend=cpu"])]
print(f"{'system':24s} {'sound/time':>10s} {'load':>6s} {'whole':>7s} {'card MiB':>8s} {'RAM MiB':>8s}")
for label, cmd in JOBS:
    system = cmd[4] if cmd[0] == node else cmd[3]
    done = ROOT / "results/words" / system / "take/news-2"
    aside = done.with_name("news-2.measured")
    if done.exists():
        done.rename(aside)   # or the bench would skip what it has
    try:
        base, peak, stop = used(), 0, False

        def watch():
            global peak
            while not stop:
                peak = max(peak, used()); time.sleep(0.2)
        t = threading.Thread(target=watch); t.start()
        t0 = time.time()
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        said = p.stdout.read()
        _, code, r = os.wait4(p.pid, 0)
        whole = time.time() - t0
        stop = True; t.join()
        m = re.search(r"([\d.]+) s of sound in ([\d.]+) s \(load ([\d.]+) s", said)
        print(f"{label:24s} {float(m[1]) / max(0.1, float(m[2])):9.0f}x {float(m[3]):5.1f}s {whole:6.1f}s {peak - base:8d} {r.ru_maxrss // 1024:8d}" if m else f"{label:24s} failed: {said[-200:]}", flush=True)
    finally:
        if aside.exists():
            if done.exists():
                subprocess.run(["trash", str(done)], check=True)
            aside.rename(done)
