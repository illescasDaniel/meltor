"""peak.py <out.json> <command>...: runs a command and notes its time, its peak memory on the card (nvidia-smi, all its processes) and its peak RAM (proportional share)."""
import json, os, subprocess, sys, threading, time
p = subprocess.Popen(sys.argv[2:]); t0 = time.time(); top = {"gpu_mib": 0, "ram_mib": 0}; stop = threading.Event()
def tree(pid):
    out = [pid]
    try:
        for t in os.listdir(f"/proc/{pid}/task"):
            for c in open(f"/proc/{pid}/task/{t}/children").read().split(): out += tree(int(c))
    except OSError: pass
    return out
def watch():
    while not stop.wait(0.2):
        pids = tree(p.pid)
        g = subprocess.run(["nvidia-smi", "--query-compute-apps=pid,used_memory", "--format=csv,noheader,nounits"], capture_output=True, text=True).stdout
        top["gpu_mib"] = max(top["gpu_mib"], sum(int(l.split(",")[1]) for l in g.splitlines() if l and int(l.split(",")[0]) in pids))
        ram = 0
        for q in pids:
            try: ram += sum(int(l.split()[1]) for l in open(f"/proc/{q}/smaps_rollup") if l.startswith(("Pss_Anon", "Pss_Shmem", "Locked")))
            except OSError: pass
        top["ram_mib"] = max(top["ram_mib"], ram // 1024)
threading.Thread(target=watch, daemon=True).start(); code = p.wait(); stop.set()
r = {**top, "seconds": round(time.time() - t0, 1), "code": code}; open(sys.argv[1], "w").write(json.dumps(r)); print("PEAK", json.dumps(r)); sys.exit(code)
